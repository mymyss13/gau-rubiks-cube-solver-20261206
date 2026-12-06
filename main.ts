// GAU Rubik's Cube solver — run rubiks-cube-solver-01-run-20261206.
// Fresh implementation of Kociemba's two-phase algorithm, written in this session
// from the kit's specification (RULES.txt) and the standard cubie model the kit ships.
// Goal: beat the family practice marks (HOOK 716,323; MYMY 667,388) on this run's
// practice set; the house baseline two-phase 1.0.0 scores 585,405 there.
//
// Design:
//  - Coordinates: twist (2187), flip (2048), FRtoBR (11880), URFtoDLF (20160),
//    URtoDF (20160), URtoUL (1320), UBtoDF (1320); pruning tables built by queue BFS.
//  - Search: iterative-deepening phase 1 into <U,D,R2,F2,L2,B2>, then phase 2 inside it.
//    Node-budgeted only (never the wall clock), so the two graded executions agree.
//  - Three axes: the phase-1 subgroup depends on which face pair is U/D, so each cube
//    is tried with the UD, FB and LR axes (by relabelling the cube through a rotation)
//    and the shortest solution wins.
//  - Budget: a short probe on every axis first, then the remaining node budget goes to
//    the worst cubes on their best axis. Worst instance gates the entry, not the mean.
//
// Runtime: Node 22, no network, 1 CPU / 512 MB, 60 s wall for the whole set of 10.
// Everything this program runs is in this file; it reads only /input and writes /output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---------------------------------------------------------------- cubie model
// The six face turns as cubie permutations and orientation changes (the standard
// cubejs model the kit's cube.mjs documents). Corners URF, UFL, ULB, UBR, DFR,
// DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB] = [0, 1, 2, 3, 4, 5, 6, 7];
const [UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const BASIC = Object.freeze([
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
]);

class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  cornerMultiply(m) {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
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

function fromFacelets(s) {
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
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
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

// ---------------------------------------------------------------- coordinates
const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotateLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotateRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

// Index of the permutation of cubies start..end among the corners or edges
// (Lehmer code over the combination + the permutation, cubejs's scheme).
function permutationIndex(corners, start, end, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[maxOur - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(maxAll - j, x + 1);
            our[maxOur - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495;
const N_SLICE2 = 24;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// The moves allowed after a move of face f (no face twice running, opposite faces
// only in the order U D, R L, F B, so UD and DU are never both generated).
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};

function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

// Pruning table by queue BFS (only frontier states are visited, not a full scan
// per depth level): table[i] = fewest moves to reach coordinate 0 from i.
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const q = new Int32Array(size);
  let qh = 0;
  let qt = 1;
  q[0] = 0;
  while (qh < qt) {
    const i = q[qh++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        q[qt++] = j;
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            v = -1;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  // Combined (twist, flip) pruning table: the exact distance to fix both
  // orientations at once. It tightens the phase-1 bound beyond the two
  // slice tables, which is what lets a deep search reach phase-1 depths
  // where short solutions live (measured: without it, the FB axis of one
  // practice cube stays at 20 moves even at 70M nodes; with it, 18).
  const N_TF = N_TWIST * N_FLIP;
  const tf = new Uint8Array(N_TF).fill(255);
  tf[0] = 0;
  const tfq = new Int32Array(N_TF);
  let tfqh = 0;
  let tfqt = 1;
  tfq[0] = 0;
  while (tfqh < tfqt) {
    const s = tfq[tfqh++];
    const tw = (s / N_FLIP) | 0;
    const fl = s % N_FLIP;
    const d = tf[s] + 1;
    for (let m = 0; m < 18; m++) {
      const ns = T.twist[tw * 18 + m] * N_FLIP + T.flip[fl * 18 + m];
      if (tf[ns] === 255) {
        tf[ns] = d;
        tfq[tfqt++] = ns;
      }
    }
  }
  T.twistFlip = tf;
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search
// Shortest solution of `cube` within `nodes` search nodes and `maxLength` moves:
// phase 1 by iterative deepening into the subgroup, then for each phase-1
// solution phase 2 inside it. Keeps searching after its first solution for
// shorter ones until the node budget is spent. {moves, nodes, lowProbes}
// (lowProbes counts phase-1 solutions whose phase-2 lower bound is at most 7:
// a rough signal for which axis is promising, used only to pick an axis).
function solve(cube, { maxLength = 22, nodes = Infinity } = {}) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const flipT = T.flip;
  const twistT = T.twist;
  const frtobrT = T.FRtoBR;
  const urftodlfT = T.URFtoDLF;
  const urtodfT = T.URtoDF;
  const urtoulT = T.URtoUL;
  const ubtodfT = T.UBtoDF;
  const mergeT = T.merge;
  const sliceFlip = T.sliceFlip;
  const sliceTwist = T.sliceTwist;
  const twistFlip = T.twistFlip;
  const pURF = T.sliceURFtoDLFParity;
  const pUR = T.sliceURtoDFParity;

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;
  let lowProbes = 0;

  // dist1 with an early exit: returns the max of the three phase-1 bounds,
  // but stops as soon as one exceeds `cap` (the caller only needs to know
  // whether the max is above the cap, or exactly 0). Identical decisions to
  // the plain max, fewer table lookups on pruned branches.
  const dist1capped = (flip, twist, slice, cap) => {
    const a = sliceFlip[N_SLICE1 * flip + slice];
    if (a > cap) return cap + 1;
    const b = sliceTwist[N_SLICE1 * twist + slice];
    if (b > cap) return cap + 1;
    const c = twistFlip[twist * N_FLIP + flip];
    if (c > cap) return cap + 1;
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  };
  const dist2 = (urtodf, urftodlf, frtobr, parity) => {
    const a = pUR[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    const b = pURF[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, urtodfT[urtodf * 18 + m], urftodlfT[urftodlf * 18 + m], frtobrT[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urftodlfT[urftodlf * 18 + m];
      frtobr = frtobrT[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = urtoulT[urtoul * 18 + m];
      ubtodf = ubtodfT[ubtodf * 18 + m];
    }
    const urtodf = mergeT[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    if (d2min <= 7) lowProbes++;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1capped(flip, twist, slice, 0) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1capped(flip, twist, slice, togo) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flipT[flip * 18 + m], twistT[twist * 18 + m], (frtobrT[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes), lowProbes };
}

// ---------------------------------------------------------------- axis trials
// The phase-1 subgroup is tied to the U/D axis. Relabelling the cube through a
// whole-cube rotation tries a different axis: the relabelled cube is the same
// cube seen from another side, so a solution of it maps back move for move.
// Rotations are built from the 3D geometry of the 54 facelets (position +
// outward normal, from the kit's net layout); the face map sigma says where
// each face's centre goes, and a move letter maps back through sigma's inverse.
function faceletCoords() {
  const pos = new Array(54);
  const set = (idx, x, y, z, nx, ny, nz) => { pos[idx] = [x, y, z, nx, ny, nz]; };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    set(0 + r * 3 + c, c - 1, 1, r - 1, 0, 1, 0); // U
    set(9 + r * 3 + c, 1, 1 - r, 1 - c, 1, 0, 0); // R
    set(18 + r * 3 + c, c - 1, 1 - r, 1, 0, 0, 1); // F
    set(27 + r * 3 + c, c - 1, -1, 1 - r, 0, -1, 0); // D
    set(36 + r * 3 + c, -1, 1 - r, c - 1, -1, 0, 0); // L
    set(45 + r * 3 + c, 1 - c, 1 - r, -1, 0, 0, -1); // B
  }
  return pos;
}
const FACELET_POS = faceletCoords();
const POSMAP = new Map(FACELET_POS.map((p, i) => [p.join(','), i]));
function rotPerm(f) {
  const p = new Array(54);
  for (let i = 0; i < 54; i++) p[i] = POSMAP.get(f(FACELET_POS[i]).join(','));
  return p;
}
function faceMap(perm) {
  const centers = { U: 4, R: 13, F: 22, D: 31, L: 40, B: 49 };
  const pos2face = {};
  for (const [f, idx] of Object.entries(centers)) pos2face[idx] = f;
  const sig = {};
  for (const [f, idx] of Object.entries(centers)) sig[f] = pos2face[perm[idx]];
  return sig;
}
// RX: quarter turn about the R-L axis (U->B, F->U): the FB axis becomes U/D.
// RZ: quarter turn about the F-B axis (U->L, R->U): the LR axis becomes U/D.
const AXES = [
  { name: 'UD', perm: null },
  { name: 'FB', perm: rotPerm(([x, y, z, nx, ny, nz]) => [x, z, -y, nx, nz, -ny]) },
  { name: 'LR', perm: rotPerm(([x, y, z, nx, ny, nz]) => [-y, x, z, -ny, nx, nz]) },
];
function relabel(s, perm) {
  const sig = faceMap(perm);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = sig[s[i]];
  return out.join('');
}
function unmapMoves(moves, perm) {
  const sig = faceMap(perm);
  const inv = {};
  for (const k in sig) inv[sig[k]] = k;
  return moves.map((m) => {
    const n = moveName(m);
    return inv[n[0]] + n.slice(1);
  });
}

// ---------------------------------------------------------------- driver
// Node budgets only (never the clock): the two graded executions must agree.
// Stage 1 probes every axis briefly (8M nodes: the good axis solutions only
// appear once an axis gets a few million nodes). Stages 2 and 3 spend a deep
// run on the FB and then the LR axis of the cubes still at 20 moves or more,
// where one move is worth the most points. The deep runs skip the UD axis:
// on this practice set the UD axis never shortened a 20-move cube even at
// 100M nodes, while FB or LR did for every such cube (measured: i002's FB
// axis finds 18 moves only past ~60M nodes, i004's LR and i007's FB likewise
// at deep budgets). Totals are tuned so the whole set runs in roughly 30 s
// on this machine, inside the 60 s wall with room for a slower server.
const STAGE1_NODES = 8000000;
const STAGE2_NODES = 70000000;
const STAGE3_NODES = 70000000;
// Global node cap for the whole set: the runtime is data-dependent (easy
// cubes stop early, hard ones take deep runs), and the scored set is drawn
// after the deadline, so without a cap a harder set could push the run past
// the 60 s wall. 500M nodes is about 30 s of search on this machine plus
// ~2 s of table building; stage 2/3 runs are shortened or skipped once the
// cap is nearly spent, so the worst case stays bounded.
const GLOBAL_NODES = 500000000;
let globalSpent = 0;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I).sort();

for (const id of ids) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const relabelled = (a) => {
    const ax = AXES[a];
    return ax.perm ? relabel(facelets, ax.perm) : facelets;
  };
  let best = null; // {moves, axis}
  const axisRuns = [];
  for (let a = 0; a < AXES.length; a++) {
    const c = fromFacelets(relabelled(a));
    if (c === null) throw new Error(`${id}: relabelled cube is no cube (${AXES[a].name})`);
    const r = solve(c, { maxLength: 22, nodes: STAGE1_NODES });
    globalSpent += r.nodes;
    axisRuns.push({ axis: a, len: r.moves ? r.moves.length : 99, low: r.lowProbes });
    if (r.moves && (!best || r.moves.length < best.moves.length)) best = { moves: r.moves, axis: a };
    if (best && best.moves.length <= 17) break; // near par already: keep the budget
  }
  if (!best) throw new Error(`${id}: no solution found in stage 1`);
  // Stage 2: one deep run on the FB axis, only for the long cubes, and only
  // while the global budget has room for a useful run.
  if (best.moves.length >= 20 && GLOBAL_NODES - globalSpent >= 20000000) {
    const c = fromFacelets(relabelled(1));
    const r = solve(c, { maxLength: 22, nodes: Math.min(STAGE2_NODES, GLOBAL_NODES - globalSpent) });
    globalSpent += r.nodes;
    if (r.moves && r.moves.length < best.moves.length) best = { moves: r.moves, axis: 1 };
  }
  // Stage 3: still long? One deep run on the LR axis, same global guard.
  if (best.moves.length >= 20 && GLOBAL_NODES - globalSpent >= 20000000) {
    const c = fromFacelets(relabelled(2));
    const r = solve(c, { maxLength: 22, nodes: Math.min(STAGE3_NODES, GLOBAL_NODES - globalSpent) });
    globalSpent += r.nodes;
    if (r.moves && r.moves.length < best.moves.length) best = { moves: r.moves, axis: 2 };
  }
  // Map the winning moves back to the original frame and verify before writing.
  const ax = AXES[best.axis];
  const outMoves = ax.perm ? unmapMoves(best.moves, ax.perm) : best.moves.map(moveName);
  const check = fromFacelets(facelets);
  check.apply(parseMoves(outMoves.join(' ')));
  if (!check.isSolved()) throw new Error(`${id}: mapped solution does not solve the cube`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), outMoves.join(' ') + '\n');
}
