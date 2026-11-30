import { describe, it, expect } from 'vitest';
import { gradeV2, gradeV2Async } from '../benchmark/graders/grader-v2.js';

describe('gradeV2 — early stages', () => {
  it('exact match', () => {
    const r = gradeV2('42', '42');
    expect(r.match).toBe(true);
    expect(r.method).toBe('exact');
  });

  it('normalized match across LaTeX', () => {
    const r = gradeV2('-\\frac{82}{27}', '-82/27');
    expect(r.match).toBe(true);
    expect(r.method).toBe('normalized');
  });

  it('numeric tolerance match', () => {
    const r = gradeV2('0.5', '\\frac{1}{2}');
    expect(r.match).toBe(true);
    expect(r.method).toBe('numeric');
  });

  it('plain mismatch', () => {
    const r = gradeV2('3', '5');
    expect(r.match).toBe(false);
  });

  it('does not over-collapse function-call parens like sqrt(2)', () => {
    // Both sides evaluate to the same decimal — numeric match (not falsely
    // collapsed to a bare identifier). Confirmed correct: match is true.
    const r = gradeV2('\\frac{\\sqrt{2}}{3}', 'sqrt(2)/3');
    expect(r.match).toBe(true);
    expect(r.method).not.toBe('none');
  });

  it('does not falsely match sqrt2 (bare identifier) against sqrt(2)/3', () => {
    // sqrt2 is a bare identifier (kind=expression, decimal=null);
    // sqrt(2)/3 is a numeric expression. They MUST NOT match.
    const r = gradeV2('sqrt2/3', '\\frac{\\sqrt{2}}{3}');
    expect(r.match).toBe(false);
  });
});

describe('gradeV2 — set match', () => {
  it('matches sets ignoring order', () => {
    const r = gradeV2('\\{1, 2, 3\\}', '\\{3, 1, 2\\}');
    expect(r.match).toBe(true);
    expect(r.method).toBe('set');
  });

  it('matches sets across LaTeX/plain', () => {
    const r = gradeV2('\\{-1/8, 3/2\\}', '{3/2, -1/8}');
    expect(r.match).toBe(true);
  });

  it('rejects sets with different members', () => {
    expect(gradeV2('\\{1, 2\\}', '\\{1, 3\\}').match).toBe(false);
  });
});

describe('gradeV2 — interval match', () => {
  it('matches intervals across notation', () => {
    expect(gradeV2('[1, 5]', '[1,5]').match).toBe(true);
    expect(gradeV2('(0, \\infty)', '(0,inf)').match).toBe(true);
  });

  it('matches conditional vs interval', () => {
    expect(gradeV2('x >= 11/2', '[\\frac{11}{2}, \\infty)').match).toBe(true);
  });
});

describe('gradeV2 — conditional match', () => {
  it('matches "x = a or x = b" against {a, b}', () => {
    expect(gradeV2('x = -1/8 or x = 3/2', '\\{-1/8, 3/2\\}').match).toBe(true);
  });
});

describe('gradeV2 — symbolic equivalence', () => {
  function fakeBridge(map: Record<string, string | null>) {
    return {
      evaluate: async (expr: string): Promise<string | null> => map[expr] ?? null,
    };
  }

  it('matches expressions that simplify to 0', async () => {
    const bridge = fakeBridge({
      'simplify((cos(x)*x^2+sin(x)*2*x) - (2*x*sin(x)+x^2*cos(x)))': '0',
    });
    const r = await gradeV2Async(
      'cos(x)*x^2+sin(x)*2*x',
      '2*x*sin(x)+x^2*cos(x)',
      { giacEval: bridge.evaluate }
    );
    expect(r.match).toBe(true);
    expect(r.method).toBe('symbolic');
  });

  it('returns false when simplify is non-zero', async () => {
    const bridge = fakeBridge({
      'simplify((x) - (2))': 'x-2',
    });
    const r = await gradeV2Async('x', '2', { giacEval: bridge.evaluate });
    expect(r.match).toBe(false);
    expect(r.method).toBe('none');
  });

  it('matches when simplify returns "0.0" (decimal zero)', async () => {
    const bridge = fakeBridge({
      'simplify((cos(x)) - (cos(x)))': '0.0',
    });
    const r = await gradeV2Async('cos(x)', 'cos(x)', { giacEval: bridge.evaluate });
    // sync stage already matches via exact, but if not, symbolic should
    expect(r.match).toBe(true);
  });

  it('matches when simplify returns "0.0" — symbolic-only path', async () => {
    // Use distinct expressions so sync stages don't match; force the symbolic path.
    const bridge = fakeBridge({
      'simplify((cos(x)*x^2+sin(x)*2*x) - (2*x*sin(x)+x^2*cos(x)))': '0.0',
    });
    const r = await gradeV2Async(
      'cos(x)*x^2+sin(x)*2*x',
      '2*x*sin(x)+x^2*cos(x)',
      { giacEval: bridge.evaluate }
    );
    expect(r.match).toBe(true);
    expect(r.method).toBe('symbolic');
  });

  it('falls back to sync when giacEval throws', async () => {
    const r = await gradeV2Async(
      'cos(x)*x^2+sin(x)*2*x',
      '2*x*sin(x)+x^2*cos(x)',
      { giacEval: async () => { throw new Error('boom'); } }
    );
    expect(r.match).toBe(false);
    expect(r.method).toBe('none');
  });

  it('skips symbolic when bridge unavailable', async () => {
    const r = await gradeV2Async('cos(x)*x^2', '2*x*sin(x)');
    expect(r.match).toBe(false);
    expect(r.method).toBe('none');
  });
});

describe('gradeV2 — residue-candidate stage (default)', () => {
  it('matches when predicted is equation-form and ground is plain RHS', () => {
    const r = gradeV2('\\sin(x) = x - x^3/6 + x^5/120', 'x - x^3/6 + x^5/120');
    expect(r.match).toBe(true);
  });

  it('matches when ground is equation-form and predicted is plain RHS', () => {
    expect(gradeV2('2*x+1', 'f(x) = 2*x+1').match).toBe(true);
  });

  it('rejects bare variable assignment as equation', () => {
    // "x = 5" has trivial LHS — should NOT be treated as equation form.
    // Other v2 stages may still match it; we only assert the RHS stage didn't fire.
    const r = gradeV2('x = 5', '5');
    if (r.match) {
      expect(r.method).not.toBe('equation-rhs-match');
    }
  });

  it('drops a trailing integration constant, but keeps a wrong antiderivative wrong', () => {
    expect(gradeV2('x^2 + C', 'x^2').match).toBe(true);
    expect(gradeV2('y = x^2 + C', 'x^2').match).toBe(true);
    expect(gradeV2('x^3 + C', 'x^2').match).toBe(false);
    expect(gradeV2('2x^2 + C', 'x^2').match).toBe(false);
  });

  it('keeps a constant that the ground itself carries', () => {
    // The ground names C, so the model's C is part of the answer, not notation.
    expect(gradeV2('e^x + C', 'C*exp(x)').match).toBe(false);
  });

  it('drops a big-O tail, but not a wrong coefficient', () => {
    expect(gradeV2('1 + x + x^2/2 + O(x^3)', '1+x+x^2/2').match).toBe(true);
    expect(gradeV2('1 + x + x^2/3 + O(x^3)', '1+x+x^2/2').match).toBe(false);
  });

  it("reads labelled eigenvalues in the ground's order", () => {
    expect(gradeV2('\\lambda_1 = 1, \\quad \\lambda_2 = 3', '1,3').match).toBe(true);
    expect(gradeV2('\\lambda_1 = 1, \\quad \\lambda_2 = 4', '1,3').match).toBe(false);
  });
});

describe('gradeV2 — v3 bare-comma-list stage', () => {
  it('matches bare list i,-i ↔ -i,i', () => {
    process.env.AXIOM_GRADER_V3 = '1';
    const r = gradeV2('i,-i', '-i,i');
    expect(r.match).toBe(true);
    delete process.env.AXIOM_GRADER_V3;
  });

  it('matches bare list with sqrt members', () => {
    process.env.AXIOM_GRADER_V3 = '1';
    const r = gradeV2('sqrt(2),-sqrt(2)', '-sqrt(2),sqrt(2)');
    expect(r.match).toBe(true);
    delete process.env.AXIOM_GRADER_V3;
  });

  it('does not fire when AXIOM_GRADER_V3 is unset', () => {
    delete process.env.AXIOM_GRADER_V3;
    const r = gradeV2('i,-i', '-i,i');
    // Without v3, a bare comma list against a bare ground stays ordered:
    // `1, 2` may be a sequence, and i,-i and -i,i are different strings.
    expect(r.match).toBe(false);
  });
});

describe('gradeV2 — bare list against a ground written as a set', () => {
  it('reads the predicted list as unordered when the ground is {…}', () => {
    delete process.env.AXIOM_GRADER_V3;
    expect(gradeV2('5, 2', '{2,5}').match).toBe(true);
    expect(gradeV2('-i, i', '{i,-i}').match).toBe(true);
    expect(gradeV2('\\lambda = 5 \\text{ and } \\lambda = 2', '{2,5}').match).toBe(true);
  });

  it('still requires the same members', () => {
    delete process.env.AXIOM_GRADER_V3;
    expect(gradeV2('5, 3', '{2,5}').match).toBe(false);
    expect(gradeV2('5', '{2,5}').match).toBe(false);
    expect(gradeV2('2, 5, 7', '{2,5}').match).toBe(false);
    expect(gradeV2('\\lambda = 5 \\text{ and } \\lambda = 3', '{2,5}').match).toBe(false);
  });
});

describe('gradeV2 — bare lists in the same order (normalized, default)', () => {
  it('matches member by member when the order is the same', () => {
    delete process.env.AXIOM_GRADER_V3;
    expect(gradeV2('45^\\circ,\\ 135^\\circ', '45^\\circ, 135^\\circ').match).toBe(true);
    expect(gradeV2('45, 135', '45^\\circ, 135^\\circ').match).toBe(true);
    expect(gradeV2('1, -2', '1,-2').match).toBe(true);
  });

  it('keeps order and members strict without a set ground', () => {
    delete process.env.AXIOM_GRADER_V3;
    expect(gradeV2('135^\\circ, 45^\\circ', '45^\\circ, 135^\\circ').match).toBe(false);
    expect(gradeV2('-2, 1', '1,-2').match).toBe(false);
    expect(gradeV2('1, -3', '1,-2').match).toBe(false);
    expect(gradeV2('1, -2, 3', '1,-2').match).toBe(false);
  });
});
