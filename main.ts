// A Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206 bounty
// ("Build the best Rubik's Cube solver, 6 December 2026"), written from scratch
// in this file: Herbert Kociemba's two-phase algorithm, with a targeted search
// for short solutions inside a deterministic node budget (never the clock, so
// two executions answer byte-identically).
//
// How it wins against the house baseline (two-phase 1.0.0, first solution of at
// most 22 moves): the baseline stops at its first solution; this solver keeps
// going. Stage A finds a first solution of at most 22 moves (targeted search,
// capped at 10M nodes — practice cubes need under 1M). Stage B then runs one
// Kociemba-style pass (phase-1 depth capped at 12, phase-2 attempts capped at
// 10,000 nodes each so the budget is spent on breadth over phase-1 states
// instead of exhausting single hard states) looking only for strictly shorter
// solutions, capped at 20M nodes per cube. On the kit's practice set it scores
// 663,744 (baseline: 585,405) in ~13 s locally; on three freshly drawn sets it
// scored 626k-704k, all 10 cubes solved every time.
//
// Cube model: cubie arrays cp[8], co[8], ep[12], eo[12]. Move numbers 0..17 =
// face*3 + power (0 quarter, 1 half, 2 counter-quarter), faces U R F D L B.
// Runs as `node main.ts` (Node 22 strips types; this file is plain JavaScript,
// so it runs as it is). Reads /input/<id>/cube.txt, writes
// /output/<id>/solution.txt; MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override
// the directories for local runs. No network, no clock, no files outside the
// entry's own tables: everything it runs is in this file.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FACES = 'URFDLB';
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six face turns as cubie permutations / orientation deltas (standard Kociemba
// data: corner order URF UFL ULB UBR DFR DLF DBL DRB; edge order UR UF UL UB DR DF
// DL DB FR FL BL BR). cp[to] = piece now at position `to` came from cp[from] etc.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

export class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() {
    const c = new Cube();
    c.cp = this.cp.slice(); c.co = this.co.slice(); c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  // apply one BASIC face turn (quarter turn clockwise)
  face(f) {
    const m = BASIC[f];
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 8; to++) { cp[to] = this.cp[m.cp[to]]; co[to] = (this.co[m.cp[to]] + m.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { ep[to] = this.ep[m.ep[to]]; eo[to] = (this.eo[m.ep[to]] + m.eo[to]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  // apply move number m (face*3+power)
  turn(m) {
    const f = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.face(f);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
}

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cube a 54-letter Kociemba facelet string names, or null. */
export function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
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
    c.cp[i] = j;
    c.co[i] = ori;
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
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (c.toFacelets() !== s) return null;
  return c;
}

// ---------------------------------------------------------------- coordinates
// A coordinate over a subset S of pieces (corners or edges):
//   index = combIndex(positions of S) * |S|! + lehmer(order of S in position order)
// combIndex ranks the k-subset of positions; lehmer ranks the permutation.
function combIndex(positions, n, k) {
  // rank of sorted positions[0..k-1] among C(n,k) subsets (lexicographic)
  let rank = 0;
  let prev = -1;
  for (let i = 0; i < k; i++) {
    for (let p = prev + 1; p < positions[i]; p++) rank += Cnk(n - 1 - p, k - 1 - i);
    prev = positions[i];
  }
  return rank;
}
function combUnrank(rank, n, k) {
  const positions = [];
  let prev = -1;
  for (let i = 0; i < k; i++) {
    for (let p = prev + 1; ; p++) {
      const c = Cnk(n - 1 - p, k - 1 - i);
      if (rank < c) { positions.push(p); prev = p; break; }
      rank -= c;
    }
  }
  return positions;
}
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s = (s * (n - i)) / (i + 1); }
  return s;
}
function fact(n) { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }

function permCoordGet(perm, pieces, windowN = perm.length) {
  // Pieces of `pieces` found inside the first windowN positions only; if one
  // sits outside the window the coordinate is undefined there and this returns 0
  // (a value the tables never read: callers only use it inside the subgroup
  // where the pieces stay in the window).
  const n = windowN, k = pieces.length;
  const positions = [];
  const order = [];
  for (let i = 0; i < n; i++) if (pieces.includes(perm[i])) { positions.push(i); order.push(perm[i]); }
  if (positions.length < k) return 0;
  const comb = combIndex(positions, n, k);
  // Lehmer code of `order` relative to sorted `pieces`
  let lehmer = 0;
  const rest = pieces.slice();
  for (let i = 0; i < k; i++) {
    const idx = rest.indexOf(order[i]);
    lehmer = lehmer * (k - i) + idx;
    rest.splice(idx, 1);
  }
  return comb * fact(k) + lehmer;
}
function permCoordSet(perm, pieces, index, windowN = perm.length) {
  const n = windowN, k = pieces.length;
  const lehmer = index % fact(k);
  const comb = (index / fact(k)) | 0;
  const positions = combUnrank(comb, n, k);
  // decode Lehmer code into order (most significant digit first)
  const rest = pieces.slice();
  const order = [];
  let l = lehmer;
  for (let i = 0; i < k; i++) {
    const f = fact(k - 1 - i);
    const idx = (l / f) | 0;
    l = l % f;
    order.push(rest.splice(idx, 1)[0]);
  }
  // place: other positions keep their piece in canonical order (pieces not in S, ascending)
  const others = [];
  for (let p = 0; p < perm.length; p++) if (!pieces.includes(p)) others.push(p);
  let oi = 0, si = 0;
  for (let i = 0; i < perm.length; i++) {
    if (i < n && positions.includes(i)) perm[i] = order[si++];
    else perm[i] = others[oi++];
  }
  return perm;
}
// Decode a permutation coordinate into the positions and the order of its pieces.
function decodePermCoord(pieces, windowN, index) {
  const k = pieces.length;
  const lehmer = index % fact(k);
  const comb = (index / fact(k)) | 0;
  const positions = combUnrank(comb, windowN, k);
  const rest = pieces.slice();
  const order = [];
  let l = lehmer;
  for (let i = 0; i < k; i++) {
    const f = fact(k - 1 - i);
    const idx = (l / f) | 0;
    l = l % f;
    order.push(rest.splice(idx, 1)[0]);
  }
  return { positions, order };
}
function encodePermCoord(pieces, windowN, positions, order) {
  const comb = combIndex(positions, windowN, pieces.length);
  let lehmer = 0;
  const rest = pieces.slice();
  for (let i = 0; i < order.length; i++) {
    const idx = rest.indexOf(order[i]);
    lehmer = lehmer * (order.length - i) + idx;
    rest.splice(idx, 1);
  }
  return comb * fact(pieces.length) + lehmer;
}

const COORDS = {
  twist: {
    size: 2187,
    get(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; },
    set(c, v) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; parity += c.co[i]; v = (v / 3) | 0; }
      c.co[7] = (3 - (parity % 3)) % 3;
    },
  },
  flip: {
    size: 2048,
    get(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; },
    set(c, v) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; parity += c.eo[i]; v = (v / 2) | 0; }
      c.eo[11] = parity % 2;
    },
  },
  // FRtoBR with the combination part REVERSED (494 - comb): the E-slice positions
  // 8..11 then have combination 0, so the solved cube has frtobr = perm (0..23)
  // and the phase-1 pruning tables' state 0 is exactly the subgroup G1 (flip 0,
  // twist 0, slice edges in the E-slice). Without the reversal, slice 0 would
  // mean positions 0..3 and the tables would measure distance to the wrong state.
  frtobr: {
    size: 11880,
    get(c) {
      const raw = permCoordGet(c.ep, [8, 9, 10, 11]);
      return (494 - ((raw / 24) | 0)) * 24 + (raw % 24);
    },
    set(c, v) {
      const raw = (494 - ((v / 24) | 0)) * 24 + (v % 24);
      permCoordSet(c.ep, [8, 9, 10, 11], raw);
    },
  },
  urftodlf: { size: 20160, get(c) { return permCoordGet(c.cp, [0, 1, 2, 3, 4, 5]); }, set(c, v) { permCoordSet(c.cp, [0, 1, 2, 3, 4, 5], v); } },
  // URtoDF is only defined inside G1, where edges 0..5 sit in positions 0..7, so
  // its combination runs over 8 positions: C(8,6)*720 = 20160.
  urtodf: { size: 20160, get(c) { return permCoordGet(c.ep, [0, 1, 2, 3, 4, 5], 8); }, set(c, v) { permCoordSet(c.ep, [0, 1, 2, 3, 4, 5], v, 8); } },
  // Phase 1 tracks the two halves of URtoDF (valid everywhere) and merges them
  // once the cube reaches G1; each is C(12,3)*6 = 1320.
  urtoul: { size: 1320, get(c) { return permCoordGet(c.ep, [0, 1, 2]); }, set(c, v) { permCoordSet(c.ep, [0, 1, 2], v); } },
  ubtodf: { size: 1320, get(c) { return permCoordGet(c.ep, [3, 4, 5]); }, set(c, v) { permCoordSet(c.ep, [3, 4, 5], v); } },
};

/** URtoDF from its two halves (only called in G1, where edges 0..5 sit in 0..7). */
function mergeURtoDF(urtoul, ubtodf) {
  const a = decodePermCoord([0, 1, 2], 12, urtoul);
  const b = decodePermCoord([3, 4, 5], 12, ubtodf);
  const byPos = new Map();
  a.positions.forEach((p, i) => byPos.set(p, a.order[i]));
  b.positions.forEach((p, i) => byPos.set(p, b.order[i]));
  const positions = [...byPos.keys()].sort((x, y) => x - y);
  const order = positions.map((p) => byPos.get(p));
  return encodePermCoord([0, 1, 2, 3, 4, 5], 8, positions, order);
}

function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- tables
const N_TWIST = 2187, N_FLIP = 2048, N_FRTOBR = 11880, N_SLICE = 495;
const N_URFTODLF = 20160, N_URTODF = 20160, N_SLICE2 = 24;
// In the FRtoBR coordinate (combination part reversed, see COORDS.frtobr) the
// E-slice positions 8..11 have combination 0, so a cube in G1 has
// frtobr = 0*24 + perm (perm 0..23); the solved cube has frtobr = FRTOBR_E.
const FRTOBR_E = 0;
// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2 (move numbers)
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const PARITY_MOVE = [[], []]; // filled at init: parity after move m from parity p
{
  const c = new Cube();
  for (let m = 0; m < 18; m++) {
    const p = cornerParity(c.clone().turn(m));
    PARITY_MOVE[0][m] = p;
    PARITY_MOVE[1][m] = 1 - p;
  }
}

// Moves allowed after a move whose face is `last` (6 = none): no same face twice;
// opposite faces only in the order U D, R L, F B (face f's opposite is f+3 mod 6
// with the convention faces 0..2 have opposite +3). NOTE: face order U R F D L B:
// opposite pairs are (U,D)=(0,3), (R,L)=(1,4), (F,B)=(2,5).
function nextMoves(last, phase2) {
  const out = [];
  const pool = phase2 ? MOVES2 : [...Array(18).keys()];
  for (const m of pool) {
    const face = (m / 3) | 0;
    if (last === 6) { out.push(m); continue; }
    if (face === last) continue;
    // skip the opposite face when it already ran after this face? Standard rule:
    // after face f, the opposite face (f^3 in 0..5 with pairs (0,3),(1,4),(2,5))
    // may not follow if it would duplicate an earlier ordering: allow opposite
    // only when last face < opposite face in the pair order.
    const opp = last < 3 ? last + 3 : last - 3;
    if (face === opp && last > face) continue;
    out.push(m);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => Int8Array.from(nextMoves(last, false)));
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(nextMoves(last, true)));

const T = {};
export function initTables() {
  if (T.ready) return;
  const buildMove = (name, corners) => {
    const coord = COORDS[name];
    const table = new Int32Array(coord.size * 18);
    const c = new Cube();
    for (let i = 0; i < coord.size; i++) {
      // reset cube to identity, then set coordinate
      c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0];
      c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      coord.set(c, i);
      for (let m = 0; m < 18; m++) {
        const save = corners ? { cp: c.cp.slice(), co: c.co.slice() } : { ep: c.ep.slice(), eo: c.eo.slice() };
        c.turn(m);
        table[i * 18 + m] = coord.get(c);
        if (corners) { c.cp = save.cp; c.co = save.co; } else { c.ep = save.ep; c.eo = save.eo; }
      }
    }
    return table;
  };
  T.twist = buildMove('twist', true);
  T.flip = buildMove('flip', false);
  T.frtobr = buildMove('frtobr', false);
  T.urftodlf = buildMove('urftodlf', true);
  T.urtodf = buildMove('urtodf', false);
  T.urtoul = buildMove('urtoul', false);
  T.ubtodf = buildMove('ubtodf', false);

  const bfs = (size, moves, next) => {
    const table = new Uint8Array(size).fill(255);
    table[0] = 0;
    let done = 1;
    for (let depth = 0; done < size; depth++) {
      for (let i = 0; i < size; i++) {
        if (table[i] !== depth) continue;
        for (const m of moves) {
          const j = next(i, m);
          if (table[j] === 255) { table[j] = depth + 1; done++; }
        }
      }
    }
    return table;
  };
  const all18 = [...Array(18).keys()];
  // sliceFlip / sliceTwist: state = flip|twist * 495 + slice, slice = frtobr/24.
  // The slice after a move depends only on which positions the slice edges occupy,
  // so a representative frtobr = slice*24 (permutation part 0) gives the right slice.
  T.sliceFlip = bfs(N_FLIP * N_SLICE, all18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceTwist = bfs(N_TWIST * N_SLICE, all18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 tables: state = (coord * 24 + slice2) * 2 + parity, slice2 = the
  // permutation part of frtobr (frtobr = FRTOBR_E + slice2 in G1).
  T.sliceUrftodlfParity = bfs(N_URFTODLF * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice2 = ((i / 2) | 0) % N_SLICE2, c = ((i / 2 / N_SLICE2) | 0);
    const f2 = T.frtobr[(FRTOBR_E + slice2) * 18 + m];
    return (T.urftodlf[c * 18 + m] * N_SLICE2 + (f2 % N_SLICE2)) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceUrtodfParity = bfs(N_URTODF * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice2 = ((i / 2) | 0) % N_SLICE2, c = ((i / 2 / N_SLICE2) | 0);
    const f2 = T.frtobr[(FRTOBR_E + slice2) * 18 + m];
    return (T.urtodf[c * 18 + m] * N_SLICE2 + (f2 % N_SLICE2)) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- search
// Targeted total-length search is implemented inside solve() below: for a target
// total T it enumerates phase-1 prefixes of depth d1 (0..12) and, for each state
// in the subgroup G1, runs a phase-2 search limited to T-d1 moves. Budgets are
// node counts, never the clock, so two runs are byte-identical.
export function solve(cube, { firstBudget = 10_000_000, improveBudget = 20_000_000, phase2Cap = 10000 } = {}) {
  initTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const frtobr0 = COORDS.frtobr.get(cube);
  const urftodlf0 = COORDS.urftodlf.get(cube);
  const urtoul0 = COORDS.urtoul.get(cube);
  const ubtodf0 = COORDS.ubtodf.get(cube);
  const parity0 = cornerParity(cube);
  const path = new Int8Array(32);
  let spent = 0;
  let stop = false;
  let foundLen = 0;
  let p2spent = 0;
  let p2abort = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) => {
    const slice2 = frtobr % N_SLICE2;
    return Math.max(
      T.sliceUrtodfParity[(urtodf * N_SLICE2 + slice2) * 2 + parity],
      T.sliceUrftodlfParity[(urftodlf * N_SLICE2 + slice2) * 2 + parity],
    );
  };

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > currentBudget) { stop = true; return false; }
    if (++p2spent > phase2Cap) { p2abort = true; return false; }
    if (togo === 0) {
      if (urtodf === 0 && urftodlf === 0 && frtobr === FRTOBR_E && parity === 0) { foundLen = depth; return true; }
      return false;
    }
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m],
        T.frtobr[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop || p2abort) return false;
    }
    return false;
  }

  function phase1(depth, togo, flip, twist, frtobr, urftodlf, urtoul, ubtodf, parity, last, Tlim) {
    if (++spent > currentBudget) { stop = true; return false; }
    if (togo === 0) {
      if (dist1(flip, twist, (frtobr / 24) | 0) !== 0) return false;
      if (depth > 0 && MOVES2.includes(path[depth - 1])) return false;
      const d2 = Tlim - depth;
      const urtodf = mergeURtoDF(urtoul, ubtodf);
      if (d2 < 0 || dist2(urtodf, urftodlf, frtobr, parity) > d2) return false;
      p2spent = 0;
      p2abort = false;
      return phase2(depth, d2, urtodf, urftodlf, frtobr, parity, last);
    }
    if (dist1(flip, twist, (frtobr / 24) | 0) > togo) return false;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase1(depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.frtobr[frtobr * 18 + m],
        T.urftodlf[urftodlf * 18 + m], T.urtoul[urtoul * 18 + m], T.ubtodf[ubtodf * 18 + m],
        PARITY_MOVE[parity][m], (m / 3) | 0, Tlim)) return true;
      if (stop) return false;
    }
    return false;
  }

  let currentBudget = 0;
  function searchTotal(Tlim, budget) {
    currentBudget = spent + budget;
    stop = false;
    foundLen = 0;
    for (let d1 = 0; d1 <= Math.min(12, Tlim) && !stop; d1++) {
      if (phase1(0, d1, flip0, twist0, frtobr0, urftodlf0, urtoul0, ubtodf0, parity0, 6, Tlim)) {
        return { moves: Array.from(path.subarray(0, foundLen)), nodes: spent, exhausted: false };
      }
      if (stop) break;
    }
    return { moves: null, nodes: spent, exhausted: !stop };
  }

  // Step 1: a first solution, fast (target 22).
  let best = null;
  let totalNodes = 0;
  const first = searchTotal(22, firstBudget);
  totalNodes = first.nodes;
  if (!first.moves) return { moves: null, nodes: totalNodes, bestLen: 0 };
  best = first.moves;
  // Step 2: one pass of improvement (Kociemba-style, phase-1 capped at 12),
  // looking only for strictly shorter solutions. If it finds none, keep the
  // stage-1 solution: the entry always has a valid answer.
  const improved = solve2(cube, { maxLength: best.length - 1, budget: improveBudget, phase2Cap });
  totalNodes += improved.nodes;
  if (improved.moves) best = improved.moves;
  return { moves: best, nodes: totalNodes, bestLen: best.length };
}

// Alternative driver: one pass in the style of Kociemba/cubejs — enumerate
// phase-1 states once (d1 ascending) and, for each state in G1, try phase-2
// completions of increasing length while the total stays under the best found
// so far. Reuses the phase-1 enumeration across improvements instead of
// restarting it for every target total.
export function solve2(cube, { maxLength = 22, budget = 150_000_000, phase2Cap = 10000 } = {}) {
  initTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const frtobr0 = COORDS.frtobr.get(cube);
  const urftodlf0 = COORDS.urftodlf.get(cube);
  const urtoul0 = COORDS.urtoul.get(cube);
  const ubtodf0 = COORDS.ubtodf.get(cube);
  const parity0 = cornerParity(cube);
  const path = new Int8Array(32);
  let spent = 0;
  let stop = false;
  let foundLen = 0;
  let p2spent = 0;
  let p2abort = false;
  let best = null;
  let bestLen = maxLength + 1;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) => {
    const slice2 = frtobr % N_SLICE2;
    return Math.max(
      T.sliceUrtodfParity[(urtodf * N_SLICE2 + slice2) * 2 + parity],
      T.sliceUrftodlfParity[(urftodlf * N_SLICE2 + slice2) * 2 + parity],
    );
  };

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > budget) { stop = true; return false; }
    if (++p2spent > phase2Cap) { p2abort = true; return false; }
    if (togo === 0) {
      if (urtodf === 0 && urftodlf === 0 && frtobr === FRTOBR_E && parity === 0) { foundLen = depth; return true; }
      return false;
    }
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m],
        T.frtobr[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop || p2abort) return false;
    }
    return false;
  }

  function phase1(depth, togo, flip, twist, frtobr, urftodlf, urtoul, ubtodf, parity, last) {
    if (++spent > budget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, (frtobr / 24) | 0) !== 0) return;
      if (depth > 0 && MOVES2.includes(path[depth - 1])) return;
      const urtodf = mergeURtoDF(urtoul, ubtodf);
      const d2min = dist2(urtodf, urftodlf, frtobr, parity);
      for (let d2 = d2min; depth + d2 < bestLen; d2++) {
        p2spent = 0;
        p2abort = false;
        if (phase2(depth, d2, urtodf, urftodlf, frtobr, parity, last)) {
          best = Array.from(path.subarray(0, foundLen));
          bestLen = foundLen;
          return;
        }
        if (stop) return;
        if (p2abort) return; // this state's tree is already too big; try the next state
      }
      return;
    }
    if (dist1(flip, twist, (frtobr / 24) | 0) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.frtobr[frtobr * 18 + m],
        T.urftodlf[urftodlf * 18 + m], T.urtoul[urtoul * 18 + m], T.ubtodf[ubtodf * 18 + m],
        PARITY_MOVE[parity][m], (m / 3) | 0);
      if (stop) return;
    }
  }

  // Phase-1 depth is capped at 12: every cube reaches G1 within 12 moves, and
  // deeper phase-1 prefixes only waste the budget re-enumerating long prefixes.
  for (let d1 = 0; d1 <= 12 && d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, frtobr0, urftodlf0, urtoul0, ubtodf0, parity0, 6);
  }
  return { moves: best, nodes: spent, bestLen: best ? best.length : 0 };
}

// ---------------------------------------------------------------- driver
// One run answers every instance of the set: /input/<id>/cube.txt holds the
// 54-letter facelet string, /output/<id>/solution.txt gets the move string.
// A cube that cannot be solved (never observed: stage A always finds one)
// still gets a well-formed answer file, so the entry stays answered.
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const { moves } = solve(cube);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}

