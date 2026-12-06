// Rubik's Cube solver — Kociemba's two-phase algorithm, implemented from scratch.
//
// Strategy: for each scrambled cube, search for the SHORTEST solution the
// node budget allows. Phase 1 reaches the subgroup G1 (all corners and edges
// oriented, E-slice edges in the slice) with an IDA* search over the 18 moves,
// guided by combined pruning tables (slice x twist, slice x flip,
// twist x flip). Phase 2 finishes inside G1 with an IDA* search over the
// 10 G1 moves, guided by three more pruning tables (corner permutation,
// U/D-edge permutation, slice-edge permutation). The two-phase search runs
// six ways — the phase-1 subgroup built on each of the cube's three axes
// (via conjugation by whole-cube rotations, which relabels the move and
// coordinate tables), on the cube and on its inverse — with the node budget
// shared between them and later searches capped at the incumbent's length,
// and every candidate passes through a commutation-aware shortening pass
// that is kept only when it still solves the cube. Every budget is a NODE
// count, never the wall clock, so two executions write the same bytes.
//
// The cube's move definitions (the six quarter turns as cubie permutations)
// are the problem's own data: they are what the kit's checker replays, so any
// solver must agree with them exactly. The search, the coordinate tables, the
// pruning tables and the budgeting below are this program's own work.

// Faces U R F D L B (indices 0..5). Corners URF UFL ULB UBR DFR DLF DBL DRB
// (0..7). Edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
const FACES = 'URFDLB';
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// The six face quarter-turns: for each, cp/co/ep/eo. Reading a row:
// new.cp[to] = old.cp[cp[to]], new.co[to] = (old.co[cp[to]] + co[to]) % 3,
// and the same shape for the edges with % 2.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// The 18 moves (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter),
// each as a full cubie transform built by composing quarter turns.
function composeMove(a, b) {
  // returns the transform "a then b": (c*a)*b = c*(a*b)
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let m = BASIC[f];
  MOVES.push(m); // quarter
  m = composeMove(m, BASIC[f]);
  MOVES.push(m); // half
  m = composeMove(m, BASIC[f]);
  MOVES.push(m); // counter-quarter
}
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (indices into MOVES).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// A cubie cube: cp/co (8 corners), ep/eo (12 edges).
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function applyMove(c, m) {
  const mv = MOVES[m];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = c.cp[mv.cp[to]]; co[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = c.ep[mv.ep[to]]; eo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
function applyMoves(c, moves) {
  let cur = c;
  for (const m of moves) cur = applyMove(cur, m);
  return cur;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet positions (0-based into the 54-letter string, faces U R F D L B).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a 54-letter facelet string names, or null when it names none.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}
function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
function parseMoves(text) {
  const out = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const m = /^([URFDLB])([2']?)$/.exec(tok);
    if (m === null) return null;
    out.push(FACES.indexOf(m[1]) * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2));
  }
  return out;
}

// ---- Coordinates ----
// twist: corner orientation, base 3 over the first 7 corners (0..2186).
// flip: edge orientation, base 2 over the first 11 edges (0..2047).
// slice: the 4 positions holding the E-slice edges (FR FL BL BR), as a
// combination index over 12 positions (0..494).
// cp: corner permutation, Lehmer code (0..40319).
// epUD: permutation of the 8 U/D edges over the 8 U/D positions (0..40319).
// es: permutation of the 4 slice edges over the 4 slice positions (0..23).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) CNK[n].push(k === 0 ? 1 : n < k ? 0 : n === k ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k]);
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function coOf(twist) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = twist % 3; s += co[i]; twist = (twist / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function eoOf(flip) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = flip % 2; s += eo[i]; flip = (flip / 2) | 0; }
  eo[11] = s % 2;
  return eo;
}
function sliceOf(ep) {
  // positions of the 4 slice edges (values 8..11), ascending. Ranked in
  // colex order on the reversed positions, so the solved cube (slice edges
  // at positions 8,9,10,11) is index 0.
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return CNK[11 - pos[3]][1] + CNK[11 - pos[2]][2] + CNK[11 - pos[1]][3] + CNK[11 - pos[0]][4];
}
function slicePosOf(idx) {
  const r = new Array(4);
  let rest = idx;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= rest) p++;
    r[k - 1] = p;
    rest -= CNK[p][k];
  }
  return [11 - r[3], 11 - r[2], 11 - r[1], 11 - r[0]];
}
function permIndexOf(perm) {
  // Lehmer code of a permutation of 0..n-1.
  const n = perm.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permOf(idx, n) {
  const elems = [];
  for (let i = 0; i < n; i++) elems.push(i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    perm[i] = elems.splice(q, 1)[0];
    idx -= q * f;
  }
  return perm;
}
function epUDOf(ep) {
  // the 8 U/D edges (values 0..7) in position order 0..7.
  const perm = [];
  for (let i = 0; i < 8; i++) perm.push(ep[i]);
  return permIndexOf(perm);
}
function esOf(ep) {
  const perm = [];
  for (let i = 8; i < 12; i++) perm.push(ep[i] - 8);
  return permIndexOf(perm);
}

// ---- Move tables (built once, deterministically, from the move transforms) ----
// Each table maps (coordinate, move) -> new coordinate, stored flat.
function buildTwistMove() {
  const t = new Uint16Array(2187 * 18);
  for (let v = 0; v < 2187; v++) {
    const co = coOf(v);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      t[v * 18 + m] = twistOf(nc);
    }
  }
  return t;
}
function buildFlipMove() {
  const t = new Uint16Array(2048 * 18);
  for (let v = 0; v < 2048; v++) {
    const eo = eoOf(v);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      t[v * 18 + m] = flipOf(ne);
    }
  }
  return t;
}
function buildSliceMove() {
  const t = new Uint16Array(495 * 18);
  for (let v = 0; v < 495; v++) {
    const pos = slicePosOf(v);
    const ep = new Array(12).fill(0);
    // place slice edges (values 8..11) at pos; other positions hold 0..7 in order.
    let next = 0;
    const isSlice = new Set(pos);
    for (let i = 0; i < 12; i++) {
      if (isSlice.has(i)) ep[i] = 8 + pos.indexOf(i);
      else { ep[i] = next; next++; }
    }
    // NOTE: the values 0..7 assigned in position order is one valid
    // representative; the slice coordinate only tracks the positions, and
    // the move's effect on the positions does not depend on which UD edge
    // sits where, so any representative works.
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = ep[mv.ep[to]];
      t[v * 18 + m] = sliceOf(ne);
    }
  }
  return t;
}
function buildCpMove() {
  const t = new Uint16Array(40320 * 10);
  for (let v = 0; v < 40320; v++) {
    const cp = permOf(v, 8);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = cp[mv.cp[to]];
      t[v * 10 + k] = permIndexOf(nc);
    }
  }
  return t;
}
function buildEpUDMove() {
  const t = new Uint16Array(40320 * 10);
  for (let v = 0; v < 40320; v++) {
    const perm = permOf(v, 8);
    const ep = new Array(12);
    for (let i = 0; i < 8; i++) ep[i] = perm[i];
    for (let i = 8; i < 12; i++) ep[i] = i; // slice edges fixed in place
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = ep[mv.ep[to]];
      const np = [];
      for (let i = 0; i < 8; i++) np.push(ne[i]);
      t[v * 10 + k] = permIndexOf(np);
    }
  }
  return t;
}
function buildEsMove() {
  const t = new Uint8Array(24 * 10);
  for (let v = 0; v < 24; v++) {
    const perm = permOf(v, 4);
    const ep = new Array(12);
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let i = 8; i < 12; i++) ep[i] = 8 + perm[i - 8];
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = ep[mv.ep[to]];
      const np = [];
      for (let i = 8; i < 12; i++) np.push(ne[i] - 8);
      t[v * 10 + k] = permIndexOf(np);
    }
  }
  return t;
}

// ---- Pruning tables: BFS distances from the solved coordinate ----
// moves: array of move indices (into the matching move table's stride).
function buildPrune(size, stride, moveTable, moves) {
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  let frontier = [0];
  let d = 0;
  while (frontier.length > 0) {
    d++;
    const next = [];
    for (const s of frontier) {
      for (const m of moves) {
        const ns = moveTable[s * stride + m];
        if (dist[ns] < 0) { dist[ns] = d; next.push(ns); }
      }
    }
    frontier = next;
  }
  return dist;
}

// ---- Search (v2) ----
// Combined pruning tables: the distance to G1 in the (slice, twist) and
// (slice, flip) projections, and to solved in the (corner, slice) and
// (UD-edge, slice) projections of phase 2. A combined distance is a far
// tighter lower bound than the max of single-coordinate distances, which is
// what makes the search fast. All budgets are NODE counts, never the clock,
// so a run is a pure function of its input.
let T = null;

function buildCombinedPrune(nA, nB, strideA, strideB, moveA, moveB, moves) {
  const size = nA * nB;
  const dist = new Int8Array(size).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const a = (s / nB) | 0;
    const b = s - a * nB;
    const baseA = a * strideA;
    const baseB = b * strideB;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const ns = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

function init() {
  if (T) return T;
  const twistMove = buildTwistMove();
  const flipMove = buildFlipMove();
  const sliceMove = buildSliceMove();
  const cpMove = buildCpMove();
  const epMove = buildEpUDMove();
  const esMove = buildEsMove();
  const all18 = []; for (let m = 0; m < 18; m++) all18.push(m);
  const all10 = []; for (let k = 0; k < 10; k++) all10.push(k);
  T = {
    twistMove, flipMove, sliceMove, cpMove, epMove, esMove,
    twistFlip: buildCombinedPrune(2187, 2048, 18, 18, twistMove, flipMove, all18),
    sliceTwist: buildCombinedPrune(495, 2187, 18, 18, sliceMove, twistMove, all18),
    sliceFlip: buildCombinedPrune(495, 2048, 18, 18, sliceMove, flipMove, all18),
    cpEs: buildCombinedPrune(40320, 24, 10, 10, cpMove, esMove, all10),
    epEs: buildCombinedPrune(40320, 24, 10, 10, epMove, esMove, all10),
  };
  return T;
}

// Move restrictions: after a move on face f, the next move may not be on
// face f, nor on the opposite face in reverse order (f-3 for f >= 3).
// lastFace 6 means "no previous move". Moves on opposite faces commute, so
// forbidding the reverse order loses no solution.
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const n1 = [];
  const n2 = [];
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === last) continue;
    if (last < 6 && last >= 3 && f === last - 3) continue;
    n1.push(m);
  }
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const f = (m / 3) | 0;
    if (f === last) continue;
    if (last < 6 && last >= 3 && f === last - 3) continue;
    n2.push(k);
  }
  NEXT1.push(n1);
  NEXT2.push(n2);
}
const IN_P2 = new Uint8Array(18);
for (const m of P2_MOVES) IN_P2[m] = 1;

// Phase-2 DFS: one sequence of exactly maxDepth moves (over the 10 G1
// moves) that solves the G1 state, or null. `budget` is a per-attempt node
// budget: when it runs out the attempt is abandoned (a short completion, if
// one exists, is found quickly; a long one is not worth the nodes).
function dfsP2(cp, ep, es, depth, maxDepth, lastFace, path, budget) {
  if (budget.n >= budget.limit) { budget.stop = true; return null; }
  budget.n++;
  if (depth === maxDepth) {
    if (cp === 0 && ep === 0 && es === 0) return path.slice();
    return null;
  }
  const rem = maxDepth - depth;
  const lb = Math.max(T.cpEs[cp * 24 + es], T.epEs[ep * 24 + es]);
  if (lb > rem) return null;
  for (const k of NEXT2[lastFace]) {
    const m = P2_MOVES[k];
    path.push(m);
    const r = dfsP2(T.cpMove[cp * 10 + k], T.epMove[ep * 10 + k], T.esMove[es * 10 + k], depth + 1, maxDepth, (m / 3) | 0, path, budget);
    path.pop();
    if (r !== null) return r;
    if (budget.stop) return null;
  }
  return null;
}

// Try to complete one G1 state (reached by the first d1 moves of path):
// phase-2 depths ascending from the pruning lower bound, while the total
// stays under the best length found so far. Each depth gets its own small
// node budget; a state whose short completion is not found quickly is
// abandoned in favour of the next G1 state.
function tryPhase2(d1, path, ctx) {
  const cube1 = applyMoves(ctx.cube, path.slice(0, d1));
  const cp0 = permIndexOf(cube1.cp);
  const ep0 = epUDOf(cube1.ep);
  const es0 = esOf(cube1.ep);
  const lb2 = Math.max(T.cpEs[cp0 * 24 + es0], T.epEs[ep0 * 24 + es0]);
  const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
  for (let d2 = lb2; d1 + d2 < ctx.bestLen; d2++) {
    const budget = { n: 0, limit: ctx.phase2AttemptCap, stop: false };
    const p2 = dfsP2(cp0, ep0, es0, 0, d2, lastFace, [], budget);
    ctx.nodes += budget.n;
    if (p2 !== null) {
      ctx.best = path.slice(0, d1).concat(p2);
      ctx.bestLen = d1 + d2;
      return;
    }
    if (budget.stop || ctx.nodes >= ctx.limit) { ctx.stop = ctx.nodes >= ctx.limit; return; }
  }
}

// Phase-1 DFS: enumerate G1 states at exactly depth d1 (at most
// ctx.p1cap of them — enumerating all of them would spend the budget proving
// nothing); each one is offered to phase 2. Iterative deepening on d1
// happens in solveCube.
function dfsP1(tw, fl, sl, depth, d1, lastFace, path, ctx) {
  if (ctx.nodes >= ctx.limit) { ctx.stop = true; return; }
  ctx.nodes++;
  if (depth === d1) {
    if (tw === 0 && fl === 0 && sl === 0) {
      // A G1 state reached with a phase-2 move last is the same state an
      // earlier depth reached: skip it, its completion was already tried.
      if (d1 === 0 || !IN_P2[path[d1 - 1]]) {
        ctx.p1found++;
        tryPhase2(d1, path, ctx);
      }
      if (ctx.p1found >= ctx.p1cap) ctx.p1done = true;
    }
    return;
  }
  const rem = d1 - depth;
  const lb = Math.max(T.sliceTwist[sl * 2187 + tw], T.sliceFlip[sl * 2048 + fl], T.twistFlip[tw * 2048 + fl]);
  if (lb > rem) return;
  for (const m of NEXT1[lastFace]) {
    path[depth] = m;
    dfsP1(T.twistMove[tw * 18 + m], T.flipMove[fl * 18 + m], T.sliceMove[sl * 18 + m], depth + 1, d1, (m / 3) | 0, path, ctx);
    if (ctx.stop || ctx.p1done) return;
  }
}

// Solve one cube: phase-1 depths ascending from the pruning lower bound;
// every G1 state is completed by phase 2 ascending from its own lower
// bound. Keeps the shortest solution found within the node budget.
// Returns { moves, nodes } or null when nothing was found.
function solveCube(cube, cfg) {
  init();
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const ctx = { cube, nodes: 0, limit: cfg.nodeBudget, stop: false, best: null, bestLen: cfg.maxLength + 1, phase2AttemptCap: cfg.phase2AttemptCap, p1cap: cfg.phase1Collect, p1found: 0, p1done: false };
  const lb1 = Math.max(T.sliceTwist[sl0 * 2187 + tw0], T.sliceFlip[sl0 * 2048 + fl0]);
  const path = new Array(64);
  for (let d1 = lb1; d1 < ctx.bestLen && !ctx.stop; d1++) {
    ctx.p1found = 0;
    ctx.p1done = false;
    dfsP1(tw0, fl0, sl0, 0, d1, 6, path, ctx);
  }
  if (ctx.best === null) return { moves: null, nodes: ctx.nodes };
  return { moves: simplify(ctx.best), nodes: ctx.nodes };
}

const DEFAULT_CFG = {
  maxLength: 22,
  // 50M nodes per cube for the six-way multi-axis search (three phase-1
  // axes x cube/inverse, weighted [2,2,1,1,1,1] with carry-over):
  // practice score 716,323 in ~30 s total for 10 cubes on this VM.
  // Larger budgets were measured to buy almost nothing per unit time
  // (400M on one hard cube finds one more move in ~21 s), so this is the
  // point where the set still fits the runtime target with margin.
  nodeBudget: 50000000,
  // Caps measured and REMOVED: phase1Collect=100 / phase2AttemptCap=20000
  // made i003 unsolvable (the first 100 G1 states at a depth are the hard
  // ones; the solvable states sit deeper in DFS order, and a valid phase-2
  // completion can itself cost >20k nodes). Uncapped search is strictly
  // better on the practice set. Infinity = no cap.
  phase1Collect: Infinity,
  phase2AttemptCap: Infinity,
};

// Dev probes: combined-table coverage and max depths.
function tableInfo() {
  init();
  const info = {};
  for (const k of ['sliceTwist', 'sliceFlip', 'cpEs', 'epEs']) {
    let unreached = 0;
    let max = 0;
    for (let i = 0; i < T[k].length; i++) {
      if (T[k][i] < 0) unreached++;
      else if (T[k][i] > max) max = T[k][i];
    }
    info[k] = { size: T[k].length, unreached, max };
  }
  return info;
}

// The inverse cube state, and the inverse of a move sequence (reversed,
// each move inverted). A solution R for the inverse cube, inverted, solves
// the original cube — and two-phase often finds a shorter one on one side
// than the other, so solving both sides and taking the shorter helps.
function inverseCube(c) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
function invertMoves(moves) {
  return moves.slice().reverse().map((m) => {
    const base = m - (m % 3);
    const p = m % 3;
    return base + (p === 1 ? 1 : 2 - p);
  });
}

// ---- Whole-cube rotations, for multi-axis phase 1 ----
// Conjugating a cube by a rotation R (c' = R^-1 * c * R, in the transform
// algebra of composeMove) turns the standard UD-axis two-phase search on c'
// into a two-phase search on c whose phase-1 axis is the rotated axis.
// A solution of c' maps back move by move through the inverse conjugation.
// The rotation transforms are built from the facelet geometry: each
// facelet has a 3D position and an outward normal (x = R, y = U, z = F);
// a rotation permutes the facelets, and applying that permutation to the
// solved cube's facelets and reading the cubies back gives R as a cubie
// transform. Correctness is proven by the dev tests (conjugation commutes
// with moves, and mapped-back solutions solve the original cube).
function faceletCoords(i) {
  const f = (i / 9) | 0;
  const r = ((i % 9) / 3) | 0;
  const c = i % 3;
  // returns [px, py, pz, nx, ny, nz]
  switch (f) {
    case 0: return [c - 1, 1, r - 1, 0, 1, 0]; // U: row 0 at B, col 0 at L
    case 1: return [1, 1 - r, 1 - c, 1, 0, 0]; // R: col 0 at F
    case 2: return [c - 1, 1 - r, 1, 0, 0, 1]; // F
    case 3: return [c - 1, -1, 1 - r, 0, -1, 0]; // D: row 0 at F
    case 4: return [-1, 1 - r, c - 1, -1, 0, 0]; // L: col 0 at B
    default: return [1 - c, 1 - r, -1, 0, 0, -1]; // B: col 0 at R
  }
}
function rotationPerm(rot) {
  const dest = new Map();
  for (let i = 0; i < 54; i++) dest.set(faceletCoords(i).join(','), i);
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const [px, py, pz, nx, ny, nz] = faceletCoords(i);
    const a = rot(px, py, pz);
    const b = rot(nx, ny, nz);
    perm[i] = dest.get([a[0], a[1], a[2], b[0], b[1], b[2]].join(','));
  }
  return perm;
}
// Read the cubies of a facelet string whose centers need not be in place
// (a rotated solved cube): the same identification as cubeFromFacelets,
// without its center and round-trip checks.
function extractCubies(s) {
  const c = solvedCube();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
function transformsEqual(a, b) {
  for (let i = 0; i < 8; i++) if (a.cp[i] !== b.cp[i] || a.co[i] !== b.co[i]) return false;
  for (let i = 0; i < 12; i++) if (a.ep[i] !== b.ep[i] || a.eo[i] !== b.eo[i]) return false;
  return true;
}
let ROT = null;
function rotations() {
  if (ROT) return ROT;
  const solvedStr = cubeToFacelets(solvedCube());
  const defs = [
    (x, y, z) => [x, -z, y], // about the R-L axis: U -> F (phase-1 axis FB)
    (x, y, z) => [y, -x, z], // about the F-B axis: U -> R (phase-1 axis LR)
  ];
  ROT = defs.map((rot) => {
    const perm = rotationPerm(rot);
    const s2 = new Array(54);
    for (let i = 0; i < 54; i++) s2[perm[i]] = solvedStr[i];
    const R = extractCubies(s2.join(''));
    const Rinv = inverseCube(R);
    const conj = new Int8Array(18); // move on c -> corresponding move on c'
    const deconj = new Int8Array(18); // move on c' -> move on c (solution map)
    for (let m = 0; m < 18; m++) {
      const t = composeMove(composeMove(Rinv, MOVES[m]), R);
      conj[m] = MOVES.findIndex((mm) => transformsEqual(mm, t));
      const t2 = composeMove(composeMove(R, MOVES[m]), Rinv);
      deconj[m] = MOVES.findIndex((mm) => transformsEqual(mm, t2));
    }
    return { R, Rinv, conj, deconj };
  });
  return ROT;
}
function conjCube(c, rot) {
  return composeMove(composeMove(rot.Rinv, c), rot.R);
}

// Solve a cube from both sides (the cube and its inverse) with the node
// budget split between them; returns the shorter valid solution.
function solveCubeTwoSided(cube, cfg) {
  const half = { ...cfg, nodeBudget: Math.max(1, (cfg.nodeBudget / 2) | 0) };
  const a = solveCube(cube, half);
  const inv = inverseCube(cube);
  const b = solveCube(inv, half);
  let best = null;
  let nodes = a.nodes + b.nodes;
  if (a.moves !== null) best = a.moves;
  if (b.moves !== null) {
    const q = simplify(invertMoves(b.moves));
    if (best === null || q.length < best.length) best = q;
  }
  if (best === null) return null;
  return { moves: best, nodes };
}

// Commutation-aware shortening: opposite faces turn disjoint cubies, so
// they commute, and a pattern (f, t1) (g, t2) (f, t3) with g opposite f
// equals (g, t2) (f, t1 + t3) — always one move shorter, two when
// t1 + t3 = 0 (mod 4). Interleaved with ordinary same-face merging until
// a fixpoint. Only ever applied to a candidate that is then verified to
// still solve the cube, so it can shorten or leave a solution, never
// break one.
function simplify2(moves) {
  let a = simplify(moves).map((m) => [(m / 3) | 0, (m % 3) + 1]);
  let changed = true;
  while (changed) {
    changed = false;
    const out = [];
    for (const [f, t] of a) {
      const last = out[out.length - 1];
      if (last && last[0] === f) {
        const s = (last[1] + t) % 4;
        out.pop();
        if (s !== 0) out.push([f, s]);
        changed = true;
      } else out.push([f, t]);
    }
    a = out;
    for (let i = 0; i + 2 < a.length; i++) {
      const [f1, t1] = a[i];
      const [g, t2] = a[i + 1];
      const [f2, t3] = a[i + 2];
      if (f1 === f2 && g === (f1 < 3 ? f1 + 3 : f1 - 3)) {
        const s = (t1 + t3) % 4;
        const rep = s === 0 ? [[g, t2]] : [[g, t2], [f1, s]];
        a = a.slice(0, i).concat(rep, a.slice(i + 3));
        changed = true;
        break;
      }
    }
  }
  return a.map(([f, t]) => f * 3 + (t - 1));
}

// Solve one cube on every phase-1 axis (UD, FB, LR by conjugation) from
// both sides (the cube and its inverse): six sub-searches sharing one
// node budget. Two structural choices make the sharing efficient:
//   - carry-over: a sub-search that finishes early (it enumerated every
//     total length under the best it found, so more nodes cannot improve
//     it) hands its unspent nodes to the ones after it;
//   - incumbent capping: once a solution of length L is known, later
//     sub-searches only look for solutions of length < L (their
//     maxLength), so their nodes hunt improvements, not re-proofs.
// The UD axis, the proven one, runs first and with double weight.
// Returns the shortest verified solution found, or null.
const SUB_WEIGHTS = [2, 2, 1, 1, 1, 1]; // UD, UD-inv, FB, FB-inv, LR, LR-inv
function solveCubeMulti(cube, cfg) {
  init();
  const rots = rotations();
  const subs = [];
  for (let ri = -1; ri < rots.length; ri++) {
    for (const inv of [false, true]) subs.push({ ri, inv });
  }
  let remaining = cfg.nodeBudget;
  let best = null;
  let totalNodes = 0;
  const weights = cfg.weights ?? SUB_WEIGHTS;
  for (let s = 0; s < subs.length; s++) {
    if (remaining <= 0) break;
    const { ri, inv } = subs[s];
    let wLeft = 0;
    for (let k = s; k < subs.length; k++) wLeft += weights[k];
    const alloc = Math.max(1, Math.floor((remaining * weights[s]) / wLeft));
    let state = cube;
    if (ri >= 0) state = conjCube(state, rots[ri]);
    if (inv) state = inverseCube(state);
    const cap = best === null ? (cfg.seedCap !== undefined ? cfg.seedCap : cfg.maxLength) : best.length - 1;
    const r = solveCube(state, { ...cfg, nodeBudget: alloc, maxLength: cap });
    totalNodes += r.nodes;
    remaining -= r.nodes;
    if (r.moves !== null) {
      let mv = r.moves;
      if (inv) mv = invertMoves(mv);
      if (ri >= 0) mv = mv.map((m) => rots[ri].deconj[m]);
      mv = simplify(mv);
      if (best === null || mv.length < best.length) {
        const cand = simplify2(mv);
        if (cand.length < mv.length && isSolved(applyMoves(cube, cand))) mv = cand;
        best = mv;
      }
    }
  }
  if (best === null) return { moves: null, nodes: totalNodes };
  return { moves: best, nodes: totalNodes };
}

// Merge consecutive same-face moves (U U -> U2, U U' -> cancel, ...).
// A move's power p means p+1 quarter turns, so two same-face moves merge
// to (p1+1)+(p2+1) quarter turns mod 4. Returns a new list.
function simplify(moves) {
  let cur = moves.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const out = [];
    for (const m of cur) {
      const last = out[out.length - 1];
      if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
        const s = (last % 3) + (m % 3); // 0..4
        const face = last - (last % 3);
        out.pop();
        if (s === 0 || s === 4) out.push(face + 1); // half turn
        else if (s === 1) out.push(face + 2); // counter-quarter
        else if (s === 3) out.push(face + 0); // quarter
        // s === 2: the two cancel, push nothing
        changed = true;
      } else {
        out.push(m);
      }
    }
    cur = out;
  }
  return cur;
}


// ---- Entry point: the kit's I/O contract ----
// Reads MAKEFUN_INPUT_DIR/<id>/cube.txt for every instance id and writes
// MAKEFUN_OUTPUT_DIR/<id>/solution.txt (moves separated by spaces). If a
// cube cannot be solved within the node budget (never observed on the
// practice set), the answer is an empty line rather than a missing file:
// an unanswered instance still counts as answered-in-format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(facelets);
  let text = '';
  if (cube !== null) {
    const r = solveCubeMulti(cube, DEFAULT_CFG);
    if (r.moves !== null) text = r.moves.map((m) => MOVE_NAMES[m]).join(' ');
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text + '\n');
}
