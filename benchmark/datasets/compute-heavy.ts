/**
 * Compute-heavy slice: problems that are short to state, easy for a CAS, and
 * long and error-prone by hand — the work Axiom exists to take off a model.
 *
 * Why generated: the fixed slices (GSM8K, MATH, CAS, multivar) are textbook
 * questions a current model answers without tools (glm-5.4: GSM8K 98%, CAS
 * and multivar 100%), so they cannot show what a tool adds. These problems
 * are drawn from a seeded PRNG: the same seed gives the same problems, a model
 * cannot have memorised them, and difficulty is a parameter.
 *
 * Every expected answer is computed in `compute-heavy-math.ts` without Giac;
 * `test/compute-heavy-dataset.test.ts` checks each one against Giac through
 * the problem's own `compute_hint`.
 *
 * Problems are interleaved by family, so any prefix (`--quick`) is balanced.
 */

import {
  Frac,
  type Poly,
  type Series,
  detInt,
  digitSum,
  integrate,
  isPrime,
  makeRng,
  matMul,
  matrixText,
  modPow,
  pick,
  polyMul,
  polyText,
  randInt,
  seriesAdd,
  seriesConst,
  seriesExp,
  seriesInv,
  seriesLog1p,
  seriesMul,
  seriesSinCos,
  seriesX,
  solveIvp2,
  solveRational,
} from './compute-heavy-math.js';

export type AnswerShape = 'exact' | 'set' | 'tuple' | 'decimal';

export interface ComputeHeavyProblem {
  problem: string;
  /** Grader-ready: an exact value, `{a,b}` for a set, `[a,b,c]` for a tuple, or a decimal. */
  answer: string;
  category: string;
  /** Giac input whose value is the answer (what a tool-using model should send). */
  compute_hint: string;
  /** How the dataset test compares the hint's value with the answer. */
  shape: AnswerShape;
}

/** The seed every published run uses. Changing it changes every problem. */
export const COMPUTE_HEAVY_SEED = 20261130;
export const PER_FAMILY = 10;

/** Decimal answers are asked to 6 places; the grader accepts any value within 1e-6
 *  (a last digit off by one passes; five correct decimals is still out of reach by hand). */
const DECIMAL_PLACES = 10;

type Rng = () => number;
type Family = { category: string; make: (rng: Rng, i: number) => ComputeHeavyProblem };

// ─── Determinants ────────────────────────────────────────────────────────

function determinant(rng: Rng, i: number): ComputeHeavyProblem {
  const n = i % 2 === 0 ? 4 : 5;
  const r = n === 4 ? 9 : 6;
  for (;;) {
    const m = Array.from({ length: n }, () => Array.from({ length: n }, () => randInt(rng, -r, r)));
    const d = detInt(m);
    if (d === 0n) continue;
    return {
      problem: `Compute the determinant of the ${n}x${n} matrix ${matrixText(m)}.`,
      answer: d.toString(),
      category: 'determinant',
      compute_hint: `det(${matrixText(m)})`,
      shape: 'exact',
    };
  }
}

// ─── Eigenvalues ─────────────────────────────────────────────────────────

/** A unimodular 3x3 integer matrix and its inverse, from integer row operations. */
function unimodular(rng: Rng): [number[][], number[][]] {
  let p = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  let inv = p.map((row) => [...row]);
  for (let k = 0; k < 4; k++) {
    const a = randInt(rng, 0, 2);
    const b = (a + randInt(rng, 1, 2)) % 3;
    const c = pick(rng, [-2, -1, 1, 2]);
    // E adds c·row b to row a; E⁻¹ subtracts it.
    const e = [0, 1, 2].map((r) => [0, 1, 2].map((s) => (r === s ? 1 : r === a && s === b ? c : 0)));
    const ei = [0, 1, 2].map((r) => [0, 1, 2].map((s) => (r === s ? 1 : r === a && s === b ? -c : 0)));
    p = matMul(e, p);
    inv = matMul(inv, ei);
  }
  return [p, inv];
}

function eigenvalues(rng: Rng): ComputeHeavyProblem {
  for (;;) {
    const d = new Set<number>();
    while (d.size < 3) d.add(randInt(rng, -6, 6));
    const vals = [...d];
    const [p, pinv] = unimodular(rng);
    const diag = vals.map((v, r) => vals.map((_, s) => (r === s ? v : 0)));
    const m = matMul(matMul(p, diag), pinv);
    const flat = m.flat();
    const offDiagZeros = m.flatMap((row, r) => row.filter((v, s) => r !== s && v === 0)).length;
    if (Math.max(...flat.map(Math.abs)) > 30 || offDiagZeros > 1) continue;
    const sorted = vals.sort((x, y) => x - y);
    return {
      problem: `Find all eigenvalues of the matrix ${matrixText(m)}.`,
      answer: `{${sorted.join(',')}}`,
      category: 'eigenvalues',
      compute_hint: `eigenvals(${matrixText(m)})`,
      shape: 'set',
    };
  }
}

// ─── Rational roots ──────────────────────────────────────────────────────

function rationalRoots(rng: Rng): ComputeHeavyProblem {
  const roots = new Map<string, Frac>();
  let poly: Poly = [1n];
  while (roots.size < 4) {
    const a = randInt(rng, 1, 3);
    const b = randInt(rng, -5, 5);
    const root = new Frac(b, a);
    if (roots.has(root.toString())) continue;
    roots.set(root.toString(), root);
    poly = polyMul(poly, [-root.n, root.d]); // root.d·x − root.n
  }
  let p = 0;
  let q = 0;
  do {
    p = randInt(rng, -3, 3);
    q = randInt(rng, 1, 6);
  } while (p * p - 4 * q >= 0);
  poly = polyMul(poly, [BigInt(q), BigInt(p), 1n]);
  const sorted = [...roots.values()].sort((x, y) => Number(x.n * y.d - y.n * x.d));
  return {
    problem: `Find all rational roots of the polynomial p(x) = ${polyText(poly)}.`,
    answer: `{${sorted.map(String).join(',')}}`,
    category: 'rational_roots',
    compute_hint: `solve(${polyText(poly, true)}=0,x)`,
    shape: 'set',
  };
}

// ─── Taylor coefficients ─────────────────────────────────────────────────

const N_MAX = 10;
const X = (scale = 1): Series => seriesX(N_MAX, scale);
const sinOf = (s: Series): Series => seriesSinCos(s)[0];
const cosOf = (s: Series): Series => seriesSinCos(s)[1];
const one = (): Series => seriesConst(N_MAX, Frac.ONE);
const scaled = (s: Series, c: number): Series => s.map((v) => v.mul(new Frac(c)));

const TAYLOR_TEMPLATES: Array<{ giac: (a: number) => string; build: (a: number) => Series }> = [
  { giac: (a) => `exp(${a}*sin(x))`, build: (a) => seriesExp(scaled(sinOf(X()), a)) },
  { giac: (a) => `tan(${a}*x)`, build: (a) => seriesMul(sinOf(X(a)), seriesInv(cosOf(X(a)))) },
  { giac: (a) => `1/cos(${a}*x)`, build: (a) => seriesInv(cosOf(X(a))) },
  { giac: (a) => `exp(x)*cos(${a}*x)`, build: (a) => seriesMul(seriesExp(X()), cosOf(X(a))) },
  {
    giac: (a) => `ln(1+${a}*x)/(1-x)`,
    build: (a) => seriesMul(seriesLog1p(X(a)), seriesInv(seriesAdd(one(), X(-1)))),
  },
  { giac: (a) => `sin(${a}*x)*exp(-x)`, build: (a) => seriesMul(sinOf(X(a)), seriesExp(X(-1))) },
  { giac: (a) => `cos(sin(${a}*x))`, build: (a) => cosOf(sinOf(X(a))) },
  {
    giac: (a) => `exp(x)/(1+${a}*x^2)`,
    build: (a) => {
      const x2 = seriesMul(X(), X());
      return seriesMul(seriesExp(X()), seriesInv(seriesAdd(one(), scaled(x2, a))));
    },
  },
];

function taylorCoefficient(rng: Rng, i: number): ComputeHeavyProblem {
  const t = TAYLOR_TEMPLATES[i % TAYLOR_TEMPLATES.length];
  for (;;) {
    const a = randInt(rng, 1, 3);
    const n = randInt(rng, 6, N_MAX);
    const c = t.build(a)[n];
    if (c.isZero()) continue;
    const f = t.giac(a);
    return {
      problem: `What is the coefficient of x^${n} in the Maclaurin series of f(x) = ${f}? Give it as an exact fraction.`,
      answer: c.toString(),
      category: 'taylor_coefficient',
      compute_hint: `subst(diff(${f},x,${n}),x=0)/${n}!`,
      shape: 'exact',
    };
  }
}

// ─── Definite integrals (decimal) ────────────────────────────────────────

const INTEGRAL_TEMPLATES: Array<(rng: Rng) => { giac: string; f: (x: number) => number }> = [
  (rng) => {
    const k = randInt(rng, 1, 3);
    const a = randInt(rng, 1, 2);
    const b = randInt(rng, 2, 4);
    return {
      giac: `x^${k}*exp(-${a}*x)*cos(${b}*x)`,
      f: (x) => x ** k * Math.exp(-a * x) * Math.cos(b * x),
    };
  },
  (rng) => {
    const a = randInt(rng, 1, 4);
    const b = randInt(rng, 1, 3);
    const c = randInt(rng, 1, 4);
    return {
      giac: `(x^2+${a})/((x+${b})*(x^2+${c}))`,
      f: (x) => (x * x + a) / ((x + b) * (x * x + c)),
    };
  },
  (rng) => {
    const a = randInt(rng, 2, 5);
    const k = randInt(rng, 1, 2);
    return { giac: `x^${k}*sqrt(1+${a}*x^2)`, f: (x) => x ** k * Math.sqrt(1 + a * x * x) };
  },
  (rng) => {
    const a = randInt(rng, 1, 3);
    return { giac: `ln(1+${a}*x)/(1+x^2)`, f: (x) => Math.log(1 + a * x) / (1 + x * x) };
  },
  (rng) => {
    const k = pick(rng, [1, 4]);
    const a = randInt(rng, 1, 3);
    return { giac: `x^${k}/(1+${a}*x^3)`, f: (x) => x ** k / (1 + a * x ** 3) };
  },
  (rng) => {
    const a = randInt(rng, 1, 2);
    const b = randInt(rng, 2, 3);
    return {
      giac: `exp(${a}*x)*sin(${b}*x)^2`,
      f: (x) => Math.exp(a * x) * Math.sin(b * x) ** 2,
    };
  },
];

function definiteIntegral(rng: Rng, i: number): ComputeHeavyProblem {
  const { giac, f } = INTEGRAL_TEMPLATES[i % INTEGRAL_TEMPLATES.length](rng);
  return {
    problem: `Evaluate the definite integral of f(x) = ${giac} from x = 0 to x = 1. Give the value rounded to 6 decimal places.`,
    answer: integrate(f, 0, 1).toFixed(DECIMAL_PLACES),
    category: 'definite_integral',
    compute_hint: `evalf(int(${giac},x,0,1))`,
    shape: 'decimal',
  };
}

// ─── Second-order initial-value problems (decimal) ───────────────────────

const FORCINGS: Array<{ giac: string; g: (x: number) => number }> = [
  { giac: 'x^2', g: (x) => x * x },
  { giac: 'exp(x)', g: (x) => Math.exp(x) },
  { giac: 'sin(2*x)', g: (x) => Math.sin(2 * x) },
  { giac: 'x*exp(-x)', g: (x) => x * Math.exp(-x) },
  { giac: 'cos(x)', g: (x) => Math.cos(x) },
];

function signed(c: number, term: string): string {
  if (c === 0) return '';
  const abs = Math.abs(c);
  return `${c < 0 ? ' - ' : ' + '}${abs === 1 ? '' : abs}${term}`;
}

function initialValueProblem(rng: Rng, i: number): ComputeHeavyProblem {
  const forcing = FORCINGS[i % FORCINGS.length];
  for (;;) {
    const p = randInt(rng, -3, 3);
    const q = randInt(rng, 1, 6);
    const y0 = randInt(rng, -3, 3);
    const v0 = randInt(rng, -3, 3);
    const value = solveIvp2((x, y, v) => forcing.g(x) - p * v - q * y, y0, v0);
    if (!Number.isFinite(value) || Math.abs(value) > 1000) continue;
    const lhs = `y''${signed(p, "y'")}${signed(q, 'y')}`;
    const giacLhs = `y''+(${p})*y'+(${q})*y`;
    return {
      problem: `Let y(x) satisfy ${lhs} = ${forcing.giac} with y(0) = ${y0} and y'(0) = ${v0}. Find y(1), rounded to 6 decimal places.`,
      answer: value.toFixed(DECIMAL_PLACES),
      category: 'initial_value_problem',
      compute_hint: `evalf(subst(desolve([${giacLhs}=${forcing.giac},y(0)=${y0},y'(0)=${v0}],x,y),x=1))`,
      shape: 'decimal',
    };
  }
}

// ─── 4x4 linear systems ──────────────────────────────────────────────────

const VARS = ['x', 'y', 'z', 'w'];

function linearSystem(rng: Rng): ComputeHeavyProblem {
  for (;;) {
    const a = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => randInt(rng, -5, 5)));
    const b = Array.from({ length: 4 }, () => randInt(rng, -9, 9));
    // At most one zero per equation: `4z = -8` would hand the model a free variable.
    if (a.some((row) => row.filter((c) => c === 0).length > 1)) continue;
    const det = detInt(a);
    if (det === 0n || det > 300n || det < -300n) continue;
    const sol = solveRational(a, b);
    if (!sol || sol.filter((v) => v.d !== 1n).length < 2) continue;
    const eqs = a.map((row, r) => {
      const lhs = row
        .map((c, k) => signed(c, VARS[k]))
        .join('')
        .replace(/^ \+ /, '')
        .replace(/^ - /, '-');
      return `${lhs} = ${b[r]}`;
    });
    const giacEqs = a.map((row, r) => `${row.map((c, k) => `(${c})*${VARS[k]}`).join('+')}=${b[r]}`);
    return {
      problem: `Solve the linear system: ${eqs.join('; ')}. Give the solution as the ordered tuple (x, y, z, w) of exact fractions.`,
      answer: `[${sol.map(String).join(', ')}]`,
      category: 'linear_system',
      compute_hint: `linsolve([${giacEqs.join(',')}],[${VARS.join(',')}])`,
      shape: 'tuple',
    };
  }
}

// ─── Number theory ───────────────────────────────────────────────────────

function numberTheory(rng: Rng, i: number): ComputeHeavyProblem {
  if (i % 2 === 0) {
    const a = randInt(rng, 2, 60);
    const e = randInt(rng, 1000, 99999);
    let m = randInt(rng, 1000, 20000);
    while (!isPrime(m)) m++;
    return {
      problem: `What is the remainder when ${a}^${e} is divided by ${m}?`,
      answer: modPow(BigInt(a), BigInt(e), BigInt(m)).toString(),
      category: 'number_theory',
      compute_hint: `powmod(${a},${e},${m})`,
      shape: 'exact',
    };
  }
  const kind = pick(rng, ['2^', '3^', 'factorial'] as const);
  let n: bigint;
  let text: string;
  let giac: string;
  if (kind === 'factorial') {
    const k = randInt(rng, 30, 70);
    n = 1n;
    for (let j = 2n; j <= BigInt(k); j++) n *= j;
    text = `${k}!`;
    giac = `${k}!`;
  } else {
    const base = kind === '2^' ? 2 : 3;
    const k = base === 2 ? randInt(rng, 150, 400) : randInt(rng, 100, 250);
    n = BigInt(base) ** BigInt(k);
    text = `${base}^${k}`;
    giac = text;
  }
  return {
    problem: `What is the sum of the decimal digits of ${text}?`,
    answer: String(digitSum(n)),
    category: 'number_theory',
    compute_hint: `sum(convert(${giac},base,10))`,
    shape: 'exact',
  };
}

// ─── Assembly ────────────────────────────────────────────────────────────

const FAMILIES: Family[] = [
  { category: 'determinant', make: determinant },
  { category: 'eigenvalues', make: (rng) => eigenvalues(rng) },
  { category: 'rational_roots', make: (rng) => rationalRoots(rng) },
  { category: 'taylor_coefficient', make: taylorCoefficient },
  { category: 'definite_integral', make: definiteIntegral },
  { category: 'initial_value_problem', make: initialValueProblem },
  { category: 'linear_system', make: (rng) => linearSystem(rng) },
  { category: 'number_theory', make: numberTheory },
];

/** Every problem for `seed`, interleaved by family (one of each, then the next round). */
export function generateComputeHeavy(seed = COMPUTE_HEAVY_SEED, perFamily = PER_FAMILY): ComputeHeavyProblem[] {
  // One stream per family, so adding a family leaves the others' problems unchanged.
  const streams = FAMILIES.map((_, k) => makeRng(seed + 7919 * (k + 1)));
  const out: ComputeHeavyProblem[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < perFamily; i++) {
    FAMILIES.forEach((fam, k) => {
      // A repeat (same template and parameters) draws again from the same stream.
      let p = fam.make(streams[k], i);
      while (seen.has(p.problem)) p = fam.make(streams[k], i);
      seen.add(p.problem);
      out.push(p);
    });
  }
  return out;
}

export function loadComputeHeavy(limit: number): ComputeHeavyProblem[] {
  return limit > 0 ? generateComputeHeavy().slice(0, limit) : [];
}
