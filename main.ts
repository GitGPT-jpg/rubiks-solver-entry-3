// Rubik's Cube solver for make.fun — Kociemba two-phase search, written from
// scratch. Node, no dependencies. Deterministic: fixed move order, work-count
// budgets only (no clock, no randomness, no environment reads).
//
// Reads $MAKEFUN_INPUT_DIR (default /input): one cube.txt (54 facelets,
// Kociemba order U R F D L B) per instance directory. Writes
// $MAKEFUN_OUTPUT_DIR/<id>/solution.txt: space-separated moves in the
// half-turn metric, one line.
//
// Method: phase 1 reaches the subgroup G1 (all edges and corners oriented,
// E-slice edges in the E slice) by IDA* over the coordinates twist (3^7),
// flip (2^11) and slice (C(12,4)), pruned by two BFS tables. Phase 2 solves
// inside G1 by IDA* over corner permutation (8!), U/D edge permutation (8!)
// and E-slice permutation (4!), pruned by two more BFS tables. The search
// tries increasing total lengths, shortest first, inside a fixed node budget
// per cube, so the output never depends on timing.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- moves
// The six face turns as cubie permutations, in the kit's cubie model:
// corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF DL
// DB FR FL BL BR (0..11). A move is face*3 + power (0 quarter, 1 half,
// 2 counter-quarter). Applying move m to a cube c:
//   newCp[to] = c.cp[m.cp[to]], newCo[to] = (c.co[m.cp[to]] + m.co[to]) % 3
//   newEp[to] = c.ep[m.ep[to]], newEo[to] = (c.eo[m.ep[to]] + m.eo[to]) % 2
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Compose two cubie moves: (a then b).cp[to] = a.cp[b.cp[to]] etc.
function compose(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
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

// The 18 moves, as cubie permutations.
const MV = [];
for (let f = 0; f < 6; f++) {
  let m = { cp: BASIC_CP[f], co: BASIC_CO[f], ep: BASIC_EP[f], eo: BASIC_EO[f] };
  MV.push(m);
  m = compose(m, { cp: BASIC_CP[f], co: BASIC_CO[f], ep: BASIC_EP[f], eo: BASIC_EO[f] });
  MV.push(m);
  m = compose(m, { cp: BASIC_CP[f], co: BASIC_CO[f], ep: BASIC_EP[f], eo: BASIC_EO[f] });
  MV.push(m);
}
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2 (stay inside G1).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
const C = [];
for (let n = 0; n <= 12; n++) {
  C.push([]);
  for (let k = 0; k <= 4; k++) {
    C[n][k] = k === 0 ? 1 : k > n ? 0 : C[n - 1][k - 1] + C[n - 1][k];
  }
}

// Corner orientation: base-3 number over the first 7 corners (0..2186).
function encTwist(co) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function decTwist(v, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = v % 3;
    v = (v / 3) | 0;
    s += co[i];
  }
  co[7] = (3 - (s % 3)) % 3;
}
// Edge orientation: base-2 number over the first 11 edges (0..2047).
function encFlip(eo) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function decFlip(v, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = v & 1;
    v >>= 1;
    s += eo[i];
  }
  eo[11] = s & 1;
}
// Slice: rank (0..494) of the 4-subset of positions holding an E-slice edge
// (pieces FR FL BL BR, ids 8..11). Rank = sum C[p_j][j+1] over the sorted
// E-edge positions p_0 < p_1 < p_2 < p_3; the coordinate is 494 minus that
// rank, so the solved cube (E edges at positions 8..11) is 0.
function encSlice(ep) {
  let r = 0;
  let j = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      r += C[i][j + 1];
      j++;
    }
  }
  return 494 - r;
}
function decSlice(v, isE) {
  for (let i = 0; i < 12; i++) isE[i] = false;
  let rank = 494 - v;
  let k = 4;
  for (let i = 11; i >= 0 && k > 0; i--) {
    if (C[i][k] <= rank) {
      isE[i] = true;
      rank -= C[i][k];
      k--;
    }
  }
}
// Lehmer code of a permutation of 0..n-1 (0..n!-1).
function encPerm(p, n) {
  let v = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    v += c * FACT[n - 1 - i];
  }
  return v;
}
function decPerm(v, p, n) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (v / f) | 0;
    v %= f;
    let cnt = -1;
    for (let j = 0; j < n; j++) {
      if (!used[j]) {
        cnt++;
        if (cnt === c) {
          p[i] = j;
          used[j] = true;
          break;
        }
      }
    }
  }
}

// ---------------------------------------------------------- move tables
// twistMove[t][m], flipMove[f][m], sliceMove[s][m]: coordinate after move m.
const twistMove = new Array(2187);
const flipMove = new Array(2048);
const sliceMove = new Array(495);
{
  const co = new Array(8);
  const nco = new Array(8);
  for (let t = 0; t < 2187; t++) {
    decTwist(t, co);
    const row = new Int32Array(18);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      for (let to = 0; to < 8; to++) nco[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      row[m] = encTwist(nco);
    }
    twistMove[t] = row;
  }
  const eo = new Array(12);
  const neo = new Array(12);
  for (let f = 0; f < 2048; f++) {
    decFlip(f, eo);
    const row = new Int32Array(18);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      for (let to = 0; to < 12; to++) neo[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      row[m] = encFlip(neo);
    }
    flipMove[f] = row;
  }
  // Slice: only the set of E-edge positions matters. After move m, position
  // `to` holds an E edge iff position mv.ep[to] held one before.
  const isE = new Array(12);
  const ep = new Array(12);
  for (let s = 0; s < 495; s++) {
    decSlice(s, isE);
    const row = new Int32Array(18);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      for (let to = 0; to < 12; to++) ep[to] = isE[mv.ep[to]] ? 8 : 0;
      row[m] = encSlice(ep);
    }
    sliceMove[s] = row;
  }
}
// Phase-2 move tables (10 moves only): corner permutation, U/D edge
// permutation, E-slice edge permutation.
const cpMove = new Array(40320);
const udMove = new Array(40320);
const eMove = new Array(24);
{
  const cp = new Array(8);
  const ncp = new Array(8);
  for (let c = 0; c < 40320; c++) {
    decPerm(c, cp, 8);
    const row = new Int32Array(10);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2[k]];
      for (let to = 0; to < 8; to++) ncp[to] = cp[mv.cp[to]];
      row[k] = encPerm(ncp, 8);
    }
    cpMove[c] = row;
  }
  const ep = new Array(12);
  const nep = new Array(12);
  for (let u = 0; u < 40320; u++) {
    decPerm(u, ep, 8);
    for (let i = 8; i < 12; i++) ep[i] = 8;
    const row = new Int32Array(10);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2[k]];
      for (let to = 0; to < 8; to++) nep[to] = ep[mv.ep[to]];
      row[k] = encPerm(nep, 8);
    }
    udMove[u] = row;
  }
  const e = new Array(4);
  const ne = new Array(4);
  for (let v = 0; v < 24; v++) {
    decPerm(v, e, 4);
    const row = new Int32Array(10);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2[k]];
      for (let to = 0; to < 4; to++) ne[to] = e[mv.ep[8 + to] - 8];
      row[k] = encPerm(ne, 4);
    }
    eMove[v] = row;
  }
}

// -------------------------------------------------------- pruning tables
// BFS distances from solved, -1 = unreachable in the subgroup. Built once;
// table build is deterministic and counted in the run's wall budget.
function buildPrun(nStates, nMoves, next) {
  const prun = new Int8Array(nStates).fill(-1);
  const q = new Int32Array(nStates);
  let qh = 0;
  let qt = 0;
  prun[0] = 0;
  q[qt++] = 0;
  while (qh < qt) {
    const s = q[qh++];
    const d = prun[s] + 1;
    for (let k = 0; k < nMoves; k++) {
      const ns = next(s, k);
      if (prun[ns] < 0) {
        prun[ns] = d;
        q[qt++] = ns;
      }
    }
  }
  return prun;
}
// flip+slice (2048*495) and twist+slice (2187*495): phase-1 heuristic.
const flipSlice = buildPrun(2048 * 495, 18, (s, m) => {
  const f = (s / 495) | 0;
  const sl = s % 495;
  return flipMove[f][m] * 495 + sliceMove[sl][m];
});
const twistSlice = buildPrun(2187 * 495, 18, (s, m) => {
  const t = (s / 495) | 0;
  const sl = s % 495;
  return twistMove[t][m] * 495 + sliceMove[sl][m];
});
// corner-perm + E-slice (40320*24) and UD-edge-perm + E-slice: phase-2.
const cpSlice = buildPrun(40320 * 24, 10, (s, k) => {
  const c = (s / 24) | 0;
  const e = s % 24;
  return cpMove[c][k] * 24 + eMove[e][k];
});
const udSlice = buildPrun(40320 * 24, 10, (s, k) => {
  const u = (s / 24) | 0;
  const e = s % 24;
  return udMove[u][k] * 24 + eMove[e][k];
});

// ------------------------------------------------------- facelet parsing
// Facelet indices: face f occupies 9*f..9*f+8 (U R F D L B, row-major).
const F = (face, n) => 9 * 'URFDLB'.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)],
  [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)],
  [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)],
  [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)],
  [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)],
  [F('U', 8), F('F', 2)],
  [F('U', 4), F('L', 2)],
  [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)],
  [F('D', 2), F('F', 8)],
  [F('D', 4), F('L', 8)],
  [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)],
  [F('F', 4), F('L', 6)],
  [F('B', 6), F('L', 4)],
  [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie form.
function parseCube(s) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f0 = CORNER_FACELET[i][0];
    const f1 = CORNER_FACELET[i][1];
    const f2 = CORNER_FACELET[i][2];
    const key = [s[f0], s[f1], s[f2]].sort().join('');
    let p = -1;
    for (let j = 0; j < 8; j++) {
      if (CORNER_COLOR[j].split('').sort().join('') === key) {
        p = j;
        break;
      }
    }
    cp[i] = p;
    // The U/D colour of the piece sits at facelet f0 when untwisted; the
    // twist is where that colour actually is among the three facelets.
    const n = CORNER_COLOR[p].indexOf(s[f0]);
    co[i] = (3 - n) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const f0 = EDGE_FACELET[i][0];
    const f1 = EDGE_FACELET[i][1];
    const key = [s[f0], s[f1]].sort().join('');
    let p = -1;
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j].split('').sort().join('') === key) {
        p = j;
        break;
      }
    }
    ep[i] = p;
    eo[i] = s[f0] === EDGE_COLOR[p][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- search
// Node budget per cube (work-counted, deterministic). Phase-1 and phase-2
// nodes share one counter per cube; the wall budget is never read.
const NODES_PER_CUBE = 4000000;
// Nodes one phase-2 attempt (one G1 state, all its deepening levels) may
// spend before that state is abandoned for the next phase-1 solution.
const P2_CALL_CAP = 40000;

let nodes = 0;
let nodeLimit = 0;
let stopped = false;
let lastNodes = 0;
let p2Start = 0;
let found = null; // array of move indices, once a full solution is found
const path1 = []; // phase-1 moves on the current DFS path

// Mutable cube state along the phase-1 DFS path.
const scp = new Array(8);
const sep = new Array(12);
const tmpCp = new Array(8);
const tmpEp = new Array(12);
let curTwist = 0;
let curFlip = 0;
let curSlice = 0;

function applyMove(m) {
  const mv = MV[m];
  for (let to = 0; to < 8; to++) tmpCp[to] = scp[mv.cp[to]];
  for (let to = 0; to < 8; to++) scp[to] = tmpCp[to];
  for (let to = 0; to < 12; to++) tmpEp[to] = sep[mv.ep[to]];
  for (let to = 0; to < 12; to++) sep[to] = tmpEp[to];
  curTwist = twistMove[curTwist][m];
  curFlip = flipMove[curFlip][m];
  curSlice = sliceMove[curSlice][m];
}
function unapplyMove(m) {
  // Inverse of move f*3+p is f*3+(2-p).
  applyMove((m - (m % 3)) + (2 - (m % 3)));
}

// Phase-2 depth-limited DFS inside G1. Returns 0 = no solution within the
// limit, 1 = found (sets `found`), 2 = aborted (node cap or global budget).
function dfs2(cpC, udC, eC, depth, maxD2, lastFace, path2) {
  if (stopped) return 2;
  if (++nodes > nodeLimit) {
    stopped = true;
    return 2;
  }
  if (nodes - p2Start > P2_CALL_CAP) return 2;
  if (cpC === 0 && udC === 0 && eC === 0) {
    found = path1.concat(path2);
    return 1;
  }
  if (depth === maxD2) return 0;
  const rem = maxD2 - depth;
  const h = Math.max(cpSlice[cpC * 24 + eC], udSlice[udC * 24 + eC]);
  if (h < 0 || h > rem) return 0;
  for (let k = 0; k < 10; k++) {
    const m = P2[k];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    path2.push(m);
    const r = dfs2(cpMove[cpC][k], udMove[udC][k], eMove[eC][k], depth + 1, maxD2, f, path2);
    path2.pop();
    if (r !== 0) return r;
  }
  return 0;
}

// Try phase 2 from the current G1 state with one depth-limited DFS (limit
// maxTotal - depth1). A single dive finds a solution within the cap fast
// when one exists; iterative deepening would re-pay every failed shallow
// level. Returns true when a solution was found or the global budget ran
// out (stop everything); false to keep enumerating phase-1 states.
function tryPhase2(maxTotal, depth1, lastFace) {
  const cpC = encPerm(scp, 8);
  const udC = encPerm(sep.slice(0, 8), 8);
  const e4 = [sep[8] - 8, sep[9] - 8, sep[10] - 8, sep[11] - 8];
  const eC = encPerm(e4, 4);
  const cap = maxTotal - depth1;
  const h2 = Math.max(cpSlice[cpC * 24 + eC], udSlice[udC * 24 + eC]);
  if (h2 < 0 || h2 > cap) return false;
  p2Start = nodes;
  dfs2(cpC, udC, eC, 0, cap, lastFace, []);
  if (found) return true;
  if (stopped) return true;
  return false;
}

// Phase-1 DFS to EXACTLY maxD1 moves. At a G1 state, try phase 2 with the
// remaining total budget. Always restores the cube state and the path
// before returning, on every path.
function dfs1(depth, maxD1, maxTotal, lastFace) {
  if (stopped) return true;
  if (++nodes > nodeLimit) {
    stopped = true;
    return true;
  }
  if (depth === maxD1) {
    if (curTwist === 0 && curFlip === 0 && curSlice === 0) {
      return tryPhase2(maxTotal, depth, lastFace);
    }
    return false;
  }
  const rem = maxD1 - depth;
  const h = Math.max(flipSlice[curFlip * 495 + curSlice], twistSlice[curTwist * 495 + curSlice]);
  if (h < 0 || h > rem) return false;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    applyMove(m);
    path1.push(m);
    const r = dfs1(depth + 1, maxD1, maxTotal, f);
    path1.pop();
    unapplyMove(m);
    if (r) return true;
  }
  return false;
}

function resetState(cube) {
  for (let i = 0; i < 8; i++) scp[i] = cube.cp[i];
  for (let i = 0; i < 12; i++) sep[i] = cube.ep[i];
  curTwist = encTwist(cube.co);
  curFlip = encFlip(cube.eo);
  curSlice = encSlice(cube.ep);
  path1.length = 0;
}

// One bounded search pass: any solution of at most maxTotal moves, spending
// at most `allowance` nodes. Phase-1 depth is deepened from its lower bound
// upward, so solutions are found at the shallowest phase-1 depth that works
// instead of enumerating the deep tree first. Returns the solution or null.
function attempt(cube, maxTotal, allowance) {
  resetState(cube);
  nodeLimit = nodes + allowance;
  stopped = false;
  found = null;
  const rootH = Math.max(
    flipSlice[curFlip * 495 + curSlice],
    twistSlice[curTwist * 495 + curSlice],
  );
  for (let d1 = rootH; d1 <= 12 && d1 <= maxTotal; d1++) {
    if (dfs1(0, d1, maxTotal, -1)) break;
    if (found || stopped) break;
  }
  return found;
}

// Solve one cube. Returns move indices, or [] when unsolved (never for a
// legal scramble inside the budgets, but the format must still be answered).
function solveCube(cube) {
  resetState(cube);
  let solved = curTwist === 0 && curFlip === 0 && curSlice === 0;
  if (solved) {
    for (let i = 0; i < 8; i++) if (cube.cp[i] !== i) solved = false;
    for (let i = 0; i < 12; i++) if (cube.ep[i] !== i) solved = false;
  }
  if (solved) {
    lastNodes = 0;
    return [];
  }
  nodes = 0;
  // First pass: look for a solution up to 21 moves. A tight cap keeps
  // failed phase-2 attempts cheap (the pruning is strong when the cap is
  // close to the heuristic), and the phase-1 search meets enough G1 states
  // that one usually fits. Looser caps follow only if 21 fails.
  let best = null;
  for (const cap of [21, 22, 23, 24]) {
    best = attempt(cube, cap, 1000000);
    if (best) break;
    if (nodes >= NODES_PER_CUBE) break;
  }
  // Improve while there is budget: look for one move shorter each time.
  // Improvement attempts get a larger allowance than the earlier failed
  // attempt at the same cap, so they explore new ground instead of
  // deterministically repeating it.
  while (best && best.length > 18 && nodes < NODES_PER_CUBE) {
    const allowance = Math.min(500000, NODES_PER_CUBE - nodes);
    const shorter = attempt(cube, best.length - 1, allowance);
    if (shorter && shorter.length < best.length) {
      best = shorter;
    } else {
      break;
    }
  }
  if (!best && nodes < NODES_PER_CUBE) {
    // Loose fallback: any solution up to 28 moves beats no solution.
    best = attempt(cube, 28, NODES_PER_CUBE - nodes);
  }
  lastNodes = nodes;
  return best || [];
}

// ------------------------------------------------------------------ main
function main() {
  const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(IN).sort()) {
    const facelets = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
    const cube = parseCube(facelets);
    const sol = solveCube(cube);
    const used = lastNodes;
    mkdirSync(join(OUT, id), { recursive: true });
    writeFileSync(
      join(OUT, id, 'solution.txt'),
      sol.map((m) => MOVE_NAMES[m]).join(' ') + '\n',
    );
    console.error(`${id}: ${sol.length} moves, ${used} nodes`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

// Test hooks (unused by the grader): let a test import the pieces.
export {
  parseCube,
  MV,
  MOVE_NAMES,
  P2,
  encTwist,
  decTwist,
  encFlip,
  decFlip,
  encSlice,
  decSlice,
  encPerm,
  decPerm,
  twistMove,
  flipMove,
  sliceMove,
  cpMove,
  udMove,
  eMove,
  flipSlice,
  twistSlice,
  cpSlice,
  udSlice,
  solveCube,
};
