import { describe, it, expect, beforeAll } from 'vitest';
import { loadCAS } from '../benchmark/datasets/cas-problems.js';
import { getDefaultGiacBridge } from '../benchmark/graders/giac-bridge.js';

// Every expected answer in the CAS slice must agree with what Giac computes
// for the problem's own compute_hint. A wrong expected answer grades a correct
// model wrong in both conditions and hides itself as "the model missed it":
// the determinant of [[1,0,2],[3,1,0],[0,2,1]] was recorded as -5 (it is 13).
let giacEval: (expr: string) => Promise<string | null>;
beforeAll(async () => {
  const bridge = await getDefaultGiacBridge();
  giacEval = (expr) => bridge.evaluate(expr);
}, 60000);

const problems = loadCAS(1000);

/** The Giac expression that is 0 exactly when the hint and the answer agree. */
function agreement(hint: string, answer: string, category: string): string {
  const set = answer.match(/^\{(.*)\}$/);
  // A set answer: the polynomial with those roots, so order does not matter.
  if (set) return `pcoeff([${hint}])-pcoeff([${set[1]}])`;
  // An antiderivative: compare derivatives, so ln|x| and ln(x) agree.
  if (category === 'integrals') return `simplify(diff(${hint},x)-diff(${answer},x))`;
  // A truncated series: drop Giac's order term.
  if (category === 'series') return `simplify(convert(${hint},polynom)-(${answer}))`;
  return `simplify((${hint})-(${answer}))`;
}

describe('CAS dataset expected answers', () => {
  it('has a compute_hint for every problem', () => {
    expect(problems.length).toBeGreaterThanOrEqual(60);
    for (const p of problems) expect(p.compute_hint, p.problem).toBeTruthy();
  });

  it.each(problems.map((p) => [p.problem, p] as const))('%s', async (_name, p) => {
    const out = await giacEval(agreement(p.compute_hint, p.answer, p.category));
    expect(out?.replace(/\s+/g, ''), `${p.compute_hint} vs ${p.answer}`).toBe('0');
  });
});
