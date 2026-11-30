import { splitTopLevel } from '../../src/server/tools/output-cleanup.js';

/**
 * Sound residue transforms for grader-v2's candidate stage. Each returns the
 * transformed candidate, or null when the pattern does not apply. Narrow by
 * design — the binding no-false-positive guardrail forbids anything broader.
 */

const CONSTRAINT_TAIL =
  /,\s*(?:\\quad\s*|\\;\s*|\\,\s*)?[A-Za-z](?:_\{?\w+\}?)?\s*(?:\\neq\b|≠|!=)\s*[^,]+\s*$/;
const TEXT_FOR_TAIL =
  /\s*,?\s*\\text\{\s*for\s*\}\s*[A-Za-z](?:_\{?\w+\}?)?\s*(?:\\neq\b|≠|!=)\s*\S[^,]*\s*$/;
const IN_SET_TAIL =
  /,\s*(?:\\quad\s*|\\;\s*|\\,\s*)?[A-Za-z](?:_\{?\w+\}?)?\s*\\in\s*\\mathbb\{[A-Z]\}\s*$/;

/** Strip a single trailing domain constraint — ", x ≠ 1", "\text{ for } x \neq 1",
 *  or ", C \in \mathbb{R}". Returns the remainder, or null when no tail matches. */
export function stripTrailingConstraint(s: string): string | null {
  for (const re of [CONSTRAINT_TAIL, TEXT_FOR_TAIL, IN_SET_TAIL]) {
    const m = s.match(re);
    if (m && m.index !== undefined) {
      const stripped = s.slice(0, m.index).trim();
      if (stripped.length > 0) return stripped;
    }
  }
  return null;
}

/** Commas for the connectives that join listed values: "and" and "or", bare or
 *  in \text{}, and LaTeX spacing (\quad, \; …) around them. */
function joinListed(s: string): string {
  return s
    .replace(/\\text\{\s*(?:and|or)\s*\}/g, ', ')
    .replace(/\s+\b(?:and|or)\b\s+/g, ', ')
    .replace(/\\quad\b/g, ' ')
    .replace(/\\[,;:! ]/g, ' ')
    .trim();
}

/** When EVERY top-level comma segment is "<label> = <value>" (e.g.
 *  "\lambda_1 = i, \lambda_2 = -i" or "\lambda = 5 \text{ or } \lambda = 2"),
 *  return the bare value list "i, -i". Mixed labeled/unlabeled input returns
 *  null (left untouched). */
export function stripValueLabels(s: string): string | null {
  const cleaned = joinListed(s);
  const parts = splitTopLevel(cleaned, ',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length < 2) return null;
  const values: string[] = [];
  for (const part of parts) {
    const m = part.match(/^\\?[A-Za-z]+(?:_\{?\w+\}?)?\s*=\s*(.+)$/);
    if (!m) return null;
    values.push(m[1].trim());
  }
  return values.join(', ');
}

const CONSTANT_TAIL = /\s*\+\s*C(?:_\{?\d+\}?)?\s*$/;

/** Strip a trailing bare integration constant "+ C" / "+ C_1". Refuses when
 *  the ground truth itself contains a C (the constant is then meaningful)
 *  or when the C is part of a product term (general-solution shape). */
export function stripConstantTail(s: string, ground: string): string | null {
  if (/C/.test(ground)) return null;
  const m = s.match(CONSTANT_TAIL);
  if (!m || m.index === undefined) return null;
  const stripped = s.slice(0, m.index).trim();
  return stripped.length > 0 ? stripped : null;
}

const BIG_O_TAIL = /\s*\+\s*(?:\\mathcal\{O\}|O)\s*\(\s*x\s*(?:\^\s*\{?\d+\}?)?\s*\)?\s*$/;

/** Strip a trailing big-O remainder "+ \mathcal{O}(x^5)" / "+ O(x^6)",
 *  including the truncated form with a missing closing paren. */
export function stripBigOTail(s: string): string | null {
  const m = s.match(BIG_O_TAIL);
  if (!m || m.index === undefined) return null;
  const stripped = s.slice(0, m.index).trim();
  return stripped.length > 0 ? stripped : null;
}

/** Replace absolute-value bars DIRECTLY inside a logarithm: "ln|x|" → "ln(x)".
 *  Textbook-convention mismatch only; bars anywhere else are left alone. */
export function stripLogAbs(s: string): string | null {
  const cleaned = s.replace(/\\left\|/g, '|').replace(/\\right\|/g, '|');
  const out = cleaned.replace(/(\\?(?:ln|log))\s*\|([^|]+)\|/g, '$1($2)');
  return out !== cleaned ? out : null;
}

const PERCENT_TAIL = /\s*\\?%\s*$/;

/** Strip a trailing percent sign ("7\%" → "7") when the ground truth carries
 *  none — pure unit-notation mismatch (e.g. interest-rate answers). */
export function stripPercentTail(s: string, ground: string): string | null {
  if (/%/.test(ground)) return null;
  const m = s.match(PERCENT_TAIL);
  if (!m || m.index === undefined) return null;
  const stripped = s.slice(0, m.index).trim();
  return stripped.length > 0 ? stripped : null;
}

/** For a chained equality "a = b = c", return the final (most refined)
 *  segment as a candidate. Refuses multi-solution and listed forms — any
 *  top-level comma or an or/and connective means the equals signs belong to
 *  separate statements, not one chain. */
export function lastChainSegment(s: string): string | null {
  if (/\bor\b|\band\b/i.test(s)) return null;
  if (splitTopLevel(s, ',').length > 1) return null;
  const parts = splitTopLevel(s, '=')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length < 3) return null;
  return parts[parts.length - 1];
}

/** "2 \text{ and } 5" or "1 or 3" → "2, 5": values joined by words, none of them
 *  an equation. Returns null when there is no connective or a member has "=".
 *  The caller still grades the list against the ground, in order unless the
 *  ground is written as a set. */
export function joinedValues(s: string): string | null {
  if (!/\b(?:and|or)\b/.test(s)) return null;
  const parts = splitTopLevel(joinListed(s), ',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length < 2 || parts.some((p) => /[=<>]/.test(p) || /\s/.test(p))) return null;
  return parts.join(', ');
}

const GROUPED_INTEGER = /^(-?)(\d{1,3}(?:(?:,|\{,\}|\\,)\d{3})+)$/;

/** "1,234,567" (or "1{,}234{,}567", "1\\,234\\,567") → "1234567", only when the
 *  ground is itself a plain integer: against a list ground the commas separate
 *  members and must stay. */
export function stripThousandsSeparators(s: string, ground: string): string | null {
  if (!/^-?\d+$/.test(ground.trim())) return null;
  const m = s.trim().match(GROUPED_INTEGER);
  if (!m) return null;
  return m[1] + m[2].replace(/\{,\}|\\,|,/g, '');
}

/** "x = -2, -3/2, 2/3" → "-2, -3/2, 2/3": one leading label naming a whole list.
 *  Only a list (two or more members, no other "="): "x = 5" stays as it is, so a
 *  scalar answer that names its variable keeps failing against a bare value. */
export function stripListLabel(s: string): string | null {
  const m = s.trim().match(/^\\?[A-Za-z]+(?:_\{?\w+\}?)?\s*=\s*(.+)$/);
  if (!m || /=/.test(m[1])) return null;
  const parts = splitTopLevel(m[1].replace(/\\[,;:! ]/g, ' '), ',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.length >= 2 ? parts.join(', ') : null;
}

/** "y(1) \\approx 2.274282" → "2.274282": the value after the last ≈. The
 *  candidate is graded against the ground like any other, so an approximation
 *  only passes when it is within the grader's tolerance. */
export function afterApprox(s: string): string | null {
  const m = s.match(/(?:\\approx|≈)\s*([^=≈]+?)\s*$/);
  if (!m || m[1].includes('\\approx')) return null;
  return m[1].trim() || null;
}

/** A unit spelled out after the value: `\text{ degrees}`, `\text{ cm}^2`, `\mbox{ inches}`. */
// Two letters or more, and not \mathrm: `\mathrm{e}` can be Euler's number.
const UNIT_TAIL = /\s*\\(?:text|mbox|textnormal)\{\s*[A-Za-z][A-Za-z ]*[A-Za-z]\s*\}(?:\^\{?[23]\}?)?\s*$/;
const CURRENCY_HEAD = /^\s*\\?\$\s*(?=[\d.])/;
const MEMBERSHIP_HEAD = /^\s*[A-Za-z]\s*\\in\s*/;

/**
 * Drop notation around a value that carries no mathematics: a leading `\$`
 * (`\$40`), a leading `x \in` (`x \in [-2,7]`), and a spelled-out unit at the
 * end (`69\text{ degrees}`, `4\pi - 2\sqrt{3}\ \text{cm}^2`). Returns the same
 * string when there is nothing to drop. Only alphabetic `\text{…}` counts as a
 * unit, so a multiple-choice `\text{(C)}` stays.
 */
export function stripAnswerNotation(s: string): string {
  // The unit's leading space may have been a TeX spacing command (`\ `, `\,`):
  // drop whatever is left of it.
  let out = s.replace(UNIT_TAIL, '').replace(/\\[,;:! ]?\s*$/, '');
  out = out.replace(CURRENCY_HEAD, '').replace(MEMBERSHIP_HEAD, '');
  return out.trim() || s;
}

/** Candidate form of `stripAnswerNotation`: null when nothing changed. */
export function stripNotationCandidate(s: string): string | null {
  const out = stripAnswerNotation(s);
  return out !== s.trim() ? out : null;
}
