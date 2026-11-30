import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { giacEngine } from '../src/server/giac/index.js';
import { evalWithLatex } from '../src/server/tools/giac-eval.js';
import type { VerificationResult } from '../src/server/tools/self-verify.js';
import { algebraHandler } from '../src/server/tools/algebra.js';
import { calculusHandler } from '../src/server/tools/calculus.js';
import {
  solveEquationHandler,
  solveSystemHandler,
  parseSolutions,
  parseTuple,
  parseTuples,
} from '../src/server/tools/solve.js';
import { computeHandler } from '../src/server/tools/compute/index.js';
import { allText } from './helpers/all-text.js';
import { stubEngine } from './helpers/engine.js';

beforeAll(async () => {
  await giacEngine.initialize();
}, 60000);

describe('evalWithLatex — verify callback + methodNote', () => {
  it('attaches verification from the verify callback', async () => {
    const r = await evalWithLatex({
      giacExpr: 'factor(x^2-4)',
      operation: 'factor',
      verify: async () => ({ verified: true, method: 'expand', detail: 'ok' }),
    });
    expect(allText(r)).toContain('Verified: ✓ (expand: ok)');
  });
  it('passes methodNote through', async () => {
    const r = await evalWithLatex({
      giacExpr: 'csolve(x^2+1,x)',
      operation: 'solve',
      methodNote: 'csolve (escalated)',
      verify: async () => ({ verified: true, method: 'substitution', detail: '2/2' }),
    });
    expect(allText(r)).toContain('Method: csolve (escalated)');
  });
  it('does not re-invoke verify on a cache hit', async () => {
    let calls = 0;
    const verifyFn = async (): Promise<VerificationResult> => {
      calls++;
      return { verified: true, method: 'expand', detail: 'x' };
    };
    await evalWithLatex({ giacExpr: 'simplify(2*x+3*x)', operation: 'simplify', verify: verifyFn });
    await evalWithLatex({ giacExpr: 'simplify(2*x+3*x)', operation: 'simplify', verify: verifyFn });
    expect(calls).toBe(1);
  });
});

describe('factor / integrate annotation', () => {
  it('factor: shows a verified line', async () => {
    const r = await algebraHandler({ operation: 'factor', expression: 'x^2-4' });
    expect(allText(r)).toContain('Verified: ✓ (expand:');
  });
  it('indefinite integrate: shows a verified line', async () => {
    const r = await calculusHandler({ operation: 'integrate', expression: '2*x', variable: 'x' });
    expect(allText(r)).toContain('Verified: ✓ (differentiation:');
  });

  it('limit without a point is refused, not answered with sin(undefined)', async () => {
    // Pins the per-op validator dispatch: wiring limit to the taylor
    // validator passes the whole suite and ships a computed answer at
    // isError:false on this seam (the extractor default-fills point:'0',
    // which is what kept the swap invisible end-to-end).
    const r = await calculusHandler({ operation: 'limit', expression: 'sin(x)/x', variable: 'x' });
    expect(r.isError).toBe(true);
    expect(allText(r)).toMatch(/'point' is required for limit/);
  });
  it('definite integrate: no verification line', async () => {
    const r = await calculusHandler({
      operation: 'integrate',
      expression: 'x',
      variable: 'x',
      lower_bound: '0',
      upper_bound: '1',
    });
    expect(allText(r)).not.toContain('Verified:');
  });
  it('simplify: no verification line (not in scope)', async () => {
    const r = await algebraHandler({ operation: 'simplify', expression: 'x+x' });
    expect(allText(r)).not.toContain('Verified:');
  });
});

describe('solve escalation + verification (D + C)', () => {
  it('real roots verify with no escalation note', async () => {
    const r = await solveEquationHandler({ equation: 'x^2-4', variable: 'x' });
    const t = allText(r);
    expect(t).toContain('Result: {-2, 2}');
    expect(t).toContain('Verified: ✓ (substitution: 2/2 roots satisfy the equation)');
    expect(t).not.toContain('Method:');
  });
  it('escalates to csolve for complex-only roots', async () => {
    const r = await solveEquationHandler({ equation: 'x^2+1', variable: 'x' });
    const t = allText(r);
    expect(t).toContain('Result: {i, -i}');
    expect(t).toContain('Method: csolve');
    expect(t).toContain('Verified: ✓');
  });
  it('verifies a system solution tuple', async () => {
    const r = await solveSystemHandler({ equations: ['x+y=3', 'x-y=1'], variables: ['x', 'y'] });
    const t = allText(r);
    expect(t).toContain('Result: (2, 1)');
    expect(t).toContain('Verified: ✓');
  });
  it('verifies a multi-solution system (all tuples)', async () => {
    const r = await solveSystemHandler({ equations: ['x^2-y', 'y-4'], variables: ['x', 'y'] });
    const t = allText(r);
    expect(t).toContain('Result: {(2, 4), (-2, 4)}');
    expect(t).toContain('Verified: ✓');
  });
});

describe('solve parse helpers', () => {
  it('parseSolutions handles list[...] and bare [...] shapes', () => {
    expect(parseSolutions('list[-2,2]')).toEqual(['-2', '2']);
    expect(parseSolutions('list[i,-i]')).toEqual(['i', '-i']);
    expect(parseSolutions('[0.739085133215]')).toEqual(['0.739085133215']); // fsolve shape
    expect(parseSolutions('[]')).toEqual([]);
  });
  it('parseSolutions only strips the list[ wrapper, not a name starting with list', () => {
    expect(parseSolutions('listvar')).toEqual(['listvar']);
  });
  it('parseTuple parses a single tuple and rejects non-tuples', () => {
    expect(parseTuple('(2, 1)')).toEqual(['2', '1']);
    expect(parseTuple('{-2, 2}')).toEqual([]);
  });
  it('parseTuples handles a single tuple and a set of tuples', () => {
    expect(parseTuples('(2, 1)')).toEqual([['2', '1']]);
    expect(parseTuples('{(2, 4), (-2, 4)}')).toEqual([
      ['2', '4'],
      ['-2', '4'],
    ]);
    expect(parseTuples('{}')).toEqual([]);
  });
  // Giac's own answer, before listToSet prints it: what solveEquationHandler
  // checks a system written as one call on. Read as [] before.
  it('parseTuples reads the engine answer list[[...]] as the tuples it prints', () => {
    expect(parseTuples('list[[2,1]]')).toEqual([['2', '1']]);
    expect(parseTuples('list[[1,1],[-2,4]]')).toEqual([
      ['1', '1'],
      ['-2', '4'],
    ]);
    expect(parseTuples('list[]')).toEqual([]);
  });
});

// `solve([x+y=3, x-y=1], [x, y])` routes to the single-equation handler, which
// checked the list as one equation, decided nothing, and shipped every such
// system with no Verified line.
describe('solve — a system written as one call is checked as a system', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['solve([x+y=3,x-y=1],[x,y])', '(2, 1)', '1 solution(s) satisfy all equations'],
    ['solve([x+2*y=1,3*x-y=2],[x,y])', '(5/7, 1/7)', '1 solution(s) satisfy all equations'],
    ['solve([x*y=6,x+y=5],[x,y])', '{(2, 3), (3, 2)}', '2 solution(s) satisfy all equations'],
  ])('%s is %s, verified', async (problem, result, detail) => {
    const t = allText(await computeHandler({ problem }));
    expect(t).toContain(`Result: ${result}`);
    expect(t).toContain(`Verified: ✓ (substitution: ${detail})`);
  });

  // A system no other test solves: evalWithLatex caches by command.
  it('refutes a tuple that does not satisfy the system', async () => {
    stubEngine(/^[cf]?solve\(\[x\+y=7,x-y=3\]/, 'list[[5,5]]');
    const t = allText(await solveEquationHandler({ equation: '[x+y=7,x-y=3]', variable: '[x,y]' }));
    expect(t).toContain('Result: (5, 5)');
    expect(t).toContain('Verified: ✗ (substitution: 0/1 solution(s) satisfy all equations)');
  });

  it('gives no verdict to a system with no solution', async () => {
    const t = allText(await computeHandler({ problem: 'solve([x+y=1,x+y=2],[x,y])' }));
    expect(t).toContain('Result: {}');
    expect(t).not.toContain('Verified:');
  });
});

describe('compute json envelope — verification field', () => {
  it('carries a verified status for a solved equation', async () => {
    const r = await computeHandler({ problem: 'solve(x^2-4,x)', format: 'json' });
    const env = JSON.parse(allText(r));
    expect(env.verification).toBeDefined();
    expect(env.verification.status).toBe('verified');
  });
});
