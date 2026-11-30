import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { giacEngine } from '../src/server/giac/index.js';
import { computeHandler } from '../src/server/tools/compute/index.js';
import { MAX_CALCULUS_ORDER } from '../src/server/tools/calculus.js';
import { partialRuns } from '../src/server/tools/successive-derivative.js';
import { verifyHandler } from '../src/server/tools/verify/index.js';
import { MAX_SIDE_DERIVATIVES } from '../src/server/tools/verify/side-reading.js';
import { allText } from './helpers/all-text.js';
import { expectAnswer, expectRefused } from './helpers/compute-answer.js';
import { engineFailures } from './helpers/engine.js';

/**
 * Derivatives by several variables in turn, `diff(f, x, y)`, on compute; and
 * verify's reading of a side that holds derivative calls anywhere in it, each
 * read through compute.
 */

beforeAll(async () => {
  await giacEngine.initialize();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A derivative compute refuses as too large: order 15 traps the worker. */
const BIG = 'exp(sin(x*y))*cos(x+y)/(1+x^2+y^2)';

/** The determinant of f's Hessian in x and y, written with diff. */
const hessian = (f: string) => `diff(${f},x,2)*diff(${f},y,2)-(diff(${f},x,y))^2`;

/** The verdict word verify prints: TRUE, FALSE or UNKNOWN. */
async function verdictOf(claim: string): Promise<string> {
  const text = allText(await verifyHandler({ claim }));
  const verdict = /^Verified: (TRUE|FALSE|UNKNOWN)\b/m.exec(text)?.[1];
  expect(verdict, text).toBeDefined();
  return verdict ?? '';
}

describe('partialRuns', () => {
  it('folds consecutive repeats of a variable into one order', () => {
    expect(partialRuns(['x', 'x', 'y', 'x'])).toEqual([
      { variable: 'x', order: 2 },
      { variable: 'y', order: 1 },
      { variable: 'x', order: 1 },
    ]);
  });
});

describe('compute — diff(f, x, y) differentiates by each name in turn', () => {
  it.each([
    // Once refused: the second name was read as an order.
    ['diff(x^2*y^3, x, y)', '6*x*y^2'],
    ['diff(x^3*y^3, x, x, y)', '18*x*y^2'],
    ['diff(x^2*y^3, y, x)', '6*x*y^2'],
    ['diff(x^2+y^2, x, y)', '0'],
    ['derivative(x^2*y^2, x, y)', '4*x*y'],
    ['diff(sin(x*y), x, y)', '-x*y*sin(x*y)+cos(x*y)'],
  ])('%s is %s', async (problem, expected) => {
    await expectAnswer(problem, expected);
  });

  it("names the command as Giac's own successive diff", async () => {
    const text = allText(await computeHandler({ problem: 'diff(x^2*y^3, x, y)' }));
    expect(text).toMatch(/^Command: diff\(x\^2\*y\^3,x,y\)$/m);
  });

  it.each([
    // Giac answers 0 here; the caller most likely meant a k-th derivative.
    [
      'diff(x^n, x, k)',
      'differentiate by k, which the expression does not have — diff(f, x, k) differentiates ' +
        'by each of x, k in turn; for a derivative of higher order give the order as a ' +
        'positive integer, as in diff(f, x, 2)',
    ],
    [
      'diff(x^2*y, x, pi)',
      'differentiate needs a variable, and "pi" is a constant — name the variable, such as x',
    ],
    [
      'diff(x^2*y, x, DIGITS)',
      'differentiate needs a variable, and "DIGITS" is a value — name the variable, such as x',
    ],
    ['diff(x^2*y, x, y, )', 'diff cannot read this call — argument 4 is empty'],
    [
      `diff(x*y, ${Array.from({ length: MAX_CALCULUS_ORDER + 1 }, (_, i) => (i % 2 ? 'y' : 'x')).join(', ')})`,
      `differentiate by ${MAX_CALCULUS_ORDER + 1} variables in turn is a derivative of order ` +
        `${MAX_CALCULUS_ORDER + 1}, more than the ${MAX_CALCULUS_ORDER} this computes`,
    ],
  ])('%s is refused', async (problem, message) => {
    await expectRefused(problem, message);
  });

  // A run of one variable is bounded as diff(f, x, n) is: fifteen x's are
  // the order-15 derivative compute refuses, refused before any trap.
  it('bounds a run of one variable as the same order is bounded', async () => {
    const failures = await engineFailures(async () => {
      await expectRefused(
        `diff(${BIG}, ${Array.from({ length: 15 }, () => 'x').join(', ')})`,
        'differentiate to order 15 of this expression is more than this computes'
      );
    });
    expect(failures).toEqual([]);
  });

  // Each later run differentiates the derivative before it, which is handed
  // back to the engine only while it can be read back.
  it('refuses a derivative grown too long to differentiate further', async () => {
    const failures = await engineFailures(async () => {
      await expectRefused(
        `diff(${BIG}, ${Array.from({ length: 15 }, (_, i) => (i % 2 ? 'y' : 'x')).join(', ')})`,
        'too many to differentiate further'
      );
    });
    expect(failures).toEqual([]);
  });
});

describe('verify — every derivative call in a side is read through compute', () => {
  it.each([
    // The multivar benchmark's claim: UNKNOWN, as diff(...) not alone on its side.
    [`${hessian('x^2+y^2')} = 4`, 'TRUE'],
    [`${hessian('x^2+y^2')} = 5`, 'FALSE'],
    [`${hessian('x^2*y^2')} = -12*x^2*y^2`, 'TRUE'],
    [`${hessian('x^2*y^2')} = 12*x^2*y^2`, 'FALSE'],
    ['diff(x^2*y^2, x, y) = 4*x*y', 'TRUE'],
    ['diff(x^2*y^2, x, y) = 4*x', 'FALSE'],
    // FALSE on a true claim: compute read `derivative`, and the call was then
    // handed to Giac, which has no such command.
    ['derivative(x^2, x) = 2*x', 'TRUE'],
    ['derivative(x^2, x) = 3*x', 'FALSE'],
    ['differentiate(sin(x), x) = cos(x)', 'TRUE'],
    ['diff(x^3, x$2) = 6*x', 'TRUE'],
    // A side that starts with diff but is not one call: UNKNOWN before.
    ['diff(x^2, x)+1 = 2*x+1', 'TRUE'],
    ['diff(x^2, x)+1 = 2*x+2', 'FALSE'],
    ['1+diff(x^2, x) = 2*x+1', 'TRUE'],
    ['diff(diff(x^2*y^2, x), y) = 4*x*y', 'TRUE'],
    ['diff(derivative(x^3, x), x) = 6*x', 'TRUE'],
    ['taylor(diff(exp(x), x, 2), x, 0, 3) = 1+x+x^2/2+x^3/6', 'TRUE'],
    // Names of their own, not derivative calls.
    ['my_diff(x) = my_diff(x)', 'TRUE'],
  ])('%s is %s', async (claim, verdict) => {
    expect(await verdictOf(claim)).toBe(verdict);
  });

  // Reached the engine unbounded: compute's checks read only a side that was
  // a single call. Order 15 traps the worker.
  it.each([`1+diff(${BIG}, x, 15) = 0`, `2*diff(${BIG}, x, 15) = diff(${BIG}, x, 15)*2`])(
    '%s cannot be checked, without a trap',
    async (claim) => {
      const failures = await engineFailures(async () => {
        const text = allText(await verifyHandler({ claim }));
        expect(/^Verified: (\w+)/m.exec(text)?.[1], text).toBe('UNKNOWN');
        expect(text).toContain('derivative_computation');
        expect(text).toContain('differentiate to order 15 of this expression is more than');
      });
      expect(failures).toEqual([]);
    }
  );

  // Giac closes what the text leaves open and computes the call.
  it('cannot check an unclosed derivative call, without a trap', async () => {
    const failures = await engineFailures(async () => {
      const text = allText(await verifyHandler({ claim: `0 = 1+diff(${BIG}, x, 15` }));
      expect(/^Verified: (\w+)/m.exec(text)?.[1], text).toBe('UNKNOWN');
      expect(text).toContain('never closes');
    });
    expect(failures).toEqual([]);
  });

  // Giac answers diff(x^n, x, k) with 0, which would verify this TRUE.
  it('cannot check a derivative by a name the expression does not have', async () => {
    expect(await verdictOf('diff(x^n, x, k) = 0')).toBe('UNKNOWN');
  });

  it(`checks a side of ${MAX_SIDE_DERIVATIVES} derivative calls and refuses one more`, async () => {
    const calls = (n: number) => Array.from({ length: n }, () => 'diff(x^2, x)').join('+');
    expect(await verdictOf(`${calls(MAX_SIDE_DERIVATIVES)} = ${2 * MAX_SIDE_DERIVATIVES}*x`)).toBe(
      'TRUE'
    );
    const text = allText(
      await verifyHandler({
        claim: `${calls(MAX_SIDE_DERIVATIVES + 1)} = ${2 * (MAX_SIDE_DERIVATIVES + 1)}*x`,
      })
    );
    expect(/^Verified: (\w+)/m.exec(text)?.[1], text).toBe('UNKNOWN');
    expect(text).toContain(`it holds more than ${MAX_SIDE_DERIVATIVES} derivative calls`);
  });
});
