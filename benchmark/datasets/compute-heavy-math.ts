/**
 * Exact and numeric helpers for the compute-heavy slice generator.
 *
 * Every expected answer in that slice is computed here, in plain TypeScript,
 * independently of Giac: integers and rationals with BigInt, Taylor
 * coefficients by power-series arithmetic, integrals by Gauss–Legendre
 * quadrature, initial-value problems by RK4. `test/compute-heavy-dataset.test.ts`
 * then checks each answer against Giac, so a bug on either side shows up as a
 * disagreement rather than as a model "missing" a problem.
 */

// ─── Seeded randomness ───────────────────────────────────────────────────

/** mulberry32: a small, fast, deterministic PRNG. Same seed, same problems. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform integer in [lo, hi]. */
export function randInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

export function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)];
}

// ─── Exact rationals ─────────────────────────────────────────────────────

function bigAbs(a: bigint): bigint {
  return a < 0n ? -a : a;
}

function gcd(a: bigint, b: bigint): bigint {
  a = bigAbs(a);
  b = bigAbs(b);
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/** A reduced fraction n/d with d > 0. */
export class Frac {
  readonly n: bigint;
  readonly d: bigint;

  constructor(n: bigint | number, d: bigint | number = 1n) {
    let nn = BigInt(n);
    let dd = BigInt(d);
    if (dd === 0n) throw new Error('Frac: zero denominator');
    if (dd < 0n) {
      nn = -nn;
      dd = -dd;
    }
    const g = gcd(nn, dd) || 1n;
    this.n = nn / g;
    this.d = dd / g;
  }

  static readonly ZERO = new Frac(0n);
  static readonly ONE = new Frac(1n);

  add(o: Frac): Frac {
    return new Frac(this.n * o.d + o.n * this.d, this.d * o.d);
  }
  sub(o: Frac): Frac {
    return new Frac(this.n * o.d - o.n * this.d, this.d * o.d);
  }
  mul(o: Frac): Frac {
    return new Frac(this.n * o.n, this.d * o.d);
  }
  div(o: Frac): Frac {
    return new Frac(this.n * o.d, this.d * o.n);
  }
  neg(): Frac {
    return new Frac(-this.n, this.d);
  }
  isZero(): boolean {
    return this.n === 0n;
  }
  /** `3`, `-2/7`: the form Giac and the grader both read. */
  toString(): string {
    return this.d === 1n ? this.n.toString() : `${this.n}/${this.d}`;
  }
}

// ─── Integer linear algebra ──────────────────────────────────────────────

/** Exact determinant of an integer matrix (fraction-free Bareiss). */
export function detInt(m: number[][]): bigint {
  const n = m.length;
  const a = m.map((row) => row.map((v) => BigInt(v)));
  let sign = 1n;
  let prev = 1n;
  for (let k = 0; k < n - 1; k++) {
    if (a[k][k] === 0n) {
      const swap = a.findIndex((row, i) => i > k && row[k] !== 0n);
      if (swap < 0) return 0n;
      [a[k], a[swap]] = [a[swap], a[k]];
      sign = -sign;
    }
    for (let i = k + 1; i < n; i++) {
      for (let j = k + 1; j < n; j++) {
        a[i][j] = (a[i][j] * a[k][k] - a[i][k] * a[k][j]) / prev;
      }
    }
    prev = a[k][k];
  }
  return sign * a[n - 1][n - 1];
}

/** Exact solution of A x = b over the rationals (Gauss–Jordan), or null if singular. */
export function solveRational(a: number[][], b: number[]): Frac[] | null {
  const n = a.length;
  const m = a.map((row, i) => [...row.map((v) => new Frac(v)), new Frac(b[i])]);
  for (let c = 0; c < n; c++) {
    const p = m.findIndex((row, i) => i >= c && !row[c].isZero());
    if (p < 0) return null;
    [m[c], m[p]] = [m[p], m[c]];
    const piv = m[c][c];
    m[c] = m[c].map((v) => v.div(piv));
    for (let i = 0; i < n; i++) {
      if (i === c || m[i][c].isZero()) continue;
      const f = m[i][c];
      m[i] = m[i].map((v, j) => v.sub(f.mul(m[c][j])));
    }
  }
  return m.map((row) => row[n]);
}

export function matMul(a: number[][], b: number[][]): number[][] {
  return a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));
}

/** `[[1,2],[3,4]]` — the spelling both the problem text and Giac use. */
export function matrixText(m: number[][]): string {
  return `[${m.map((row) => `[${row.join(',')}]`).join(',')}]`;
}

// ─── Integer polynomials ─────────────────────────────────────────────────

/** Coefficients, constant term first. */
export type Poly = bigint[];

export function polyMul(p: Poly, q: Poly): Poly {
  const r: Poly = new Array(p.length + q.length - 1).fill(0n);
  p.forEach((a, i) => q.forEach((b, j) => (r[i + j] += a * b)));
  return r;
}

/**
 * `3x^6 - 2x^5 + x - 7` for the problem text, or `3*x^6-2*x^5+x-7` for Giac.
 */
export function polyText(p: Poly, giac = false): string {
  const terms: string[] = [];
  for (let k = p.length - 1; k >= 0; k--) {
    const c = p[k];
    if (c === 0n) continue;
    const abs = bigAbs(c);
    const mono = k === 0 ? '' : k === 1 ? 'x' : `x^${k}`;
    const coef = k > 0 && abs === 1n ? '' : abs.toString();
    const body = coef && mono ? (giac ? `${coef}*${mono}` : `${coef}${mono}`) : coef + mono;
    const sign = c < 0n ? '-' : '+';
    terms.push(terms.length === 0 ? (c < 0n ? `-${body}` : body) : ` ${sign} ${body}`);
  }
  const s = terms.join('') || '0';
  return giac ? s.replace(/\s+/g, '') : s;
}

// ─── Power series over the rationals ─────────────────────────────────────

/** Truncated power series: s[k] is the coefficient of x^k. */
export type Series = Frac[];

export function seriesX(order: number, scale = 1): Series {
  const s: Series = new Array(order + 1).fill(Frac.ZERO);
  if (order >= 1) s[1] = new Frac(scale);
  return s;
}

export function seriesConst(order: number, c: Frac): Series {
  const s: Series = new Array(order + 1).fill(Frac.ZERO);
  s[0] = c;
  return s;
}

export function seriesAdd(a: Series, b: Series): Series {
  return a.map((v, i) => v.add(b[i]));
}

export function seriesMul(a: Series, b: Series): Series {
  return a.map((_, n) => {
    let s = Frac.ZERO;
    for (let k = 0; k <= n; k++) s = s.add(a[k].mul(b[n - k]));
    return s;
  });
}

export function seriesInv(a: Series): Series {
  if (a[0].isZero()) throw new Error('seriesInv: zero constant term');
  const r: Series = new Array(a.length).fill(Frac.ZERO);
  r[0] = Frac.ONE.div(a[0]);
  for (let n = 1; n < a.length; n++) {
    let s = Frac.ZERO;
    for (let k = 1; k <= n; k++) s = s.add(a[k].mul(r[n - k]));
    r[n] = s.neg().div(a[0]);
  }
  return r;
}

function requireNoConstant(s: Series, what: string): void {
  if (!s[0].isZero()) throw new Error(`${what}: series must have no constant term`);
}

/** exp(s) for s(0) = 0: r' = s' r. */
export function seriesExp(s: Series): Series {
  requireNoConstant(s, 'seriesExp');
  const r: Series = new Array(s.length).fill(Frac.ZERO);
  r[0] = Frac.ONE;
  for (let n = 1; n < s.length; n++) {
    let acc = Frac.ZERO;
    for (let k = 1; k <= n; k++) acc = acc.add(new Frac(k).mul(s[k]).mul(r[n - k]));
    r[n] = acc.div(new Frac(n));
  }
  return r;
}

/** [sin(s), cos(s)] for s(0) = 0: sin' = s' cos, cos' = -s' sin. */
export function seriesSinCos(s: Series): [Series, Series] {
  requireNoConstant(s, 'seriesSinCos');
  const sn: Series = new Array(s.length).fill(Frac.ZERO);
  const cs: Series = new Array(s.length).fill(Frac.ZERO);
  cs[0] = Frac.ONE;
  for (let n = 1; n < s.length; n++) {
    let a = Frac.ZERO;
    let b = Frac.ZERO;
    for (let k = 1; k <= n; k++) {
      const ks = new Frac(k).mul(s[k]);
      a = a.add(ks.mul(cs[n - k]));
      b = b.add(ks.mul(sn[n - k]));
    }
    sn[n] = a.div(new Frac(n));
    cs[n] = b.neg().div(new Frac(n));
  }
  return [sn, cs];
}

/** log(1 + s) for s(0) = 0: l' = s' / (1 + s). */
export function seriesLog1p(s: Series): Series {
  requireNoConstant(s, 'seriesLog1p');
  const one = seriesConst(s.length - 1, Frac.ONE);
  const inv = seriesInv(seriesAdd(one, s));
  const ds: Series = s.map((_, k) => (k + 1 < s.length ? new Frac(k + 1).mul(s[k + 1]) : Frac.ZERO));
  const q = seriesMul(ds, inv);
  return s.map((_, n) => (n === 0 ? Frac.ZERO : q[n - 1].div(new Frac(n))));
}

// ─── Numeric quadrature and ODEs ─────────────────────────────────────────

const GL8_NODES = [
  -0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
  0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363,
];
const GL8_WEIGHTS = [
  0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
  0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
];

/** ∫_a^b f by composite 8-point Gauss–Legendre: ~1e-14 for the smooth integrands used. */
export function integrate(f: (x: number) => number, a: number, b: number, panels = 64): number {
  const h = (b - a) / panels;
  let total = 0;
  for (let p = 0; p < panels; p++) {
    const mid = a + (p + 0.5) * h;
    for (let i = 0; i < 8; i++) total += GL8_WEIGHTS[i] * f(mid + (GL8_NODES[i] * h) / 2);
  }
  return (total * h) / 2;
}

/**
 * y(xEnd) for y'' = F(x, y, y'), y(0) = y0, y'(0) = v0, by classical RK4 with
 * `steps` steps (global error ~h^4: 1e-16 at the default).
 */
export function solveIvp2(
  F: (x: number, y: number, v: number) => number,
  y0: number,
  v0: number,
  xEnd = 1,
  steps = 20000
): number {
  const h = xEnd / steps;
  let x = 0;
  let y = y0;
  let v = v0;
  for (let i = 0; i < steps; i++) {
    const k1y = v;
    const k1v = F(x, y, v);
    const k2y = v + (h / 2) * k1v;
    const k2v = F(x + h / 2, y + (h / 2) * k1y, v + (h / 2) * k1v);
    const k3y = v + (h / 2) * k2v;
    const k3v = F(x + h / 2, y + (h / 2) * k2y, v + (h / 2) * k2v);
    const k4y = v + h * k3v;
    const k4v = F(x + h, y + h * k3y, v + h * k3v);
    y += (h / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);
    v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
    x += h;
  }
  return y;
}

// ─── Integers ────────────────────────────────────────────────────────────

export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return r;
}

export function digitSum(n: bigint): number {
  return [...bigAbs(n).toString()].reduce((s, c) => s + Number(c), 0);
}

export function isPrime(n: number): boolean {
  if (n < 2) return false;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) return false;
  return true;
}
