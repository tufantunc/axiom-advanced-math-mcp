import { normalize } from './normalizer.js';
import type { AnswerKind } from './normalizer.js';
import { extractRHS } from './extract-rhs.js';
import { generateCandidates } from './candidates.js';
import { bareCommaList } from './bare-list.js';
import {
  alignTuples,
  groundTuple,
  isNonzeroConstant,
  loneVariableRHS,
  matchLabel,
  predictedTuple,
  splitEquation,
  splitImplicitProducts,
} from './answer-forms.js';

export interface GradeResultV2 {
  match: boolean;
  reason: string;
  kind: AnswerKind;
  method:
    | 'exact'
    | 'normalized'
    | 'numeric'
    | 'set'
    | 'interval'
    | 'conditional'
    | 'symbolic'
    | 'none'
    | 'equation-rhs-match'
    | 'tuple'
    | 'label'
    | 'equation';
}

const NUMERIC_TOLERANCE = 1e-6;

export interface GradeOptions {
  /** Optional Giac evaluator. Returns null if Giac timed out or errored.
   *  When absent, symbolic equivalence is skipped. */
  giacEval?: (expr: string) => Promise<string | null>;
  /** Internal: skip the residue-candidate stage on recursive grader calls to avoid loops. */
  _skipCandidates?: boolean;
}

/** Split a comma-separated list at top level (depth 0). */
function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && ch === sep) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts.map((p) => p.trim());
}

/** Extract set members from "{a, b, c}". Returns null if input is not a brace-enclosed set. */
function setMembers(s: string): string[] | null {
  const trimmed = s.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  const inner = trimmed.slice(1, -1);
  return splitTopLevel(inner, ',');
}

interface Interval {
  lo: string;
  hi: string;
  loOpen: boolean;
  hiOpen: boolean;
}

/** Parse "[a, b]", "(a, b]", "[a, ∞)" → Interval. Null if not parseable. */
function parseInterval(s: string): Interval | null {
  const m = s.match(/^([(\[])\s*(.+?)\s*,\s*(.+?)\s*([)\]])$/);
  if (!m) return null;
  return { lo: m[2], hi: m[3], loOpen: m[1] === '(', hiOpen: m[4] === ')' };
}

/** Convert a conditional like "x >= a" or "x > a" or "x <= a" into an Interval. */
function conditionalToInterval(s: string): Interval | null {
  const ge = s.match(/^[a-zA-Z]\s*>=\s*(.+)$/);
  if (ge) return { lo: ge[1].trim(), hi: 'inf', loOpen: false, hiOpen: true };
  const gt = s.match(/^[a-zA-Z]\s*>\s*(.+)$/);
  if (gt) return { lo: gt[1].trim(), hi: 'inf', loOpen: true, hiOpen: true };
  const le = s.match(/^[a-zA-Z]\s*<=\s*(.+)$/);
  if (le) return { lo: '-inf', hi: le[1].trim(), loOpen: true, hiOpen: false };
  const lt = s.match(/^[a-zA-Z]\s*<\s*(.+)$/);
  if (lt) return { lo: '-inf', hi: lt[1].trim(), loOpen: true, hiOpen: true };
  return null;
}

/** Convert "x = a or x = b" → ['a','b']. Null if not in this form. */
function conditionalToSet(s: string): string[] | null {
  const parts = s.split(/\s+or\s+/i);
  if (parts.length < 2) return null;
  const out: string[] = [];
  for (const p of parts) {
    const m = p.match(/^[a-zA-Z]\s*=\s*(.+)$/);
    if (!m) return null;
    out.push(m[1].trim());
  }
  return out;
}

/** Normalize an interval bound — converts ∞/infty/inf variants and runs full normalize(). */
function normalizeBound(s: string): string {
  return stripRedundantParens(normalize(s).canonical)
    .replace(/\binfty\b/gi, 'inf')
    .replace(/\binfinity\b/gi, 'inf');
}

/**
 * Collapse redundant parens around atomic tokens, e.g. `(82)` → `82`.
 * Also strips parens around simple power expressions like `(x^3)` → `x^3`.
 * Skips function-call parens by requiring the preceding character to NOT be
 * a letter/digit/underscore: `sqrt(2)` is left alone because `t` precedes `(`.
 */
function stripRedundantParens(s: string): string {
  // Repeatedly strip parens around an atomic alphanumeric token when the
  // opening paren is at start-of-string or preceded by a non-identifier char.
  let prev: string;
  let cur = s;
  do {
    prev = cur;
    // Strip parens around plain alphanumeric atoms: (82), (x), (abc)
    cur = cur.replace(/(^|[^A-Za-z0-9_])\(([A-Za-z0-9_.]+)\)/g, '$1$2');
    // Strip parens around simple power expressions: (x^3), (x^10), (ab^2)
    cur = cur.replace(/(^|[^A-Za-z0-9_])\(([A-Za-z][A-Za-z0-9_]*\^[0-9]+)\)/g, '$1$2');
  } while (cur !== prev);
  return cur;
}

export function gradeV2(
  predicted: string,
  ground: string,
  opts: GradeOptions = {}
): GradeResultV2 {
  if (predicted.trim() === ground.trim()) {
    return finish(true, 'exact-string-match', 'scalar', 'exact');
  }

  const p = normalize(predicted);
  const g = normalize(ground);

  // Stage 2: normalized string (with redundant-parens fold)
  const pCanon = stripRedundantParens(p.canonical);
  const gCanon = stripRedundantParens(g.canonical);
  if (pCanon && pCanon === gCanon) {
    return finish(true, 'normalized-string-match', g.kind, 'normalized');
  }

  // Stage 3: numeric tolerance
  if (p.decimal !== null && g.decimal !== null) {
    if (Math.abs(p.decimal - g.decimal) <= NUMERIC_TOLERANCE) {
      return finish(true, 'numeric-tolerance-match', g.kind, 'numeric');
    }
    // Fall through — set/interval matching may still apply.
  }

  // Stage 4: set match (order-insensitive)
  // Note: plain {a,b} has braces stripped by normalize; detect from canonical OR original input.
  // Also, conditionalToSet must be called on the raw input (whitespace preserved) because
  // the canonical collapses all whitespace, eating the spaces around "or".
  const pSetRaw = extractSetFromInput(predicted);
  const gSetRaw = extractSetFromInput(ground);
  // A bare comma list is read as unordered only when the ground is written as a
  // set (`{2,5}`): elsewhere `1, 2` may be an ordered answer. AXIOM_GRADER_V3=1
  // (`--features=grader-v3`) lifts that guard on both sides.
  const v3 = process.env.AXIOM_GRADER_V3 === '1';
  const pSet = pSetRaw
    ?? setMembers(p.canonical)
    ?? conditionalToSet(predicted.trim())
    ?? (v3 || gSetRaw !== null ? bareCommaList(predicted.trim()) : null);
  const gSet = gSetRaw
    ?? setMembers(g.canonical)
    ?? conditionalToSet(ground.trim())
    ?? (v3 ? bareCommaList(ground.trim()) : null);
  if (pSet && gSet && pSet.length === gSet.length) {
    // `\frac{2}{3}` normalizes to `(2)/(3)`; fold the parens so it meets `2/3`.
    const pn = pSet.map((m) => stripRedundantParens(normalize(m).canonical)).sort();
    const gn = gSet.map((m) => stripRedundantParens(normalize(m).canonical)).sort();
    if (pn.every((v, i) => v === gn[i])) {
      return finish(true, 'set-equal', 'set', 'set');
    }
  }

  // Stage 4b: ordered tuple / matrix, element by element
  const tuplePairs = tupleLeafPairs(predicted, ground);
  if (tuplePairs && tuplePairs.every(([pl, gl]) => gradeV2(pl, gl, opts).match)) {
    return finish(true, 'tuple-equal', 'expression', 'tuple');
  }

  // Stage 4c: classification label ("saddle point" names the label "saddle")
  const label = matchLabel(predicted, ground);
  if (label !== null) {
    return label
      ? finish(true, 'label-match', g.kind, 'label')
      : finish(false, 'label-mismatch', g.kind, 'none');
  }

  // Stage 4d: "z = E" names the asked quantity; grade E against an expression ground
  const rhs = g.kind === 'expression' ? loneVariableRHS(predicted, g.canonical) : null;
  if (rhs !== null && gradeV2(rhs, ground, opts).match) {
    return finish(true, 'lone-variable-rhs', g.kind, 'equation');
  }

  // Stage 5: interval match (incl. conditional → interval lift)
  const pI = parseInterval(p.canonical) ?? conditionalToInterval(p.canonical);
  const gI = parseInterval(g.canonical) ?? conditionalToInterval(g.canonical);
  if (pI && gI) {
    if (
      normalizeBound(pI.lo) === normalizeBound(gI.lo) &&
      normalizeBound(pI.hi) === normalizeBound(gI.hi) &&
      pI.loOpen === gI.loOpen &&
      pI.hiOpen === gI.hiOpen
    ) {
      return finish(true, 'interval-equal', 'interval', 'interval');
    }
  }

  return candidateMatch(predicted, ground, opts) ?? finish(false, 'no-match', g.kind, 'none');
}

/**
 * Residue-candidate stage, tried only after every direct stage failed:
 * re-grade sound rewrites of the predicted answer (`+ C`, `y = …`, `λ = …`
 * labels, `O(x^n)` tails, `ln|x|`, a trailing `x ≠ 1`), and the ground's own
 * right-hand side when it is written as an equation. Each candidate is graded
 * against the unchanged ground, so a rewrite only drops notation and never
 * turns a wrong value right. Skipped on recursive calls.
 */
function candidateMatch(
  predicted: string,
  ground: string,
  opts: GradeOptions
): GradeResultV2 | null {
  if (opts._skipCandidates) return null;
  const innerOpts: GradeOptions = { ...opts, _skipCandidates: true };
  for (const cand of generateCandidates(predicted, ground).slice(1)) {
    const r = gradeV2(cand.value, ground, innerOpts);
    if (r.match) {
      return cand.viaEquationRHS
        ? { ...r, method: 'equation-rhs-match' as GradeResultV2['method'] }
        : r;
    }
  }
  const gRHS = extractRHS(ground);
  if (gRHS !== null) {
    const r = gradeV2(predicted, gRHS, innerOpts);
    if (r.match) {
      return { ...r, method: 'equation-rhs-match' as GradeResultV2['method'] };
    }
  }
  return null;
}

/**
 * Leaf pairs of an ordered tuple or matrix answer, in order, or null when the
 * ground is not one or the predicted answer has another shape.
 */
function tupleLeafPairs(predicted: string, ground: string): Array<[string, string]> | null {
  const g = groundTuple(ground);
  if (!g) return null;
  // A bare list (`1, -2, 1/3, 4`, e.g. after `x_1 = …` labels are dropped)
  // stands for a flat tuple, in the same order; groundTuple already requires
  // at least three members, so a two-member interval is never read this way.
  const flat = g.every((m) => !Array.isArray(m)) ? bareCommaList(predicted.trim()) : null;
  const p = predictedTuple(predicted) ?? flat;
  return p ? alignTuples(p, g) : null;
}

/**
 * Detect a brace-enclosed set from the raw (pre-normalize) input string.
 * Handles both plain `{a, b}` and LaTeX `\{a, b\}`.
 * Returns members array or null if input is not a set.
 */
function extractSetFromInput(input: string): string[] | null {
  const s = input.trim();
  // LaTeX: \{...\}
  const latexMatch = s.match(/^\\\{(.+)\\\}$/);
  if (latexMatch) {
    return splitTopLevel(latexMatch[1], ',');
  }
  // Plain: {...}
  const plainMatch = s.match(/^\{(.+)\}$/);
  if (plainMatch) {
    return splitTopLevel(plainMatch[1], ',');
  }
  return null;
}

function finish(
  match: boolean,
  reason: string,
  kind: AnswerKind,
  method: GradeResultV2['method']
): GradeResultV2 {
  return { match, reason, kind, method };
}

/**
 * Async variant: same as gradeV2 but adds a symbolic-equivalence stage via
 * Giac when an evaluator is provided. The symbolic attempt runs over the full
 * candidate list — residue/RHS-transformed candidates reach simplify((p)-(g))
 * too, not just the raw string.
 */
export async function gradeV2Async(
  predicted: string,
  ground: string,
  opts: GradeOptions = {}
): Promise<GradeResultV2> {
  const sync = gradeV2(predicted, ground, opts);
  if (sync.match) return sync;

  if (!opts.giacEval) return sync;

  const tuplePairs = tupleLeafPairs(predicted, ground);
  if (tuplePairs) {
    for (const [pl, gl] of tuplePairs) {
      if (!(await gradeV2Async(pl, gl, opts)).match) return sync;
    }
    return finish(true, 'tuple-equal', 'expression', 'tuple');
  }

  const g = normalize(ground);
  if (!g.canonical) return sync;
  if (g.kind === 'set' || g.kind === 'interval') return sync;

  if (g.kind === 'expression') {
    const rhs = loneVariableRHS(predicted, g.canonical);
    if (rhs !== null && (await gradeV2Async(rhs, ground, opts)).match) {
      return finish(true, 'lone-variable-rhs', g.kind, 'equation');
    }
  }

  if (await equationsEquivalent(predicted, ground, opts.giacEval)) {
    return finish(true, 'equation-equivalent', g.kind, 'equation');
  }

  const candidates = !opts._skipCandidates
    ? generateCandidates(predicted, ground)
    : [{ value: predicted, viaEquationRHS: false }];

  for (const cand of candidates) {
    const p = normalize(cand.value);
    if (!p.canonical) continue;
    if (p.kind === 'scalar' && g.kind === 'scalar') continue;
    if (p.kind === 'set' || p.kind === 'interval') continue;

    // `6xy^2` reaches Giac as `6x*y^2`, not as 6 times a name `xy`.
    const forms = new Set([p.canonical, splitImplicitProducts(p.canonical, g.canonical)]);
    for (const form of forms) {
      const result = await tryGiac(opts.giacEval, `simplify((${form}) - (${g.canonical}))`);
      if (result === null) continue;
      const trimmed = result.trim().replace(/\s+/g, '');
      if (trimmed === '0' || trimmed === '0.0') {
        return finish(true, 'symbolic-equivalence', g.kind, 'symbolic');
      }
    }
  }
  return sync;
}

async function tryGiac(
  giacEval: (expr: string) => Promise<string | null>,
  expr: string
): Promise<string | null> {
  try {
    return await giacEval(expr);
  } catch {
    return null;
  }
}

/**
 * Two equations `L1 = R1` and `L2 = R2` state the same thing when
 * (L1 - R1) / (L2 - R2) simplifies to a nonzero constant: `2x + 2y - z = 2`
 * and `z = 2x + 2y - 2` give -1, `2z = 0` and `z = 0` give 2. A ratio that
 * keeps a variable (`x = 1` vs `x^2 = 1`) or is 0 is not the same equation.
 */
async function equationsEquivalent(
  predicted: string,
  ground: string,
  giacEval: (expr: string) => Promise<string | null>
): Promise<boolean> {
  const ge = splitEquation(ground);
  const pe = splitEquation(predicted);
  if (!ge || !pe) return false;
  const gl = normalize(ge.lhs).canonical;
  const gr = normalize(ge.rhs).canonical;
  if (!gl || !gr) return false;
  const gAll = `${gl}=${gr}`;
  const pl = splitImplicitProducts(normalize(pe.lhs).canonical, gAll);
  const pr = splitImplicitProducts(normalize(pe.rhs).canonical, gAll);
  if (!pl || !pr) return false;
  const result = await tryGiac(giacEval, `simplify(((${pl})-(${pr}))/((${gl})-(${gr})))`);
  return result !== null && isNonzeroConstant(result);
}
