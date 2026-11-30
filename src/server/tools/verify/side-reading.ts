import { giacEngine } from '../../giac/index.js';
import { calculusOutcome, type CalculusOutcome } from '../calculus.js';
import { extractDiff, extractIntegrate, extractTaylor } from '../compute/extractors.js';
import { definiteIntegralRefusal } from '../definite-integral.js';
import { readableBack } from '../giac-eval.js';
import { seriesRemainderOrders, stripOrderTerm } from '../output-cleanup.js';
import { inBandFailure } from '../response-formatter.js';
import { DEFAULT_TAYLOR_ORDER, shortfallReason } from '../taylor-answer.js';
import { NAME_CHAR_PATTERN } from '../unicode-normalize.js';
import type { VerifyResult } from './index.js';

/**
 * One side of an identity claim as verify reads it, before either strategy
 * runs: through compute for a series or derivative call, through the engine
 * otherwise, and refused, unread or undefined where it cannot be checked.
 */

/**
 * Giac's undefined marker, wherever it appears in output: bare (`undef`),
 * applied to what produced it (`undef(x)`), or inside a list (`[undef,x]`).
 * Matched on word boundaries because Giac echoes identifiers that merely
 * contain the letters verbatim (`undefx + 1` evaluates to `undefx + 1`,
 * `my_undef*2` to `my_undef*2`), and those must not be refused.
 */
export function containsUndefinedMarker(giacOutput: string): boolean {
  return /\bundef\b/.test(giacOutput);
}

/**
 * The UNKNOWN verdict for a claim whose notation Giac read as undefined.
 * Not FALSE: nothing was compared, and calling it a refutation would tell a
 * script the mathematics failed when the notation was never understood.
 */
export function undefinedReadingResult(whatReadsUndefined: string): VerifyResult {
  return {
    verified: false,
    evaluated: false,
    confidence: 'low',
    explanation:
      `Could not check the claim: Giac read ${whatReadsUndefined} as its ` +
      `undefined marker (undef) — the notation was not understood.`,
    checks_performed: ['undefined_reading'],
  };
}

/**
 * One side of an identity claim: read, and handed to the strategies as `expr`
 * (the side itself, or its polynomial part when a series remainder was
 * stripped), or a reason it cannot be checked. One kind per side, because the
 * reasons exclude each other.
 */
export type SideReading =
  | { kind: 'read'; expr: string }
  /** Giac's own reading of this side carries its undefined marker. */
  | { kind: 'undefined'; expr: string }
  /** The reading never came back — the engine errored or answered nothing. */
  | { kind: 'unreadable'; expr: string }
  /** The side is a computation compute refuses; `reason` says why. */
  | { kind: 'refused'; expr: string; reason: string; check: string };

/**
 * The calls verify reads through compute, named as compute's router names
 * them: case-insensitive, with at most one space before the parenthesis.
 */
const SERIES_CALL = /^\s*(?:taylor|series)\s?\(/i;
const INTEGRAL_CALL = /^\s*(?:integrate|int)\s*\(/;
/** taylor or series applied anywhere in a side — not `my_taylor(`, a name of its own. */
const SERIES_APPLIED = new RegExp(`(?<!${NAME_CHAR_PATTERN})(?:taylor|series)\\s*\\(`, 'iu');
/**
 * A derivative call applied anywhere in a side, under every name compute's
 * router reads as one — not `my_diff(`, a name of its own. Any spacing before
 * the parenthesis, since the engine reads `diff  (x^2, x)` as the call too.
 */
const DERIVATIVE_APPLIED = new RegExp(
  `(?<!${NAME_CHAR_PATTERN})(?:diff|differentiate|derivative)\\s*\\(`,
  'giu'
);

/**
 * The most derivative calls one side may hold. Each is read through compute,
 * whose cost probes run on the engine, so the count bounds what one side can
 * ask of the worker. The 3×3 Hessian determinant written out holds 18.
 */
export const MAX_SIDE_DERIVATIVES = 32;

/**
 * `side` without the parentheses that enclose all of it: `((taylor(f,x,0,3)))`
 * is the call alone. One pass: the layers stripped are the fewest the
 * interior's depth ever falls to, so `(a)+(b)` keeps its own.
 */
export function unwrapSide(side: string): string {
  const text = side.trim();
  let layers = 0;
  while (text[layers] === '(' && text.at(-1 - layers) === ')') layers++;
  let depth = 0;
  for (let i = 0; i < text.length - layers && layers > 0; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    if (i >= layers) layers = Math.min(layers, depth);
  }
  return layers > 0 ? text.slice(layers, text.length - layers) : text;
}

/** The index of the parenthesis closing the one at `open`, or -1. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Why a side's reading is not the computation it names, judged by the rules
 * compute applies to the same call, or undefined. Only a side that is exactly
 * one call, read the way compute and Giac both read it: verify certified
 * `integrate(1/(x-1),x,0,2) = 0` — Giac's principal value — which compute
 * refuses.
 */
async function sideComputationRefusal(
  side: string,
  reading: string
): Promise<{ reason: string; check: string } | undefined> {
  if (INTEGRAL_CALL.test(side)) {
    const { args } = extractIntegrate(side);
    if (args.argument_refusal === undefined && args.lower_bound !== undefined) {
      const reason = await definiteIntegralRefusal(args, reading);
      if (reason !== undefined) return { reason, check: 'divergent_integral' };
    }
  }
  // A remainder with no series call to read it through — `order_size(3)`,
  // typed as it is — is O(1) when its order is 0: it says nothing about the
  // function, and the difference simplified to that remainder alone, which
  // the symbolic check takes for zero. Every taylor or series call is read
  // through compute above; this is what remains.
  if (seriesRemainderOrders(reading).includes(0)) {
    return { reason: shortfallReason(0, DEFAULT_TAYLOR_ORDER), check: 'broken_series' };
  }
  return undefined;
}

/** A side that cannot be checked, or the side's text to read on. */
type Rewrite = { text: string } | { unchecked: SideReading };

/**
 * One derivative call read exactly as compute reads it, and the command
 * compute evaluated for it, or why the side cannot be checked.
 *
 * Through compute's own calculus path, so the two surfaces share one reading
 * and one set of checks. A derivative compute refuses as too large,
 * `diff(exp(sin(x*y))*cos(x+y)/(1+x^2+y^2), x, 15)`, trapped the worker when
 * verify handed it to the engine as written. And the side is checked on
 * compute's command, not the caller's call: compute reads `derivative(x^2, x)`
 * and `diff(f, x$2)`, and the engine reads neither as compute does —
 * `derivative(x^2,x) = 2*x` was refuted, `derivative` being no command of
 * Giac's.
 */
async function derivativeCommand(side: string, call: string): Promise<Rewrite> {
  const check = 'derivative_computation';
  let outcome: CalculusOutcome;
  try {
    outcome = await calculusOutcome(extractDiff(call).args);
  } catch {
    // The engine failed — a timeout, a trap, a lost channel — which says
    // nothing about the call, so the side is unread, not refused.
    return { unchecked: { kind: 'unreadable', expr: side } };
  }
  if (outcome.isError) {
    const reason = inBandFailure(outcome.content.map((c) => c.text));
    return {
      unchecked: { kind: 'refused', expr: side, reason: reason ?? 'compute refuses it', check },
    };
  }
  const result = 'result' in outcome ? outcome.result.trim() : '';
  const command = 'command' in outcome ? outcome.command : undefined;
  if (!result || !command) return { unchecked: { kind: 'unreadable', expr: side } };
  if (containsUndefinedMarker(result)) return { unchecked: { kind: 'undefined', expr: side } };
  return { text: command };
}

/**
 * `text` with every derivative call in it replaced by compute's command for
 * it, innermost first, so compute reads each call with the calls inside it
 * already its own. A call compute refuses leaves the side unchecked: the
 * engine would compute it unbounded — `1 + diff(f, x, 15)` reached it without
 * compute's checks, which read only a side that is a single call — and an
 * identity on it may have no reading compute gives.
 */
async function readDerivativeCalls(
  side: string,
  text: string,
  seen: { calls: number }
): Promise<Rewrite> {
  const pattern = new RegExp(DERIVATIVE_APPLIED.source, DERIVATIVE_APPLIED.flags);
  let out = '';
  let at = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const open = match.index + match[0].length - 1;
    const close = closingParen(text, open);
    // Refused, not left to the engine: Giac closes what the text leaves open
    // and computes the call (`diff(x^3,x,2` is 6*x), so an unclosed call on
    // the right of `0 = 1+diff(f, x, 15` would reach it unbounded.
    if (close === -1) {
      return {
        unchecked: {
          kind: 'refused',
          expr: side,
          reason: `its call ${match[0]}…) never closes`,
          check: 'derivative_computation',
        },
      };
    }
    const inner = await readDerivativeCalls(side, text.slice(open + 1, close), seen);
    if ('unchecked' in inner) return inner;
    if (++seen.calls > MAX_SIDE_DERIVATIVES) {
      return {
        unchecked: {
          kind: 'refused',
          expr: side,
          reason:
            `it holds more than ${MAX_SIDE_DERIVATIVES} derivative calls, more than ` +
            'one side is checked with',
          check: 'derivative_computation',
        },
      };
    }
    const call = await derivativeCommand(side, `${match[0]}${inner.text})`);
    if ('unchecked' in call) return call;
    out += text.slice(at, match.index) + call.text;
    at = close + 1;
    pattern.lastIndex = at;
  }
  return { text: out + text.slice(at) };
}

/**
 * A side that is one series call, read exactly as compute reads it, or
 * undefined for a side that is not one.
 *
 * Giac reads `taylor(f, x, a, n)` as the expansion to order a at the point n,
 * where compute reads the point a and the order n: `taylor(exp(x),x,1,2) =
 * exp(1)+exp(1)*(x-1)+exp(1)/2*(x-1)^2` was refuted although compute answers
 * exactly that, and `taylor(x+x^4*exp(1/x),x=0,3) = x` verified TRUE although
 * compute refuses the series.
 *
 * A series side is checked as compute's answer, not the call: the strategies
 * re-evaluate their text, which would read the call Giac's way again.
 *
 * A series inside a larger expression is refused: verify checks one only as
 * the whole side, where it can read it as compute does.
 */
async function seriesSideReading(side: string, text: string): Promise<SideReading | undefined> {
  const call = unwrapSide(text);
  if (!SERIES_CALL.test(call)) {
    if (!SERIES_APPLIED.test(text)) return undefined;
    return {
      kind: 'refused',
      expr: side,
      reason:
        'it holds a taylor or series call inside a larger expression, and verify checks a ' +
        'series only as the whole side — write it alone on one side of the claim',
      check: 'series_computation',
    };
  }
  const check = 'series_computation';
  let outcome: CalculusOutcome;
  try {
    outcome = await calculusOutcome(extractTaylor(call).args);
  } catch {
    return { kind: 'unreadable', expr: side };
  }
  if (outcome.isError) {
    const reason = inBandFailure(outcome.content.map((c) => c.text));
    return { kind: 'refused', expr: side, reason: reason ?? 'compute refuses it', check };
  }
  const result = 'result' in outcome ? outcome.result.trim() : '';
  if (!result) return { kind: 'unreadable', expr: side };
  if (containsUndefinedMarker(result)) return { kind: 'undefined', expr: side };
  const reading = stripOrderTerm(result);
  // The strategies hand the reading back to the engine, whose parser traps on
  // a long one; a series to order 100 can run to half a million characters.
  if (!readableBack(reading)) {
    return {
      kind: 'refused',
      expr: side,
      reason:
        `compute's answer for it has ${reading.length} characters, more than can be ` +
        'checked — compare a lower order',
      check,
    };
  }
  return { kind: 'read', expr: `(${reading})` };
}

/**
 * Pre-normalize one side of an identity claim: when it evaluates to a series
 * result carrying an order_size remainder, substitute the bare polynomial.
 * An evaluation problem marks the side unreadable rather than silently
 * proceeding on it.
 */
export async function normalizeSide(side: string): Promise<SideReading> {
  // Every derivative call first, so a series call is read with the
  // derivatives inside it bounded, and the engine sees none compute did not.
  const rewritten = await readDerivativeCalls(side, side, { calls: 0 });
  if ('unchecked' in rewritten) return rewritten.unchecked;
  const text = rewritten.text;
  const series = await seriesSideReading(side, text);
  if (series !== undefined) return series;
  let r: string | undefined;
  try {
    r = await giacEngine.evaluate(text);
  } catch {
    // A side the engine could not read cannot be checked — and letting the
    // strategies run on it lets a transient failure (worker crash, IPC loss,
    // timeout) fabricate a verdict out of notation that was never read.
    return { kind: 'unreadable', expr: side };
  }
  // An empty answer is not a clean reading; the worker resolved nothing.
  if (!r) return { kind: 'unreadable', expr: side };
  // A side whose reading carries the undefined marker was not understood,
  // not evaluated: Giac answers `(f^(+))(x)` with `undef(x)` instead of an
  // error. Refused here, before either strategy runs, because two
  // identical undefined readings AGREE — the symbolic difference is 0 and
  // every sampled point substitutes to 0 — and would certify the claim.
  if (containsUndefinedMarker(r)) return { kind: 'undefined', expr: side };
  const refused = await sideComputationRefusal(text, r);
  if (refused) return { kind: 'refused', expr: side, ...refused };
  if (r.includes('order_size')) {
    const stripped = stripOrderTerm(r);
    if (stripped && stripped !== r) return { kind: 'read', expr: `(${stripped})` };
  }
  return { kind: 'read', expr: text };
}

/**
 * The verdict for a claim with a side that cannot be checked, or undefined
 * when both were read. Undefined readings first, then unreadable ones, then
 * refused computations: the order the checks were added in, kept so a claim
 * with two such sides keeps the verdict it had.
 */
export function uncheckedSideResult(lhs: SideReading, rhs: SideReading): VerifyResult | undefined {
  const claim = `${lhs.expr} = ${rhs.expr}`;
  // Before either strategy runs: symbolic would simplify two identical
  // undefined readings to 0 and numeric would sample them to 0, so neither
  // may see a claim whose side reads undefined.
  if (lhs.kind === 'undefined' || rhs.kind === 'undefined') {
    return undefinedReadingResult(`a side of ${claim}`);
  }
  // A reading that never came back gets the same verdict class: nothing was
  // read, so nothing can be checked. Proceeding instead would let a
  // transient engine failure silently disable the guard above — the numeric
  // strategy substitutes through the unread side and can report a
  // refutation of notation that was never read.
  if (lhs.kind === 'unreadable' || rhs.kind === 'unreadable') {
    return {
      verified: false,
      evaluated: false,
      confidence: 'low',
      explanation:
        `Could not read a side of ${claim}: ` + `the engine errored or returned no reading.`,
      checks_performed: ['unreadable_side'],
    };
  }
  const refused = lhs.kind === 'refused' ? lhs : rhs.kind === 'refused' ? rhs : undefined;
  if (refused) {
    return {
      verified: false,
      evaluated: false,
      confidence: 'low',
      explanation:
        `Could not check the claim: its side ${refused.expr} is not what it computes — ` +
        `${refused.reason}.`,
      checks_performed: [refused.check],
    };
  }
  return undefined;
}
