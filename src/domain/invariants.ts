import { canonicalSubject, isValidSpan, normalizeToken, sliceSpan } from './evidence';
import type { Decision, InvariantViolation, Span } from './types';

const GROUNDING_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'with', 'at', 'by', 'is', 'be',
  'as', 'it', 'our', 'your', 'my', 'we', 'i', 'you', 'will', 'shall', 'site', 'item', 'task',
  'feature', 'page', 'add', 'include', 'build', 'create', 'make', 'design', 'excluded',
  'launch', 'phase', 'two', 'delivery', 'interactive', 'custom', 'final', 'new', 'updated',
]);

/** Words that carry no meaning on their own; a value made only of these is trivially supported. */
const FUNCTION_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'with', 'at', 'by', 'is', 'be',
  'as', 'it', 'our', 'your', 'my', 'we', 'i', 'you', 'will', 'shall',
]);

function significantTokens(text: string): string[] {
  return normalizeToken(text)
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2 && !GROUNDING_STOPWORDS.has(tok));
}

const NUMBER_WORD_VALUES: Record<string, string> = {
  one: '1', single: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10', twelve: '12',
};
const SCALE_MULTIPLIERS: Record<string, number> = {
  k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6,
  lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7,
};
const CURRENCY_ALIASES: Record<string, string> = { '₹': 'inr', inr: 'inr', $: 'usd', usd: 'usd', '€': 'eur', eur: 'eur', '£': 'gbp', gbp: 'gbp' };
const CURRENCY_CODES = new Set(['inr', 'usd', 'eur', 'gbp', 'aud', 'cad', 'jpy', 'sgd', 'aed']);

/**
 * Exact normalized quantities and currencies in a piece of text. "1,50,000", "150000", and "1.5 lakh"
 * all normalize to 150000; "three" normalizes to 3; "₹" and "INR" both normalize to inr.
 */
export function extractQuantitiesAndCurrencies(text: string): { quantities: Set<string>; currencies: Set<string> } {
  const quantities = new Set<string>();
  const currencies = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/(\d[\d,]*(?:\.\d+)?)(?:[\s\u2009\u202f]*(lakhs?|lacs?|crores?|cr|thousand|million|mn|k|m)(?![a-z0-9]))?/g)) {
    const base = Number.parseFloat(m[1]!.replace(/,/g, ''));
    if (!Number.isFinite(base)) continue;
    const mult = m[2] ? SCALE_MULTIPLIERS[m[2]] ?? 1 : 1;
    quantities.add(String(Math.round(base * mult * 1e6) / 1e6));
  }
  for (const m of lower.matchAll(/\b(one|single|two|three|four|five|six|seven|eight|nine|ten|twelve)\b/g)) {
    quantities.add(NUMBER_WORD_VALUES[m[1]!]!);
  }
  for (const m of lower.matchAll(/[₹$€£]|\b[a-z]{3}\b/g)) {
    const key = CURRENCY_ALIASES[m[0]] ?? (CURRENCY_CODES.has(m[0]) ? m[0] : undefined);
    if (key) currencies.add(key);
  }
  return { quantities, currencies };
}

function isNumericWord(tok: string): boolean {
  return /^\d+$/.test(tok) || tok in NUMBER_WORD_VALUES || tok in SCALE_MULTIPLIERS || CURRENCY_CODES.has(tok);
}

/**
 * Verify that an edited, split, or AI-proposed wording is fully supported by the attached source quote (B05, P0-4).
 * - Every exact normalized quantity and currency in the value must appear in the quote.
 * - Every substantive word in the value must relate to the quote (or to `allowedText`, e.g. the engine's
 *   own original wording or the field/subject labels). A value that merely contains the whole quote plus
 *   extra unsupported words ("one-page site with Stripe checkout") is NOT grounded.
 */
export function isGroundedInRefs(value: string, source: string, refs: readonly Span[], allowedText = ''): boolean {
  const refTexts = refs.map((r) => normalizeToken(sliceSpan(source, r))).join(' ');
  const valueQty = extractQuantitiesAndCurrencies(value);
  const valueTokens = significantTokens(value).filter((tok) => !isNumericWord(tok));
  const noMeaning = valueTokens.length === 0 && valueQty.quantities.size === 0 && valueQty.currencies.size === 0;
  if (noMeaning) {
    // Only weak words remain ("custom interactive site"). They are ignorable only when the quote literally
    // agrees (same word or same stem); otherwise the edit adds new work the quote does not support.
    const weak = normalizeToken(value)
      .split(/[^a-z0-9]+/)
      .filter((tok) => tok.length >= 2 && !FUNCTION_WORDS.has(tok));
    if (weak.length === 0) return true;
    const weakSupport = new Set(
      normalizeToken(`${refTexts} ${allowedText}`).split(/[^a-z0-9]+/).filter((tok) => tok.length >= 2),
    );
    return weak.every((w) => weakSupport.has(w) || Array.from(weakSupport).some((t) => sharesStem(w, t)));
  }
  if (refTexts.trim().length === 0) return false;

  const support = `${refTexts} ${normalizeToken(allowedText)}`;
  const supportQty = extractQuantitiesAndCurrencies(support);
  for (const q of valueQty.quantities) if (!supportQty.quantities.has(q)) return false;
  for (const c of valueQty.currencies) if (!supportQty.currencies.has(c)) return false;

  const supportTokens = new Set(significantTokens(support));
  return valueTokens.every((vt) => {
    if (supportTokens.has(vt)) return true;
    return Array.from(supportTokens).some((rt) => sharesStem(vt, rt));
  });
}

/** Plural and simple inflection tolerance ("photos" vs "photo", "pages" vs "page"); never prefix-only matches; stems under 3 letters are kept whole. */
function sharesStem(a: string, b: string): boolean {
  const stem = (w: string) => {
    const stripped = w.replace(/(ing|es|s|ed)$/, '');
    return stripped.length >= 3 ? stripped : w;
  };
  const sa = stem(a);
  const sb = stem(b);
  return sa.length >= 3 && sa === sb;
}

/**
 * Verify hard domain invariants for a review record against the current source revision.
 */
export function checkDecisionInvariants(
  decisions: readonly Decision[],
  source: string,
  revision: number,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const seenIds = new Set<string>();

  for (const decision of decisions) {
    if (seenIds.has(decision.id)) {
      violations.push({
        code: 'DUPLICATE_DECISION_ID',
        decisionId: decision.id,
        message: `Duplicate decision ID "${decision.id}".`,
      });
    }
    seenIds.add(decision.id);

    const { finding } = decision;

    if (finding.kind === 'missing') {
      if ('refs' in finding && Array.isArray((finding as { refs?: unknown }).refs)) {
        violations.push({
          code: 'MISSING_HAS_EVIDENCE',
          decisionId: decision.id,
          message: `Missing finding "${decision.id}" must not carry fabricated evidence references.`,
        });
      }
      if (decision.review === 'accepted') {
        violations.push({
          code: 'MISSING_ACCEPTED_AS_FACT',
          decisionId: decision.id,
          message: `Missing finding "${decision.id}" cannot be accepted as confirmed fact.`,
        });
      }
      continue;
    }

    if (finding.refs.length === 0) {
      violations.push({
        code: 'NO_EVIDENCE_REF',
        decisionId: decision.id,
        message: `Finding "${decision.id}" (${finding.kind}) requires at least one evidence span.`,
      });
      continue;
    }

    for (const ref of finding.refs) {
      if (!isValidSpan(ref, source, revision)) {
        violations.push({
          code: 'INVALID_OR_STALE_SPAN',
          decisionId: decision.id,
          message: `Span [${ref.start}, ${ref.end}) at rev ${ref.revision} is invalid or stale for current rev ${revision} (len ${source.length}).`,
        });
      }
    }

    if ((decision.disputed || decision.polarityConflict) && finding.kind === 'confirmed') {
      violations.push({
        code: 'DISPUTED_STILL_CONFIRMED',
        decisionId: decision.id,
        message: `Disputed/conflicting decision "${decision.id}" must not remain confirmed.`,
      });
    }
  }

  return violations;
}

/**
 * Guard verifying whether a decision is eligible to enter the positive deliverable checklist.
 */
export function isEligibleForChecklist(
  decision: Decision,
  source: string,
  revision: number,
  isStale: boolean,
): boolean {
  if (isStale) return false;
  if (decision.review !== 'accepted') return false;
  if (decision.disputed || decision.polarityConflict || decision.unsupportedEdit) return false;
  if (decision.finding.kind !== 'confirmed') return false;
  if (decision.finding.scope !== 'included') return false;
  if (decision.finding.refs.length === 0) return false;
  if (!decision.finding.refs.every((r) => isValidSpan(r, source, revision))) return false;

  const { field } = decision.finding.topic;
  return (
    field === 'deliverable' ||
    field === 'feature' ||
    field === 'page_scope' ||
    field === 'page_count' ||
    field === 'manual_task'
  );
}

/**
 * Guard verifying whether a decision is eligible to enter the exclusions section.
 */
export function isEligibleForExclusions(
  decision: Decision,
  source: string,
  revision: number,
  isStale: boolean,
): boolean {
  if (isStale) return false;
  if (decision.review !== 'accepted') return false;
  if (decision.disputed || decision.polarityConflict || decision.unsupportedEdit) return false;
  if (decision.finding.kind !== 'confirmed') return false;
  if (decision.finding.scope !== 'excluded') return false;
  if (decision.finding.refs.length === 0) return false;
  return decision.finding.refs.every((r) => isValidSpan(r, source, revision));
}

/**
 * Guard verifying whether a decision represents a confirmed constraint/fact.
 * Includes design_direction (H07) so accepted manual Design findings are not silently dropped.
 */
export function isEligibleForFacts(
  decision: Decision,
  source: string,
  revision: number,
  isStale: boolean,
): boolean {
  if (isStale) return false;
  if (decision.review !== 'accepted') return false;
  if (decision.disputed || decision.polarityConflict || decision.unsupportedEdit) return false;
  if (decision.finding.kind !== 'confirmed') return false;
  if (decision.finding.scope !== 'included') return false;
  if (decision.finding.refs.length === 0) return false;
  if (!decision.finding.refs.every((r) => isValidSpan(r, source, revision))) return false;

  const { field } = decision.finding.topic;
  return (
    field === 'ownership' ||
    field === 'date' ||
    field === 'budget' ||
    field === 'price' ||
    field === 'acceptance' ||
    field === 'timing_flexible' ||
    field === 'design_direction' ||
    field === 'note_fact'
  );
}

const CONFLICT_FIELDS = new Set(['feature', 'deliverable', 'exclusion', 'page_scope', 'manual_task']);
const NON_SUBJECTS = new Set(['manual', 'project', 'scope item', 'optional item']);

export interface ScopeConflict {
  subject: string;
  phase: string;
  decisionIds: string[];
}

/**
 * Cross-field conflict check (P1-6): the same subject in the same phase must never be both included and excluded,
 * whichever field each decision uses ("feature: map" and "exclusion: map"). Dismissed decisions do not count.
 * Used after every applied suggestion and again when outputs are derived, so no path can export both.
 */
export function findScopeConflicts(decisions: readonly Decision[]): ScopeConflict[] {
  const groups = new Map<string, { subject: string; phase: string; included: string[]; excluded: string[] }>();
  for (const d of decisions) {
    if (d.review === 'dismissed' || d.finding.kind !== 'confirmed') continue;
    if (!CONFLICT_FIELDS.has(d.finding.topic.field)) continue;
    const subject = canonicalSubject(d.finding.topic.subject);
    if (NON_SUBJECTS.has(subject)) continue;
    const key = `${subject}|${d.finding.topic.phase}`;
    const g = groups.get(key) ?? { subject, phase: d.finding.topic.phase, included: [], excluded: [] };
    (d.finding.scope === 'excluded' ? g.excluded : g.included).push(d.id);
    groups.set(key, g);
  }
  const out: ScopeConflict[] = [];
  for (const g of groups.values()) {
    if (g.included.length > 0 && g.excluded.length > 0) {
      out.push({ subject: g.subject, phase: g.phase, decisionIds: [...g.included, ...g.excluded] });
    }
  }
  return out;
}
