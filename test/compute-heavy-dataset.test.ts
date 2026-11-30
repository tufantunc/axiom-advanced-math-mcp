import { describe, it, expect, beforeAll } from 'vitest';
import {
  COMPUTE_HEAVY_SEED,
  PER_FAMILY,
  generateComputeHeavy,
  loadComputeHeavy,
  type ComputeHeavyProblem,
} from '../benchmark/datasets/compute-heavy.js';
import { getDefaultGiacBridge } from '../benchmark/graders/giac-bridge.js';
import { grade } from '../benchmark/graders/grader.js';

// The generator computes every answer without Giac (BigInt, power series,
// quadrature, RK4). Here Giac evaluates each problem's own compute_hint and
// must agree: a bug on either side shows up as a disagreement instead of as a
// model "missing" the problem in both conditions.
let giacEval: (expr: string) => Promise<string | null>;
beforeAll(async () => {
  const bridge = await getDefaultGiacBridge();
  giacEval = (expr) => bridge.evaluate(expr);
}, 60000);

const problems = generateComputeHeavy();
const FAMILIES = 8;

/** `list[1,2]`, `[1,2]` or `1,2` → `[1,2]`. */
function asList(giacOut: string): string {
  const body = giacOut.trim().replace(/^list/, '');
  return body.startsWith('[') ? body : `[${body}]`;
}

async function agrees(p: ComputeHeavyProblem): Promise<string | null> {
  switch (p.shape) {
    case 'exact':
      return giacEval(`simplify((${p.compute_hint})-(${p.answer}))`);
    case 'tuple':
      return giacEval(`simplify((${p.compute_hint})-(${p.answer}))`);
    case 'set': {
      const value = await giacEval(p.compute_hint);
      if (value === null) return null;
      const members = p.answer.slice(1, -1);
      return giacEval(`simplify(sort(${asList(value)})-sort([${members}]))`);
    }
    case 'decimal':
      return giacEval(`evalf(abs((${p.compute_hint})-(${p.answer}))) < 1e-8`);
  }
}

describe('compute-heavy dataset generation', () => {
  it('is deterministic for a seed and changes with it', () => {
    expect(generateComputeHeavy()).toEqual(generateComputeHeavy());
    expect(generateComputeHeavy(COMPUTE_HEAVY_SEED + 1)).not.toEqual(generateComputeHeavy());
  });

  it(`has ${PER_FAMILY} problems in each of ${FAMILIES} families, interleaved`, () => {
    expect(problems).toHaveLength(PER_FAMILY * FAMILIES);
    const counts = new Map<string, number>();
    for (const p of problems) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
    expect([...counts.values()]).toEqual(new Array(FAMILIES).fill(PER_FAMILY));
    // Any prefix that is a whole number of rounds is balanced: --quick takes 40.
    const quick = loadComputeHeavy(40);
    expect(new Set(quick.map((p) => p.category)).size).toBe(FAMILIES);
    expect(quick.filter((p) => p.category === 'determinant')).toHaveLength(5);
  });

  it('has no duplicate problems', () => {
    expect(new Set(problems.map((p) => p.problem)).size).toBe(problems.length);
  });
});

describe('compute-heavy expected answers agree with Giac', () => {
  it.each(problems.map((p, i) => [`#${i} ${p.category}`, p] as const))(
    '%s',
    async (_name, p) => {
      const out = (await agrees(p))?.replace(/\s+/g, '');
      const ok = out === '0' || out === 'true' || /^\[0(,0)*\]$/.test(out ?? '');
      expect(ok, `${p.compute_hint} vs ${p.answer} → ${out}`).toBe(true);
    }
  );
});

describe('compute-heavy answers grade as the model would write them', () => {
  it.each([
    ['\\boxed{\\left\\{-\\frac{4}{3}, -\\frac{1}{2}, \\frac{1}{3}, \\frac{4}{3}\\right\\}}', '{-4/3,-1/2,1/3,4/3}', true],
    ['\\boxed{-\\frac{1}{2}, \\frac{1}{3}, \\frac{4}{3}, -\\frac{4}{3}}', '{-4/3,-1/2,1/3,4/3}', true],
    ['\\boxed{-\\frac{1}{2}, \\frac{1}{3}, \\frac{4}{3}, -\\frac{5}{3}}', '{-4/3,-1/2,1/3,4/3}', false],
    ['\\boxed{x = \\frac{32}{11}, y = \\frac{1}{11}, z = -\\frac{15}{11}, w = -\\frac{13}{11}}', '[32/11, 1/11, -15/11, -13/11]', true],
    ['\\boxed{\\left(\\frac{32}{11}, \\frac{1}{11}, -\\frac{15}{11}, -\\frac{13}{11}\\right)}', '[32/11, 1/11, -15/11, -13/11]', true],
    ['\\boxed{\\left(\\frac{1}{11}, \\frac{32}{11}, -\\frac{15}{11}, -\\frac{13}{11}\\right)}', '[32/11, 1/11, -15/11, -13/11]', false],
    ['\\boxed{-0.039596}', '-0.0395964776', true],
    ['\\boxed{-0.039598}', '-0.0395964776', false],
    ['\\boxed{10{,}876}', '10876', true],
    ['\\boxed{10{,}875}', '10876', false],
    ['\\boxed{\\frac{15066}{35}}', '15066/35', true],
    ['\\boxed{x = -2,\\ -\\tfrac{3}{2},\\ \\tfrac{2}{3},\\ \\tfrac{4}{3}}', '{-2,-3/2,2/3,4/3}', true],
    ['\\boxed{x = 2, \\; 4, \\; -\\tfrac{1}{2}, \\; \\tfrac{1}{3}}', '{-1/2,1/3,2,4}', true],
    ['\\boxed{x = 0,\\ 1,\\ -1,\\ -\\frac{5}{3}}', '{-5/2,-1,0,1}', false],
    ['\\boxed{x = 0,\\ 1,\\ -1}', '{-5/2,-1,0,1}', false],
    ['\\boxed{x = 5}', '5', false],
    ['\\boxed{y(1) \\approx 2.274282}', '2.2742817071', true],
    ['\\boxed{y(1) \\approx 2.274292}', '2.2742817071', false],
  ])('%s vs %s → %s', async (response, ground, want) => {
    expect((await grade(response, ground)).correct).toBe(want);
  });
});
