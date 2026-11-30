import { describe, it, expect, beforeAll } from 'vitest';
import { gradeV2, gradeV2Async } from '../benchmark/graders/grader-v2.js';
import { getDefaultGiacBridge } from '../benchmark/graders/giac-bridge.js';
import { extractModelAnswer } from '../benchmark/graders/answer-parser.js';
import {
  matchLabel,
  parseTuple,
  splitImplicitProducts,
} from '../benchmark/graders/answer-forms.js';

// The real engine, as in grader-robustness: a mock would answer whatever the
// test expects and prove nothing about the expressions these stages send.
let giacEval: (expr: string) => Promise<string | null>;
beforeAll(async () => {
  const bridge = await getDefaultGiacBridge();
  giacEval = (expr) => bridge.evaluate(expr);
}, 60000);

async function grades(predicted: string, ground: string): Promise<boolean> {
  return (await gradeV2Async(predicted, ground, { giacEval })).match;
}

describe('ordered tuples and matrices', () => {
  it.each([
    ['(1, 2, 3)', '[1, 2, 3]'],
    ['(0,\\, 0,\\, 1)', '[0, 0, 1]'],
    ['(0,\\ 0,\\ 1)', '[0, 0, 1]'],
    ['(0,\\;0,\\;6)', '[0, 0, 6]'],
    ['\\left( 1, 2, 3 \\right)', '[1, 2, 3]'],
    ['M = (1, 2, 3)', '[1, 2, 3]'],
    ['\\nabla f = \\langle 2x, 2y, 2z \\rangle', '[2*x, 2*y, 2*z]'],
    ['\\langle yz,\\; xz,\\; xy \\rangle', '[y*z, x*z, x*y]'],
    ['\\nabla \\times \\mathbf{F} = (0,\\; 0,\\; -2)', '[0, 0, -2]'],
    ['(2y,\\, -2x,\\, 0)', '[2*y, -2*x, 0]'],
    ['\\begin{pmatrix} 2 & 1 \\\\ 1 & 2 \\end{pmatrix}', '[[2,1],[1,2]]'],
    ['\\begin{bmatrix} y & x \\\\ 1 & 1 \\end{bmatrix}', '[[y,x],[1,1]]'],
    ['\\begin{pmatrix} 1 \\\\ 2 \\\\ 3 \\end{pmatrix}', '[1, 2, 3]'],
    ['\\begin{pmatrix} 1 & 2 & 3 \\end{pmatrix}', '[1, 2, 3]'],
    ['((2, 1), (1, 2))', '[[2,1],[1,2]]'],
  ])('%s matches %s', async (predicted, ground) => {
    const r = await gradeV2Async(predicted, ground, { giacEval });
    expect(r.match).toBe(true);
    expect(r.method).toBe('tuple');
  });

  it.each([
    ['(3, 2, 1)', '[1, 2, 3]', 'same members, wrong order'],
    ['(1, 2, 4)', '[1, 2, 3]', 'one wrong member'],
    ['(1, 2)', '[1, 2, 3]', 'too short'],
    ['(1, 2, 3, 0)', '[1, 2, 3]', 'too long'],
    ['\\{1, 2, 3\\}', '[1, 2, 3]', 'a set is not an ordered tuple'],
    ['{1, 2, 3}', '[1, 2, 3]', 'braces are a set, not a tuple'],
    ['((1, 0), 2, 3)', '[1, 2, 3]', 'a list where a number belongs'],
    ['(0, 0, 2)', '[0, 0, -2]', 'sign error'],
    ['(2x, 2y, z)', '[2*x, 2*y, 2*z]', 'one wrong symbolic member'],
    ['\\langle xz, yz, xy \\rangle', '[y*z, x*z, x*y]', 'members swapped'],
    ['(-2y, 2x, 0)', '[2*y, -2*x, 0]', 'curl of the wrong orientation'],
    ['\\begin{pmatrix} y & 1 \\\\ x & 1 \\end{pmatrix}', '[[y,x],[1,1]]', 'transposed Jacobian'],
    ['\\begin{vmatrix} 2 & 1 \\\\ 1 & 2 \\end{vmatrix}', '[[2,1],[1,2]]', 'vmatrix is a determinant'],
    ['(2, 1, 1, 2)', '[[2,1],[1,2]]', 'flattened matrix'],
    ['(1, 2, 3)', '6', 'a tuple is not a scalar'],
  ])('%s does not match %s (%s)', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(false);
  });

  it('leaves a two-member list to the interval stage: (1, 2) is not [1, 2]', async () => {
    expect(await grades('(1, 2)', '[1, 2]')).toBe(false);
    expect(await grades('[1, 2]', '[1, 2]')).toBe(true);
  });

  it('does not read a sum of bracketed terms as a tuple', () => {
    expect(parseTuple('(a, b)+(c, d)')).toBeNull();
    expect(parseTuple('(x+1)')).toBeNull();
  });
});

describe('equations', () => {
  it('reads "z = E" as E against an expression ground', async () => {
    const r = await gradeV2Async('z = 2x + 2y - 2', '2*x+2*y-2', { giacEval });
    expect(r.match).toBe(true);
    expect(r.method).toBe('equation');
  });

  it.each([
    ['z = 2x + 2y - 3', '2*x+2*y-2', 'wrong constant'],
    ['x = 2x + 2y - 2', '2*x+2*y-2', 'the LHS is one of the answer’s own variables'],
    ['z = 2x + 2z - 2', '2*x+2*y-2', 'wrong variable on the right'],
    ['x = 5', '5', 'golden corpus: a scalar ground stays strict'],
  ])('%s does not match %s (%s)', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(false);
  });

  it.each([
    ['z = 2x + 2y - 2', 'z = 2*x+2*y-2'],
    ['2x + 2y - z = 2', 'z = 2*x+2*y-2'],
    ['z - 2x - 2y + 2 = 0', 'z = 2*x+2*y-2'],
    ['z = 0', 'z = 0'],
    ['2z = 0', 'z = 0'],
    ['0x + 0y + 1z + 0 = 0', 'z = 0'],
    ['-z = 0', 'z = 0'],
  ])('%s is the same equation as %s', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(true);
  });

  it.each([
    ['z = 2x + 2y + 2', 'z = 2*x+2*y-2', 'wrong constant'],
    ['z = 2x + 2y', 'z = 2*x+2*y-2', 'missing constant'],
    ['z = 2x - 2y - 2', 'z = 2*x+2*y-2', 'wrong sign'],
    ['2x+2y-2', 'z = 2*x+2*y-2', 'an expression is not the plane’s equation'],
    ['y = 0', 'z = 0', 'another plane'],
    ['x + z = 0', 'z = 0', 'a tilted plane'],
    ['z^2 = 0', 'z = 0', 'the ratio keeps a variable'],
    ['0 = 0', 'z = 0', 'a zero residual'],
    ['[0, 0, 1, 0]', 'z = 0', 'coefficients are not an equation'],
  ])('%s does not match %s (%s)', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(false);
  });
});

describe('degree marks', () => {
  it.each(['45^\\circ', '45^{\\circ}', '45°', '45\\degree', '$45^\\circ$'])(
    '%s matches 45',
    async (predicted) => {
      expect(await grades(predicted, '45')).toBe(true);
    }
  );

  it.each([
    ['46^\\circ', '45'],
    ['45^2', '45'],
    ['\\frac{\\pi}{4}', '45'],
    ['90^\\circ', '45'],
  ])('%s does not match %s', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(false);
  });
});

describe('classification labels', () => {
  it.each([
    ['\\text{saddle point}', 'saddle'],
    ['saddle point', 'saddle'],
    ['\\text{Saddle Point}', 'saddle'],
    ['\\text{minimum}', 'minimum'],
    ['\\text{local minimum}', 'minimum'],
    ['\\text{The critical point }(0,0)\\text{ is a minimum}', 'minimum'],
    ['\\text{max}', 'maximum'],
  ])('%s matches %s', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(true);
  });

  it.each([
    ['\\text{maximum}', 'minimum', 'the rival label'],
    ['\\text{saddle point}', 'minimum', 'the rival label'],
    ['\\text{not a saddle point}', 'saddle', 'negated'],
    ['\\text{neither a minimum nor a maximum}', 'minimum', 'negated, and names a rival'],
    ['\\text{a minimum or a saddle point}', 'saddle', 'hedged between two labels'],
    ['\\text{neither}', 'saddle', 'a different label'],
    ['\\text{the point}', 'saddle', 'names no label'],
    [
      'At the origin the Hessian is indefinite, so we would expect the critical point to be classified as a saddle point.',
      'saddle',
      'prose, not a label',
    ],
  ])('%s does not match %s (%s)', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(false);
  });

  it('applies only to a ground that is a known label', () => {
    expect(matchLabel('\\text{even}', 'even')).toBeNull();
    expect(gradeV2('\\text{even}', 'even').match).toBe(true);
  });
});

describe('implicit products', () => {
  it.each([
    ['6xy^2', '6*x*y^2'],
    ['6xy^{2}', '6*x*y^2'],
    ['xyz', 'x*y*z'],
  ])('%s matches %s', async (predicted, ground) => {
    const r = await gradeV2Async(predicted, ground, { giacEval });
    expect(r.match).toBe(true);
    expect(r.method).toBe('symbolic');
  });

  it.each([
    ['6xy^3', '6*x*y^2'],
    ['6x^2y', '6*x*y^2'],
    ['3xy^2', '6*x*y^2'],
    ['xy', 'x*z'],
  ])('%s does not match %s', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(false);
  });

  it('splits only runs made of the ground’s one-letter variables', () => {
    expect(splitImplicitProducts('6xy^2', '6*x*y^2')).toBe('6x*y^2');
    expect(splitImplicitProducts('sin(x)*xy', 'sin(x)*x*y')).toBe('sin(x)*x*y');
    expect(splitImplicitProducts('xw', 'x*y')).toBe('xw');
    expect(splitImplicitProducts('ab', 'ab+c')).toBe('ab');
    // A run the ground itself uses as a name, or a known constant, stays whole.
    expect(splitImplicitProducts('xy', 'xy+x+y')).toBe('xy');
    expect(splitImplicitProducts('2pi', '2*p*i')).toBe('2pi');
  });
});

describe('extraction keeps a closing bracket that closes something', () => {
  it.each([
    ['\\boxed{(1, 2, 3)}', '(1, 2, 3)'],
    ['\\boxed{\\sin(x)}', '\\sin(x)'],
    ['\\boxed{[1, 2, 3]}', '[1, 2, 3]'],
    ['The answer is 42).', '42'],
    ['\\boxed{42.}', '42'],
  ])('%s → %s', (text, expected) => {
    expect(extractModelAnswer(text)).toBe(expected);
  });
});

describe('CAS answer forms (glm-5.4 CAS misses, 2026-11-30)', () => {
  it.each([
    ['e^{3x}\\left(3\\cos(x) - \\sin(x)\\right)', '3*exp(3*x)*cos(x)-exp(3*x)*sin(x)'],
    ['e^x(x+1)', 'exp(x)+x*exp(x)'],
    ['\\frac{1}{2}e^{2x} + C', 'exp(2*x)/2'],
    ['e^x(x^2 - 2x + 2) + C', '(x^2-2*x+2)*exp(x)'],
    ['\\frac{1}{2}x^{2}\\ln x-\\frac{1}{4}x^{2}+C', 'x^2*ln(x)/2-x^2/4'],
    ['\\lambda_1 = 3, \\; \\lambda_2 = 1', '{1,3}'],
    ['\\lambda = 1 \\text{ or } \\lambda = 3', '{1,3}'],
    ['2 \\text{ and } 5', '{2,5}'],
    ['\\lambda = i \\text{ or } \\lambda = -i', '{i,-i}'],
    ['2 \\text{ or } 5', '2,5'],
  ])('%s matches %s', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(true);
  });

  it.each([
    ['e^x(x+2)', 'exp(x)+x*exp(x)'],
    ['\\frac{1}{3}e^{2x} + C', 'exp(2*x)/2'],
    ['2 \\text{ and } 4', '{2,5}'],
    ['2 \\text{ and } 5 \\text{ and } 7', '{2,5}'],
    ['\\lambda = 5 \\text{ or } \\lambda = 2', '2,5'],
    ['x = 2 \\text{ or } 5', '{2,5}'],
  ])('%s does not match %s', async (predicted, ground) => {
    expect(await grades(predicted, ground)).toBe(false);
  });
});
