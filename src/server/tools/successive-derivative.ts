import { giacEngine } from '../giac/index.js';
import { derivativeCostRefusal } from './derivative-cost.js';
import { readableBack } from './giac-eval.js';
import { excerpt, isEngineFailure, printedList } from './output-cleanup.js';
import { unicodeToAscii } from './unicode-normalize.js';

/**
 * A derivative by several variables in turn, `diff(f, x, y)`: Giac's own
 * reading of further names after the variable, the mixed partial ∂²f/∂y∂x.
 * The variables come as `partials`, every name in order, the first one
 * repeated as `variable` so the checks on one variable see it.
 */

/** The names differentiated by, in order, or undefined for a single variable. */
export function successivePartials(args: Record<string, unknown>): string[] | undefined {
  const partials = args.partials;
  return Array.isArray(partials)
    ? partials.map((p) => unicodeToAscii(String(p).trim()))
    : undefined;
}

/** Consecutive repeats folded into one order: x, x, y → (x, 2), (y, 1). */
export function partialRuns(partials: string[]): { variable: string; order: number }[] {
  const runs: { variable: string; order: number }[] = [];
  for (const name of partials) {
    const last = runs.at(-1);
    if (last?.variable === name) last.order++;
    else runs.push({ variable: name, order: 1 });
  }
  return runs;
}

/**
 * The Giac command for a successive derivative: one `diff` with every name,
 * which Giac reads as differentiating by each in turn.
 */
export function successiveCommand(expression: string, partials: string[]): string {
  return `diff(${expression},${partials.join(',')})`;
}

/**
 * Why differentiating `expression` by `partials` in turn is refused, or
 * undefined. Run after every check on the names themselves.
 *
 * A name the expression does not have is refused, not differentiated to 0:
 * Giac reads `diff(x^n, x, k)` as the derivative by x and then by k, and
 * answers 0, where the caller most likely meant a k-th derivative, which has
 * no integer order to bound. The names are the engine's (`lname`), as the
 * variable of a call that named none is read.
 *
 * Each run of one variable is then bounded as a derivative by one variable
 * is (derivativeCostRefusal), on the expression that run differentiates: the
 * caller's for the first run, and for each later one the derivative before
 * it, computed here and handed back to the engine only while it is short
 * enough to read back (readableBack). The last run is measured, not computed:
 * the command computes it.
 */
export async function successiveCostRefusal(
  expression: string,
  partials: string[]
): Promise<string | undefined> {
  const text = unicodeToAscii(expression);
  const named = `diff(f, ${partials.join(', ')}) differentiates by each of ${partials.join(', ')} in turn`;
  let names: string[] | undefined;
  try {
    names = printedList(String(await giacEngine.evaluate(`lname(${text})`)));
  } catch {
    names = undefined;
  }
  if (names === undefined) {
    return `differentiate could not read which variables the expression has — ${named}`;
  }
  const absent = partials.find((name) => !names.includes(name));
  if (absent !== undefined) {
    return (
      `differentiate by ${absent}, which the expression does not have — ${named}; ` +
      'for a derivative of higher order give the order as a positive integer, as in diff(f, x, 2)'
    );
  }
  const runs = partialRuns(partials);
  let current = text;
  for (const [index, { variable, order }] of runs.entries()) {
    const costly = await derivativeCostRefusal(current, variable, order);
    if (costly !== undefined) return costly;
    if (index === runs.length - 1) return undefined;
    const step =
      order > 1 ? `diff(${current},${variable},${order})` : `diff(${current},${variable})`;
    let printed: string;
    try {
      printed = String(await giacEngine.evaluate(step));
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return `differentiate by ${partials.join(', ')} is more than this computes: the derivative by ${variable} failed (${why})`;
    }
    if (!printed || isEngineFailure(printed)) {
      return (
        `differentiate by ${partials.join(', ')} cannot be computed: the derivative by ` +
        `${variable} came back ${excerpt(printed, 60)}`
      );
    }
    if (!readableBack(printed)) {
      return (
        `differentiate by ${partials.join(', ')} is more than this computes: the derivative ` +
        `by ${variable} already has ${printed.length} characters, too many to differentiate ` +
        'further — differentiate a simpler expression'
      );
    }
    current = printed;
  }
  return undefined;
}
