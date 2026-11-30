import { describe, it, expect } from 'vitest';
import { normalize } from '../benchmark/graders/normalizer.js';

describe('normalizer — LaTeX/Unicode basics', () => {
  it('strips \\frac to (a)/(b)', () => {
    expect(normalize('\\frac{1}{2}').canonical).toBe('(1)/(2)');
  });

  it('strips \\dfrac and \\tfrac', () => {
    expect(normalize('\\dfrac{3}{4}').canonical).toBe('(3)/(4)');
    expect(normalize('\\tfrac{5}{6}').canonical).toBe('(5)/(6)');
  });

  it('rewrites \\sqrt{n} as sqrt(n)', () => {
    expect(normalize('\\sqrt{2}').canonical).toBe('sqrt(2)');
  });

  it('strips \\left and \\right', () => {
    expect(normalize('\\left( x + 1 \\right)').canonical).toBe('(x+1)');
  });

  it('rewrites unicode pi and superscripts', () => {
    expect(normalize('π').canonical).toBe('pi');
    expect(normalize('x²').canonical).toBe('x^2');
    expect(normalize('x³').canonical).toBe('x^3');
  });

  // The grader reads unicodeToAscii's output, so a superscript run is a
  // grading change: `2¹⁰` scored as 2^(1^0) = 2, and `10⁻³` had no value.
  it('reads a superscript run as one exponent', () => {
    expect(normalize('2¹⁰')).toMatchObject({ canonical: '2^10', decimal: 1024 });
    expect(normalize('10⁻³')).toMatchObject({ canonical: '10^-3', decimal: 0.001 });
  });

  it('gives a standalone superscript exponent the same canonical form as its LaTeX spelling', () => {
    expect(normalize('x⁻¹').canonical).toBe(normalize('x^{-1}').canonical);
    expect(normalize('xⁿ').canonical).toBe(normalize('x^{n}').canonical);
    expect(normalize('xⁿ⁺¹').canonical).toBe(normalize('x^{n+1}').canonical);
  });

  // KNOWN DIFFERENCE, pinned so that closing it is a decision: followed by an
  // operand, the superscript brackets its exponent (Giac otherwise reads the
  // operand into it) and the grader's `^{…}` rule does not. Making the grader
  // do it too changes benchmark scoring, which is not this rule's call.
  it('does not yet match the LaTeX spelling when an operand follows', () => {
    // The bracketed form now writes its product: `)y` → `)*y`.
    expect(normalize('x⁻¹y').canonical).toBe('x^(-1)*y');
    expect(normalize('x^{-1}y').canonical).toBe('x^-1y');
  });

  it('rewrites \\cdot, \\times, ÷', () => {
    expect(normalize('2 \\cdot 3').canonical).toBe('2*3');
    expect(normalize('2 \\times 3').canonical).toBe('2*3');
    expect(normalize('6 ÷ 2').canonical).toBe('6/2');
  });

  it('extracts \\boxed{X}', () => {
    expect(normalize('\\boxed{42}').canonical).toBe('42');
    expect(normalize('\\boxed{\\frac{1}{2}}').canonical).toBe('(1)/(2)');
  });

  it('strips \\text{} and \\mathrm{}', () => {
    expect(normalize('5 \\text{ apples}').canonical).toBe('5apples');
    expect(normalize('\\mathrm{e}^2').canonical).toBe('exp(2)'); // Euler base canonicalizes to exp() since the Task-8 normalizer change
  });

  it('strips unknown LaTeX commands but keeps the name', () => {
    expect(normalize('\\alpha + 1').canonical).toBe('alpha+1');
  });

  it('preserves \\% as a literal percent', () => {
    expect(normalize('25\\%').canonical).toBe('25%');
  });
});

describe('normalizer — decimal and exactness', () => {
  it('extracts decimal for plain integers', () => {
    const n = normalize('42');
    expect(n.decimal).toBe(42);
    expect(n.is_exact).toBe(true);
  });

  it('extracts decimal for fractions', () => {
    const n = normalize('\\frac{1}{2}');
    expect(n.decimal).toBeCloseTo(0.5, 9);
    expect(n.is_exact).toBe(true);
  });

  it('extracts decimal for negative fractions', () => {
    const n = normalize('-\\frac{82}{27}');
    expect(n.decimal).toBeCloseTo(-82 / 27, 9);
    expect(n.is_exact).toBe(true);
  });

  it('marks expressions with variables as non-exact, decimal null', () => {
    const n = normalize('3*x^2');
    expect(n.decimal).toBeNull();
    expect(n.is_exact).toBe(false);
  });

  it('extracts decimal for \\sqrt{2} but marks is_exact false (irrational)', () => {
    const n = normalize('\\sqrt{2}');
    expect(n.decimal).toBeCloseTo(Math.sqrt(2), 9);
    expect(n.is_exact).toBe(false);
  });

  it('rejects array-literal injection', () => {
    expect(normalize('1*[]').decimal).toBeNull();
  });

  it('rejects comma-operator injection', () => {
    expect(normalize('(1,2)').decimal).toBeNull();
  });

  it('treats pi as irrational (decimal known, is_exact false)', () => {
    const n = normalize('pi');
    expect(n.decimal).toBeCloseTo(Math.PI, 9);
    expect(n.is_exact).toBe(false);
  });
});

describe('normalizer — kind detection', () => {
  it('detects scalar (including known constants and sqrt)', () => {
    expect(normalize('42').kind).toBe('scalar');
    expect(normalize('\\frac{1}{2}').kind).toBe('scalar');
    expect(normalize('pi').kind).toBe('scalar');
    expect(normalize('\\sqrt{2}').kind).toBe('scalar');
    expect(normalize('e').kind).toBe('scalar');
    expect(normalize('-\\frac{82}{27}').kind).toBe('scalar');
  });

  it('detects sets like {1, 2, 3}', () => {
    const n = normalize('\\{1, 2, 3\\}');
    expect(n.kind).toBe('set');
  });

  it('detects intervals like [a, b], (a, b], (-∞, 0)', () => {
    expect(normalize('[1, 5]').kind).toBe('interval');
    expect(normalize('(0, \\infty)').kind).toBe('interval');
    expect(normalize('[\\frac{11}{2}, \\infty)').kind).toBe('interval');
  });

  it('detects conditionals like x >= 1, x = 2 or x = 3', () => {
    expect(normalize('x >= 11/2').kind).toBe('conditional');
    expect(normalize('x = 2 or x = -2').kind).toBe('conditional');
  });

  it('detects expressions with variables', () => {
    expect(normalize('3*x^2').kind).toBe('expression');
    expect(normalize('\\sin(x) + \\cos(x)').kind).toBe('expression');
  });
});

describe('normalize — a product after a closing paren', () => {
  it('writes the * Giac needs', () => {
    expect(normalize('e^x(x+1)').canonical).toBe('exp(x)*(x+1)');
    expect(normalize('\\frac{1}{2}e^{2x}').canonical).toBe('(1)/(2)*exp(2x)');
    expect(normalize('(x^2-2x+2)e^x').canonical).toBe('(x^2-2x+2)*exp(x)');
  });

  it('leaves a power, a quotient and a closing paren at the end alone', () => {
    expect(normalize('(x+1)^2').canonical).toBe('(x+1)^2');
    expect(normalize('(x+1)/(x-1)').canonical).toBe('(x+1)/(x-1)');
    expect(normalize('sin(x)').canonical).toBe('sin(x)');
  });
});
