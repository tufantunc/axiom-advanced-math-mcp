/**
 * Answer forms that a plain string/number/set comparison cannot line up:
 * ordered vectors and matrices, equations, classification labels, and
 * implicit products such as `6xy^2`. Pure functions — the grader decides
 * what to do with what these return, and every leaf still goes through the
 * full grader, so none of these can turn a wrong value into a right one.
 */

import { extractBoxed } from './normalizer.js';

/** Strip outer `$…$` and take the last `\boxed{…}`, as normalize() does. */
export function answerBody(input: string): string {
  const s = input.trim().replace(/^\$+|\$+$/g, '').trim();
  return (extractBoxed(s) ?? s).trim();
}

const OPENERS = '([{';
const CLOSERS = ')]}';

/**
 * Positions of a character at bracket depth 0. Returns null when the brackets
 * do not balance. `\{` and `\}` count as brackets too, so a LaTeX set's commas
 * are not top-level.
 */
function topLevelPositions(s: string, target: string): number[] | null {
  const out: number[] = [];
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (OPENERS.includes(ch)) depth++;
    else if (CLOSERS.includes(ch)) {
      depth--;
      if (depth < 0) return null;
    } else if (depth === 0 && ch === target) out.push(i);
  }
  return depth === 0 ? out : null;
}

function splitAt(s: string, positions: number[]): string[] {
  const parts: string[] = [];
  let from = 0;
  for (const p of positions) {
    parts.push(s.slice(from, p));
    from = p + 1;
  }
  parts.push(s.slice(from));
  return parts.map((p) => p.trim());
}

// ─── Ordered vectors and matrices ────────────────────────────────────────

/** A leaf is an answer string (still LaTeX); a list is an ordered tuple. */
export type Structure = string | Structure[];

/** Spacing macros (`\,` `\;` `\:` `\!` `\ ` `\quad`), which also hide commas. */
function dropLatexSpacing(s: string): string {
  return s.replace(/\\(?:[,;:!]|q?quad\b)/g, ' ').replace(/\\ /g, ' ');
}

const MATRIX_ENV = /^\\begin\{([pbB]?matrix)\}([\s\S]*)\\end\{\1\}$/;

/**
 * Parse an ordered tuple or matrix: `(a, b, c)`, `[a, b, c]`,
 * `\langle a, b, c \rangle`, `[[a, b], [c, d]]`, or a `pmatrix`/`bmatrix`
 * environment. A single row or single column collapses to a flat tuple.
 * Braces are NOT a tuple delimiter — `{a, b}` is a set, graded elsewhere.
 * Returns null when the input is not a bracketed list of ≥ 2 members.
 */
export function parseTuple(input: string): Structure[] | null {
  const s = input.trim();

  const env = s.match(MATRIX_ENV);
  if (env) {
    const rows = env[2]
      .split(/\\\\/)
      .map((r) => r.trim())
      .filter((r) => r !== '')
      .map((r) => r.split('&').map((c) => c.trim()));
    if (rows.length === 0 || rows.some((r) => r.some((c) => c === ''))) return null;
    if (rows.some((r) => r.length !== rows[0].length)) return null;
    if (rows.length === 1) return rows[0].length >= 2 ? rows[0] : null;
    if (rows[0].length === 1) return rows.map((r) => r[0]);
    return rows;
  }

  const t = dropLatexSpacing(s)
    .replace(/\\left\s*|\\right\s*|\\big\s*|\\Big\s*/g, '')
    .replace(/\\langle(?![A-Za-z])|⟨/g, '(')
    .replace(/\\rangle(?![A-Za-z])|⟩/g, ')')
    .trim();
  const open = t[0];
  const close = t[t.length - 1];
  if (!((open === '(' && close === ')') || (open === '[' && close === ']'))) return null;
  const inner = t.slice(1, -1);
  // The outer pair must enclose the whole string: "(a)+(b)" is not a tuple.
  const commas = topLevelPositions(inner, ',');
  if (commas === null || commas.length === 0) return null;
  const members = splitAt(inner, commas);
  if (members.some((m) => m === '')) return null;
  return members.map((m) => parseTuple(m) ?? m);
}

/**
 * The ordered tuple a predicted answer states, read from its last top-level
 * `=` onward so `\nabla f = \langle 2x, 2y, 2z \rangle` and `M = (1, 2, 3)`
 * give the tuple.
 */
export function predictedTuple(input: string): Structure[] | null {
  const body = answerBody(input);
  const eqs = topLevelPositions(body, '=');
  const rhs = eqs && eqs.length > 0 ? body.slice(eqs[eqs.length - 1] + 1) : body;
  return parseTuple(rhs);
}

/**
 * A ground truth that is unambiguously an ordered tuple: a matrix (every
 * member a list), or a flat list of at least three members. A two-member
 * `[a, b]` or `(a, b)` is left alone — it is just as likely an interval.
 */
export function groundTuple(ground: string): Structure[] | null {
  const t = parseTuple(answerBody(ground));
  if (!t) return null;
  const isMatrix = t.every((m) => Array.isArray(m));
  return isMatrix || t.length >= 3 ? t : null;
}

/**
 * Pair up the leaves of two tuples of the same shape, in order. Returns null
 * when the shapes differ (length, or list against leaf at any position).
 */
export function alignTuples(p: Structure[], g: Structure[]): Array<[string, string]> | null {
  if (p.length !== g.length) return null;
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < g.length; i++) {
    const pi = p[i];
    const gi = g[i];
    if (Array.isArray(pi) !== Array.isArray(gi)) return null;
    if (Array.isArray(pi) && Array.isArray(gi)) {
      const inner = alignTuples(pi, gi);
      if (!inner) return null;
      pairs.push(...inner);
    } else {
      pairs.push([pi as string, gi as string]);
    }
  }
  return pairs;
}

// ─── Equations ───────────────────────────────────────────────────────────

export interface Equation {
  lhs: string;
  rhs: string;
}

/** Split `L = R` at its single top-level `=`. Null for none, a chain, or `<=`/`>=`/`!=`. */
export function splitEquation(input: string): Equation | null {
  const body = answerBody(input);
  const eqs = topLevelPositions(body, '=');
  if (!eqs || eqs.length !== 1) return null;
  const at = eqs[0];
  if (/[<>!]/.test(body[at - 1] ?? '')) return null;
  const lhs = body.slice(0, at).trim();
  const rhs = body.slice(at + 1).trim();
  return lhs && rhs ? { lhs, rhs } : null;
}

/** Identifiers (maximal letter runs) of an expression. */
function identifiers(s: string): Set<string> {
  return new Set(s.match(/[A-Za-z]+/g) ?? []);
}

/**
 * The right-hand side of `v = E` when `v` is a single letter that names the
 * quantity being asked for rather than one of the answer's own variables:
 * `z = 2x + 2y - 2` against `2*x+2*y-2`. Null when `v` is one of the
 * ground's own variables — then `v = E` is a relation, not a definition of `v`
 * (and an `E` equal to the ground would have to mention `v` itself).
 *
 * Callers must apply this only to an expression ground: against a bare
 * number, `x = 5` vs `5` stays a miss (golden corpus).
 */
export function loneVariableRHS(predicted: string, groundCanonical: string): string | null {
  const eq = splitEquation(predicted);
  if (!eq) return null;
  const v = eq.lhs.replace(/\\[,;:! ]/g, '').trim();
  if (!/^[A-Za-z]$/.test(v)) return null;
  if (identifiers(groundCanonical).has(v)) return null;
  return eq.rhs;
}

/** A nonzero rational constant as Giac prints it: `1`, `-1`, `2/3`, `-0.5`. */
export function isNonzeroConstant(giacOut: string): boolean {
  const t = giacOut.trim().replace(/\s+/g, '');
  if (!/^-?\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?$/.test(t)) return false;
  return !/^-?0+(?:\.0+)?(?:\/|$)/.test(t);
}

// ─── Implicit products ───────────────────────────────────────────────────

const KNOWN_NAMES = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'arcsin', 'arccos', 'arctan', 'asin', 'acos', 'atan',
  'sinh', 'cosh', 'tanh', 'ln', 'log', 'exp', 'sqrt', 'abs',
  'pi', 'inf', 'infty', 'infinity', 'undef',
]);

/**
 * Write `xy` as `x*y` when every letter of the run is a one-letter variable
 * of the ground truth: `6xy^2` → `6x*y^2` against `6*x*y^2`. Giac would read
 * `xy` as one name. A run that is a known function or constant, or that the
 * ground itself uses as a name, is left alone.
 */
export function splitImplicitProducts(canonical: string, groundCanonical: string): string {
  const groundNames = identifiers(groundCanonical);
  const singles = new Set([...groundNames].filter((n) => n.length === 1));
  if (singles.size === 0) return canonical;
  return canonical.replace(/[A-Za-z]{2,}/g, (run) => {
    if (KNOWN_NAMES.has(run) || groundNames.has(run)) return run;
    if (![...run].every((ch) => singles.has(ch))) return run;
    return [...run].join('*');
  });
}

// ─── Classification labels ───────────────────────────────────────────────

/**
 * Closed sets of mutually exclusive labels. A ground that is one of these
 * words is matched by a short answer that names it and names no rival.
 * Each entry: canonical label → the words that name it.
 */
const LABEL_GROUPS: Array<Record<string, string[]>> = [
  {
    minimum: ['minimum', 'min', 'minima'],
    maximum: ['maximum', 'max', 'maxima'],
    saddle: ['saddle'],
    neither: ['neither'],
    inconclusive: ['inconclusive', 'indeterminate', 'degenerate'],
  },
];

const NEGATIONS = new Set(['not', 'no', 'nor', 'neither', 'isnt', 'cannot', 'never', 'non']);

/** An answer longer than this is prose, not a label. */
const MAX_LABEL_WORDS = 12;

function labelWords(input: string): string[] {
  const body = answerBody(input)
    .replace(/\\(?:text|mathrm|textbf|mathbf|operatorname)\s*\{([^{}]*)\}/g, ' $1 ')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[’']/g, '');
  return (body.match(/[A-Za-z]+/g) ?? []).map((w) => w.toLowerCase());
}

/**
 * True/false when the ground is a known classification label; null when it
 * is not (the caller then grades as usual). `\text{saddle point}` and
 * `\text{The critical point }(0,0)\text{ is a minimum}` match; `not a saddle
 * point`, `maximum`, and `a minimum or a saddle` do not.
 */
export function matchLabel(predicted: string, ground: string): boolean | null {
  const g = answerBody(ground).toLowerCase();
  const group = LABEL_GROUPS.find((grp) => Object.prototype.hasOwnProperty.call(grp, g));
  if (!group) return null;

  const words = labelWords(predicted);
  if (words.length === 0 || words.length > MAX_LABEL_WORDS) return false;
  const named = new Set<string>();
  for (const [label, forms] of Object.entries(group)) {
    if (words.some((w) => forms.includes(w))) named.add(label);
  }
  if (named.size !== 1 || !named.has(g)) return false;
  const ownForms = group[g];
  return !words.some((w) => NEGATIONS.has(w) && !ownForms.includes(w));
}
