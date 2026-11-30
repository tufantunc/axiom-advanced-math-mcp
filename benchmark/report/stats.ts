/**
 * The two numbers a paired baseline-vs-tool run needs before a delta means
 * anything: how wide each accuracy really is, and whether the problems one
 * condition got and the other missed lean one way by more than chance.
 */

/** 95% Wilson score interval for k successes in n trials, as fractions. */
export function wilsonInterval(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/**
 * Exact two-sided McNemar test on the discordant pairs: `regressions`
 * (baseline right, tool wrong) and `improvements` (baseline wrong, tool right).
 * Under "the tool changes nothing" each discordant problem is a fair coin, so
 * p = P(a split at least this lopsided) under Binomial(b + c, 1/2).
 */
export function mcnemarExact(regressions: number, improvements: number): number {
  const n = regressions + improvements;
  if (n === 0) return 1;
  const k = Math.min(regressions, improvements);
  // Sum C(n, i) / 2^n for i ≤ k in log space, so n in the hundreds stays exact enough.
  let logC = 0; // log C(n, 0)
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    tail += Math.exp(logC - n * Math.LN2);
  }
  return Math.min(1, 2 * tail);
}

/** `[52.1%, 74.3%]` */
export function formatInterval([lo, hi]: [number, number]): string {
  return `[${(lo * 100).toFixed(1)}%, ${(hi * 100).toFixed(1)}%]`;
}

/** `0.031`, or `<0.001`. */
export function formatP(p: number): string {
  return p < 0.001 ? '<0.001' : p.toFixed(3);
}
