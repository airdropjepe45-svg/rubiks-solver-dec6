// Rubik's Cube solver for rubiks-cube-solver-01 (make.fun).
// Kociemba two-phase algorithm, implemented from the cubie model up:
//   phase 1 reduces the cube to the G1 subgroup (all orientations solved,
//   UD-slice edges in the slice) with IDA* over twist/flip/slice coordinates;
//   phase 2 solves inside G1 with the 10 subgroup moves over permutation
//   coordinates. The outer loop enumerates phase-1 solutions by increasing
//   length and keeps the shortest total, budgeted by search nodes (never by
//   the clock) so two runs answer byte for byte alike. The cube is also
//   solved in inverse and the shorter answer kept.
//
// Cubie conventions (Kociemba order, as the checker's cube.mjs):
//   corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7
//   edges   UR UF UL UB DR DF DL DB FR FL BL BR = 0..11
//   faces   U R F D L B = 0..5; move number = face*3 + power (0 CW, 1 half, 2 CCW)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// The six quarter turns as cubie permutations + orientation deltas (cube geometry).
const BASIC = [
  { cp: [3,0,1,2,4,5,6,7], co: [0,0,0,0,0,0,0,0], ep: [3,0,1,2,4,5,6,7,8,9,10,11], eo: [0,0,0,0,0,0,0,0,0,0,0,0] }, // U
  { cp: [4,1,2,0,7,5,6,3], co: [2,0,0,1,1,0,0,2], ep: [8,1,2,3,11,5,6,7,4,9,10,0], eo: [0,0,0,0,0,0,0,0,0,0,0,0] }, // R
  { cp: [1,5,2,3,0,4,6,7], co: [1,2,0,0,2,1,0,0], ep: [0,9,2,3,4,8,6,7,1,5,10,11], eo: [0,1,0,0,0,1,0,0,1,1,0,0] }, // F
  { cp: [0,1,2,3,5,6,7,4], co: [0,0,0,0,0,0,0,0], ep: [0,1,2,3,5,6,7,4,8,9,10,11], eo: [0,0,0,0,0,0,0,0,0,0,0,0] }, // D
  { cp: [0,2,6,3,4,1,5,7], co: [0,1,2,0,0,2,1,0], ep: [0,1,10,3,4,5,9,7,8,2,6,11], eo: [0,0,0,0,0,0,0,0,0,0,0,0] }, // L
  { cp: [0,1,3,7,4,5,2,6], co: [0,0,1,2,0,0,2,1], ep: [0,1,2,11,4,5,6,10,8,9,3,7], eo: [0,0,0,1,0,0,0,1,0,0,1,1] }, // B
];

// Facelet positions of each corner (U/D sticker first) and edge, in the 54-letter string.
const CORNER_FACELET = [
  [8,9,20],[6,18,38],[0,36,47],[2,45,11],[29,26,15],[27,44,24],[33,53,42],[35,17,51],
];
const EDGE_FACELET = [
  [5,10],[7,19],[3,37],[1,46],[32,16],[28,25],[30,43],[34,52],[23,12],[21,41],[50,39],[48,14],
];
const CORNER_COLOR = ['URF','UFL','ULB','UBR','DFR','DLF','DBL','DRB'];
const EDGE_COLOR = ['UR','UF','UL','UB','DR','DF','DL','DB','FR','FL','BL','BR'];

type Cube = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCube = (): Cube => ({
  cp: [0,1,2,3,4,5,6,7], co: [0,0,0,0,0,0,0,0],
  ep: [0,1,2,3,4,5,6,7,8,9,10,11], eo: [0,0,0,0,0,0,0,0,0,0,0,0],
});

function applyBasic(c: Cube, f: number): Cube {
  const b = BASIC[f];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const fr = b.cp[to]; cp[to] = c.cp[fr]; co[to] = (c.co[fr] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const fr = b.ep[to]; ep[to] = c.ep[fr]; eo[to] = (c.eo[fr] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
function applyMove(c: Cube, m: number): Cube {
  let r = c;
  for (let k = 0; k <= m % 3; k++) r = applyBasic(r, (m / 3) | 0);
  return r;
}
function applyMoves(c: Cube, moves: number[]): Cube {
  let r = c;
  for (const m of moves) r = applyMove(r, m);
  return r;
}
function invertCube(c: Cube): Cube {
  const r = solvedCube();
  for (let i = 0; i < 8; i++) { r.cp[c.cp[i]] = i; r.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[c.ep[i]] = i; r.eo[c.ep[i]] = c.eo[i]; }
  return r;
}
function isSolved(c: Cube): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function fromFacelets(s: string): Cube | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const c = solvedCube();
  const seenC = new Set<number>(), seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const key = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(key);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b), o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------- coordinates ----------
const Cnk = (n: number, k: number): number => {
  if (k < 0 || n < k) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};
const twistOf = (co: number[]): number => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; };
const flipOf = (eo: number[]): number => { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + eo[i]; return t; };
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4);
}
function permRank(p: number[]): number {
  let r = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    r = r * (p.length - i) + smaller;
  }
  return r;
}
function permUnrank(rank: number, n: number): number[] {
  const avail = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let i = n; i >= 1; i--) {
    const f = fact(i - 1);
    const idx = Math.floor(rank / f);
    rank -= idx * f;
    out.push(avail.splice(idx, 1)[0]);
  }
  return out;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const fact = (n: number): number => FACT[n];
const cornerPermOf = (cp: number[]): number => permRank(cp);
const edgePermUDOf = (ep: number[]): number => permRank(ep.slice(0, 8));
const slicePermOf = (ep: number[]): number => permRank(ep.slice(8).map((x) => x - 8));
const SOLVED_SLICE = 494; // C(8,1)+C(9,2)+C(10,3)+C(11,4)

// ---------- move tables ----------
function buildMoveTables() {
  const twistMove = new Int16Array(2187 * 18);
  const flipMove = new Int16Array(2048 * 18);
  const sliceMove = new Int16Array(495 * 18);
  const cornerPermMove = new Int32Array(40320 * 18);
  const edgePermUDMove = new Int32Array(40320 * 18);
  const slicePermMove = new Int16Array(24 * 18);

  for (let t = 0; t < 2187; t++) {
    const co = new Array(8).fill(0);
    let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    const base: Cube = { cp: [0,1,2,3,4,5,6,7], co, ep: [0,1,2,3,4,5,6,7,8,9,10,11], eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(applyMove(base, m).co);
  }
  for (let t = 0; t < 2048; t++) {
    const eo = new Array(12).fill(0);
    let x = t, sum = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = x % 2; sum += eo[i]; x = (x / 2) | 0; }
    eo[11] = sum % 2;
    const base: Cube = { cp: [0,1,2,3,4,5,6,7], co: new Array(8).fill(0), ep: [0,1,2,3,4,5,6,7,8,9,10,11], eo };
    for (let m = 0; m < 18; m++) flipMove[t * 18 + m] = flipOf(applyMove(base, m).eo);
  }
  for (let s = 0; s < 495; s++) {
    // representative: slice edges 8..11 at the positions this rank names
    const pos: number[] = [];
    let r = s;
    for (let k = 4; k >= 1; k--) {
      let p = k - 1;
      while (Cnk(p + 1, k) <= r) p++;
      pos.unshift(p);
      r -= Cnk(p, k);
    }
    const ep = new Array(12).fill(-1);
    pos.forEach((p, i) => { ep[p] = 8 + i; });
    let nxt = 0;
    for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = nxt++;
    const base: Cube = { cp: [0,1,2,3,4,5,6,7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(applyMove(base, m).ep);
  }
  for (let p = 0; p < 40320; p++) {
    const cp = permUnrank(p, 8);
    const base: Cube = { cp, co: new Array(8).fill(0), ep: [0,1,2,3,4,5,6,7,8,9,10,11], eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) cornerPermMove[p * 18 + m] = cornerPermOf(applyMove(base, m).cp);
  }
  for (let p = 0; p < 40320; p++) {
    const ep = [...permUnrank(p, 8), 8, 9, 10, 11];
    const base: Cube = { cp: [0,1,2,3,4,5,6,7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) edgePermUDMove[p * 18 + m] = edgePermUDOf(applyMove(base, m).ep);
  }
  for (let p = 0; p < 24; p++) {
    const ep = [0,1,2,3,4,5,6,7, ...permUnrank(p, 4).map((x) => x + 8)];
    const base: Cube = { cp: [0,1,2,3,4,5,6,7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) slicePermMove[p * 18 + m] = slicePermOf(applyMove(base, m).ep);
  }
  return { twistMove, flipMove, sliceMove, cornerPermMove, edgePermUDMove, slicePermMove };
}

// ---------- pruning tables (BFS) ----------
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
function bfsPrune(size: number, start: number, step: (idx: number, m: number) => number, moves: number[]): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[start] = 0;
  let frontier = [start];
  let depth = 0;
  while (frontier.length) {
    depth++;
    const next: number[] = [];
    for (const idx of frontier) {
      for (const m of moves) {
        const n = step(idx, m);
        if (table[n] === 255) { table[n] = depth; next.push(n); }
      }
    }
    frontier = next;
  }
  return table;
}

const MT = buildMoveTables();
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const pruneSliceTwist = bfsPrune(495 * 2187, SOLVED_SLICE * 2187, (idx, m) => {
  const s = (idx / 2187) | 0, t = idx % 2187;
  return MT.sliceMove[s * 18 + m] * 2187 + MT.twistMove[t * 18 + m];
}, ALL_MOVES);
const pruneSliceFlip = bfsPrune(495 * 2048, SOLVED_SLICE * 2048, (idx, m) => {
  const s = (idx / 2048) | 0, f = idx % 2048;
  return MT.sliceMove[s * 18 + m] * 2048 + MT.flipMove[f * 18 + m];
}, ALL_MOVES);
const pruneCornerSlice = bfsPrune(40320 * 24, 0, (idx, m) => {
  const cp = (idx / 24) | 0, sp = idx % 24;
  return MT.cornerPermMove[cp * 18 + m] * 24 + MT.slicePermMove[sp * 18 + m];
}, PHASE2_MOVES);
const pruneEdgeSlice = bfsPrune(40320 * 24, 0, (idx, m) => {
  const ep = (idx / 24) | 0, sp = idx % 24;
  return MT.edgePermUDMove[ep * 18 + m] * 24 + MT.slicePermMove[sp * 18 + m];
}, PHASE2_MOVES);

// ---------- search ----------
const axisOf = (face: number): number => (face === 0 || face === 3 ? 0 : face === 1 || face === 4 ? 1 : 2);
let nodes = 0;
let nodeBudget = 0;
let moveOrder: number[] = ALL_MOVES;
let phase2Order: number[] = PHASE2_MOVES;

function phase2Search(cp: number, ep: number, sp: number, maxDepth: number): number[] | null {
  const h0 = Math.max(pruneCornerSlice[cp * 24 + sp], pruneEdgeSlice[ep * 24 + sp]);
  for (let depth = h0; depth <= maxDepth; depth++) {
    const path: number[] = [];
    const found = phase2DFS(cp, ep, sp, 0, depth, -1, path);
    if (found) return found;
    if (nodes >= nodeBudget) return null;
  }
  return null;
}
function phase2DFS(cp: number, ep: number, sp: number, depth: number, maxDepth: number, prevFace: number, path: number[]): number[] | null {
  nodes++;
  if (nodes >= nodeBudget) return null;
  if (cp === 0 && ep === 0 && sp === 0) return depth === maxDepth ? [...path] : null;
  if (depth === maxDepth) return null;
  const h = Math.max(pruneCornerSlice[cp * 24 + sp], pruneEdgeSlice[ep * 24 + sp]);
  if (depth + h > maxDepth) return null;
  // Visit children with the lowest remaining phase-2 heuristic first. This
  // changes only search order; all legal moves are still considered.
  const candidates: { m: number; cp: number; ep: number; sp: number; h: number; order: number }[] = [];
  for (let order = 0; order < phase2Order.length; order++) {
    const m = phase2Order[order];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && axisOf(face) === axisOf(prevFace) && face < prevFace) continue;
    const ncp = MT.cornerPermMove[cp * 18 + m];
    const nep = MT.edgePermUDMove[ep * 18 + m];
    const nsp = MT.slicePermMove[sp * 18 + m];
    const h = Math.max(pruneCornerSlice[ncp * 24 + nsp], pruneEdgeSlice[nep * 24 + nsp]);
    candidates.push({ m, cp: ncp, ep: nep, sp: nsp, h, order });
  }
  candidates.sort((a, b) => a.h - b.h || a.order - b.order);
  for (const c of candidates) {
    path.push(c.m);
    const r = phase2DFS(c.cp, c.ep, c.sp, depth + 1, maxDepth, (c.m / 3) | 0, path);
    if (r) return r;
    path.pop();
    if (nodes >= nodeBudget) return null;
  }
  return null;
}

// Enumerate phase-1 solutions of exactly `target` moves; for each, try phase 2
// within `totalLimit` (exclusive best). Returns improved full solution or null.
function phase1Enumerate(cube: Cube, twist: number, flip: number, slice: number, target: number, best: number): number[] | null {
  const path: number[] = [];
  let improved: number[] | null = null;
  const dfs = (tw: number, fl: number, sl: number, depth: number, prevFace: number): void => {
    nodes++;
    if (nodes >= nodeBudget || improved) return;
    if (depth === target) {
      if (tw === 0 && fl === 0 && sl === SOLVED_SLICE) {
        const after = applyMoves(cube, path);
        const p2 = phase2Search(cornerPermOf(after.cp), edgePermUDOf(after.ep), slicePermOf(after.ep), best - 1 - target);
        if (p2) improved = [...path, ...p2];
      }
      return;
    }
    const h = Math.max(pruneSliceTwist[sl * 2187 + tw], pruneSliceFlip[sl * 2048 + fl]);
    if (depth + h > target) return;
    for (const m of moveOrder) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (prevFace >= 0 && axisOf(face) === axisOf(prevFace) && face < prevFace) continue;
      path.push(m);
      dfs(MT.twistMove[tw * 18 + m], MT.flipMove[fl * 18 + m], MT.sliceMove[sl * 18 + m], depth + 1, face);
      path.pop();
      if (nodes >= nodeBudget || improved) return;
    }
  };
  dfs(twist, flip, slice, 0, -1);
  return improved;
}

function simplify(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    let power = (m % 3) + 1; // 1,2,3 quarter turns
    if (out.length && ((out[out.length - 1] / 3) | 0) === face) {
      power += (out.pop()! % 3) + 1;
      power %= 4;
      if (power === 0) continue;
    }
    out.push(face * 3 + (power - 1));
  }
  return out;
}

function solveCube(cube: Cube, budget: number, order: number[], order2: number[]): number[] {
  if (isSolved(cube)) return [];
  nodes = 0;
  nodeBudget = budget;
  moveOrder = order;
  phase2Order = order2;
  const twist = twistOf(cube.co), flip = flipOf(cube.eo), slice = sliceOf(cube.ep);
  const lb1 = Math.max(pruneSliceTwist[slice * 2187 + twist], pruneSliceFlip[slice * 2048 + flip]);

  // quick first solution: shortest phase 1, then shortest phase 2
  let best: number[] | null = null;
  for (let d1 = lb1; d1 <= 12 && !best; d1++) {
    best = phase1Enumerate(cube, twist, flip, slice, d1, 1000);
  }
  if (!best) return []; // should not happen for a solvable cube
  let bestLen = simplify(best).length;

  // improvement loop: longer phase 1 often shortens the total
  for (let d1 = lb1; d1 < bestLen && nodes < nodeBudget; d1++) {
    const cand = phase1Enumerate(cube, twist, flip, slice, d1, bestLen);
    if (cand) {
      const s = simplify(cand);
      if (s.length < bestLen) { best = cand; bestLen = s.length; }
    }
  }
  return simplify(best);
}

const invertMoves = (moves: number[]): number[] =>
  moves.slice().reverse().map((m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3)));

// Window polish: a BFS table of every cube state within 4 moves of solved,
// keyed by its cubie arrays, holding a shortest move sequence for it. Any
// window of a solution whose net effect appears in the table in fewer moves
// than the window is replaced by that shorter sequence.
const cubeKey = (c: Cube): string => c.cp.join(',') + ';' + c.co.join(',') + ';' + c.ep.join(',') + ';' + c.eo.join(',');
const SHORT_TABLE = ((): Map<string, number[]> => {
  const table = new Map<string, number[]>();
  table.set(cubeKey(solvedCube()), []);
  let frontier: { c: Cube; seq: number[] }[] = [{ c: solvedCube(), seq: [] }];
  for (let depth = 1; depth <= 4; depth++) {
    const next: { c: Cube; seq: number[] }[] = [];
    for (const { c, seq } of frontier) {
      for (let m = 0; m < 18; m++) {
        const face = (m / 3) | 0;
        if (seq.length && ((seq[seq.length - 1] / 3) | 0) === face) continue;
        const nc = applyMove(c, m);
        const key = cubeKey(nc);
        if (!table.has(key)) {
          const ns = [...seq, m];
          table.set(key, ns);
          next.push({ c: nc, seq: ns });
        }
      }
    }
    frontier = next;
  }
  return table;
})();

function polish(moves: number[]): number[] {
  let cur = simplify(moves);
  let changed = true;
  while (changed) {
    changed = false;
    for (let w = 7; w >= 5 && !changed; w--) {
      for (let i = 0; i + w <= cur.length; i++) {
        const effect = applyMoves(solvedCube(), cur.slice(i, i + w));
        const rep = SHORT_TABLE.get(cubeKey(effect));
        if (rep && rep.length < w) {
          cur = simplify([...cur.slice(0, i), ...rep, ...cur.slice(i + w)]);
          changed = true;
          break;
        }
      }
    }
  }
  return cur;
}

const ORDER_A = ALL_MOVES;
const ORDER_B = [...ALL_MOVES].reverse();
const ORDER2_A = PHASE2_MOVES;
const ORDER2_B = [...PHASE2_MOVES].reverse();

function solveOne(cube: Cube, budget: number): number[] {
  const tries: number[][] = [];
  tries.push(solveCube(cube, Math.floor(budget * 0.40), ORDER_A, ORDER2_A));
  tries.push(invertMoves(solveCube(invertCube(cube), Math.floor(budget * 0.35), ORDER_A, ORDER2_A)));
  tries.push(solveCube(cube, Math.floor(budget * 0.25), ORDER_B, ORDER2_B));
  let best: number[] | null = null;
  for (const t of tries) {
    if (!t.length) continue;
    const p = polish(t);
    if (isSolved(applyMoves(cube, p)) && (!best || p.length < best.length)) best = p;
  }
  if (best) return best;
  for (const t of tries) if (t.length && isSolved(applyMoves(cube, t))) return t;
  return tries[0] ?? [];
}

// Round 1: one forward try only, so all 10 cubes get an answer fast. The
// inverse-cube try runs only if the forward try fails to solve. Returns the
// answer plus any extra nodes spent by the fallback try (0 normally).
function solveFast(cube: Cube, budget: number): [number[], number] {
  const fwd = polish(solveCube(cube, budget, ORDER_A, ORDER2_A));
  if (fwd.length && isSolved(applyMoves(cube, fwd))) return [fwd, 0];
  const inv = polish(invertMoves(solveCube(invertCube(cube), budget, ORDER_A, ORDER2_A)));
  if (inv.length && isSolved(applyMoves(cube, inv))) return [inv, budget];
  return [fwd.length ? fwd : inv, budget];
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------- main ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Work is budgeted in search nodes, never by the clock, so two executions
// answer alike. Round 1 solves every cube with one forward try; round 2
// spends the remaining pool on the cubes whose answers are still longest,
// at most 15M nodes per cube.
const TOTAL_NODE_POOL = 150_000_000;
const ROUND1_PER_CUBE = 12_000_000;
const ROUND2_PER_CUBE = 15_000_000;
const ids = readdirSync(I).sort();
const cubes = new Map<string, Cube | null>();
const answers = new Map<string, number[]>();
let spent = 0;
for (const id of ids) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  cubes.set(id, cube);
  if (cube) {
    const [ans, extra] = solveFast(cube, ROUND1_PER_CUBE);
    answers.set(id, ans);
    spent += ROUND1_PER_CUBE + extra;
  } else {
    answers.set(id, []);
  }
}
const worstFirst = ids
  .filter((id) => cubes.get(id))
  .sort((a, b) => (answers.get(b)?.length ?? 0) - (answers.get(a)?.length ?? 0));
for (const id of worstFirst) {
  const cur = answers.get(id) ?? [];
  if (cur.length <= 17) continue;
  const extra = Math.min(ROUND2_PER_CUBE, TOTAL_NODE_POOL - spent);
  if (extra <= 0) break;
  const cube = cubes.get(id)!;
  const cand = polish(solveCube(cube, Math.floor(extra * 0.55), ORDER_B, ORDER2_B));
  const candInv = polish(invertMoves(solveCube(invertCube(cube), Math.floor(extra * 0.45), ORDER_B, ORDER2_B)));
  spent += extra;
  for (const c of [cand, candInv]) {
    if (c.length && c.length < cur.length && isSolved(applyMoves(cube, c))) answers.set(id, c);
  }
}
for (const id of ids) {
  mkdirSync(join(O, id), { recursive: true });
  const sol = answers.get(id) ?? [];
  writeFileSync(join(O, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
}
