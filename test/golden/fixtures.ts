/**
 * Golden corpus seeded from observed benchmark regressions.
 * Each new tool-level or grader-level regression must be added here
 * before the corresponding fix is merged.
 */

export interface GraderCase {
  description: string;
  ground: string;
  candidate: string; // what the model produced (or what we want grader to accept)
  shouldMatch: boolean;
  /** Optional. If set, also asserts the grader's method enum matches. */
  expectedMethod?: 'exact' | 'normalized' | 'numeric' | 'set' | 'interval' | 'conditional' | 'symbolic' | 'none';
}

export const GRADER_CASES: GraderCase[] = [
  {
    description: 'fraction LaTeX vs plain (regression #45 from 2026-04-08)',
    ground: '-\\frac{82}{27}',
    candidate: '-82/27',
    shouldMatch: true,
    expectedMethod: 'normalized',
  },
  {
    description: 'integer vs fraction (regression #28 CAS — 16/3 was extracted as 8)',
    ground: '16/3',
    candidate: '16/3',
    shouldMatch: true,
    expectedMethod: 'exact',
  },
  {
    description: 'set order-insensitive (regression observed in MATH L5)',
    ground: '\\{1, 2, 3\\}',
    candidate: '\\{3, 1, 2\\}',
    shouldMatch: true,
    expectedMethod: 'set',
  },
  {
    description: 'interval vs conditional (regression #3 MATH L5 — x>=11/2)',
    ground: '\\frac{11}{2}',
    candidate: 'x = 11/2',
    shouldMatch: false,
  },
  {
    description: 'conditional vs interval — half-line (regression observed in MATH L5)',
    ground: '[\\frac{11}{2}, \\infty)',
    candidate: 'x >= 11/2',
    shouldMatch: true,
    expectedMethod: 'interval',
  },
  {
    description: 'symbolic equivalence — derivative product rule (regression #2 CAS-style)',
    ground: '2*x*sin(x)+x^2*cos(x)',
    candidate: 'cos(x)*x^2+sin(x)*2*x',
    shouldMatch: true,
    expectedMethod: 'symbolic',
  },
  {
    description: 'equation-form RHS extraction (regression #56 CAS taylor sin)',
    ground: 'x-x^3/6+x^5/120',
    candidate: '\\sin(x) = x - \\frac{x^3}{6} + \\frac{x^5}{120}',
    shouldMatch: true,
  },
  {
    description: 'bare comma-list set match (regression #49 CAS eigenvals)',
    ground: 'i,-i',
    candidate: '-i,i',
    shouldMatch: true,
  },
  {
    description: 'bare comma-list with sqrt members',
    ground: 'sqrt(2),-sqrt(2)',
    candidate: '-sqrt(2),sqrt(2)',
    shouldMatch: true,
  },
  {
    description: 'unicode √ in candidate (regression CAS #6 atan derivative)',
    ground: '-x/sqrt(1-x^2)',
    candidate: '-x/√(1-x^2)',
    shouldMatch: true,
  },
  {
    description: 'equation-RHS rejects bare variable assignment "x = 5" vs "5"',
    ground: '5',
    candidate: 'x = 5',
    shouldMatch: false,
  },
  {
    description: 'tuple vs bracket list (multivar #23 midpoint, 2026-11-27)',
    ground: '[1, 2, 3]',
    candidate: '(1, 2, 3)',
    shouldMatch: true,
  },
  {
    description: 'tuple with LaTeX spacing (multivar #26 cross product, 2026-11-27)',
    ground: '[0, 0, 1]',
    candidate: '(0,\\, 0,\\, 1)',
    shouldMatch: true,
  },
  {
    description: 'tuple order matters — a permutation is a different vector',
    ground: '[1, 2, 3]',
    candidate: '(3, 2, 1)',
    shouldMatch: false,
  },
  {
    description: 'pmatrix vs nested list (multivar #4 Hessian, 2026-11-27)',
    ground: '[[2,1],[1,2]]',
    candidate: '\\begin{pmatrix} 2 & 1 \\\\ 1 & 2 \\end{pmatrix}',
    shouldMatch: true,
  },
  {
    description: 'degree mark (multivar #30 angle, 2026-11-27)',
    ground: '45',
    candidate: '45^\\circ',
    shouldMatch: true,
  },
  {
    description: 'label named in a short phrase (multivar #15 saddle, 2026-11-27)',
    ground: 'saddle',
    candidate: '\\text{saddle point}',
    shouldMatch: true,
  },
  {
    description: 'negated label stays a miss',
    ground: 'saddle',
    candidate: '\\text{not a saddle point}',
    shouldMatch: false,
  },
  {
    description: 'plane equation up to a nonzero factor (multivar #31 plane)',
    ground: 'z = 0',
    candidate: '2z = 0',
    shouldMatch: true,
  },
];

export interface ToolCase {
  description: string;
  giacInput: string;
  expectedContains: string[];
}

export const TOOL_CASES: ToolCase[] = [
  {
    description: '|5x-1|=|3x+2| should give two solutions (regression MATH L5 #1)',
    giacInput: 'solve(abs(5*x - 1) = abs(3*x + 2), x)',
    expectedContains: ['-1/8', '3/2'],
  },
  {
    description: 'derivative of x^3 (regression CAS-style)',
    giacInput: 'diff(x^3, x)',
    expectedContains: ['3*x^2'],
  },
  {
    description: 'definite integral of sqrt(x) on [0, 4] (regression CAS #28)',
    giacInput: 'int(sqrt(x), x, 0, 4)',
    expectedContains: ['16/3'],
  },
  {
    description: 'remainder polynomial division (regression MATH L4 #45)',
    giacInput: 'rem(3*y^4 - 4*y^3 + 5*y^2 - 13*y + 4, 3*y - 2, y)',
    expectedContains: ['-82/27'],
  },
];

