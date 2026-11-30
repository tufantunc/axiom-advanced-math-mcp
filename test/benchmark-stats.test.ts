import { describe, it, expect } from 'vitest';
import { formatP, mcnemarExact, wilsonInterval } from '../benchmark/report/stats.js';

describe('wilsonInterval', () => {
  it('matches published values', () => {
    // 43/50: Wilson 95% interval [0.738, 0.930] (e.g. Newcombe 1998 method 3).
    const [lo, hi] = wilsonInterval(43, 50);
    expect(lo).toBeCloseTo(0.7381, 3);
    expect(hi).toBeCloseTo(0.9305, 3);
  });

  it('stays inside [0, 1] at the edges', () => {
    const [lo0, hi0] = wilsonInterval(0, 40);
    expect(lo0).toBe(0);
    expect(hi0).toBeCloseTo(0.0876, 3);
    const [lo1, hi1] = wilsonInterval(40, 40);
    expect(hi1).toBe(1);
    expect(lo1).toBeCloseTo(0.9124, 3);
  });
});

describe('mcnemarExact', () => {
  it('is 1 when nothing is discordant or the split is even', () => {
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(3, 3)).toBe(1);
  });

  it('gives the exact binomial two-sided p', () => {
    // 1 vs 9 of 10: 2 * (1 + 10) / 1024 = 0.021484375
    expect(mcnemarExact(1, 9)).toBeCloseTo(0.021484375, 9);
    // 0 vs 6: 2 / 64
    expect(mcnemarExact(6, 0)).toBeCloseTo(0.03125, 9);
    // 2 vs 5 of 7: 2 * (1 + 7 + 21) / 128
    expect(mcnemarExact(2, 5)).toBeCloseTo(0.453125, 9);
  });

  it('is symmetric and stays finite for large counts', () => {
    expect(mcnemarExact(10, 30)).toBeCloseTo(mcnemarExact(30, 10), 12);
    const p = mcnemarExact(100, 200);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(1e-6);
  });

  it('formats small p values', () => {
    expect(formatP(0.0004)).toBe('<0.001');
    expect(formatP(0.021484375)).toBe('0.021');
  });
});
