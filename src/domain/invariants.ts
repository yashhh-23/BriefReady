import { isValidSpan, normalizeToken, sliceSpan } from './evidence';
import type { Decision, InvariantViolation, Span } from './types';

const GROUNDING_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'with', 'at', 'by', 'is', 'be',
  'as', 'it', 'our', 'your', 'my', 'we', 'i', 'you', 'will', 'shall', 'site', 'item', 'task',
  'feature', 'page', 'add', 'include', 'build', 'create', 'make', 'design', 'excluded',
  'launch', 'phase', 'two', 'delivery', 'interactive', 'custom', 'final', 'new', 'updated',
]);

function significantTokens(text: string): string[] {
  return normalizeToken(text)
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2 && !GROUNDING_STOPWORDS.has(tok));
}

/**
 * Verify that an edited or split wording shares meaningful evidence grounding with
 * at least one attached source quote (B05).
 * Prevents "one-page site" edited to "Payment gateway" or split into "Online payments"
 * from silently inheriting client-quote confirmation.
 */
export function isGroundedInRefs(value: string, source: string, refs: readonly Span[]): boolean {
  const valueTokens = significantTokens(value);
  if (valueTokens.length === 0) return true;

  const refTexts = refs.map((r) => normalizeToken(sliceSpan(source, r))).join(' ');
  if (refTexts.trim().length === 0) return false;

  // Allow numeric word equivalence ("one" <-> "1", "three" <-> "3", etc.)
  const numMap: Record<string, string> = {
    one: '1', two: '2', three: '3', four: '4', five: '5',
    six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  };
  const expand = (s: string) => {
    const out = new Set(significantTokens(s));
    for (const tok of Array.from(out)) {
      if (numMap[tok]) out.add(numMap[tok]!);
      for (const [word, digit] of Object.entries(numMap)) {
        if (tok === digit) out.add(word);
      }
    }
    return out;
  };

  const refTokenSet = expand(refTexts);
  const refNormCompact = refTexts.replace(/\s+/g, '');
  const valNorm = normalizeToken(value).trim();

  // Direct substring of the quote is always grounded.
  if (refTexts.includes(valNorm) || valNorm.includes(refTexts.trim())) return true;
  if (refNormCompact.includes(valNorm.replace(/\s+/g, ''))) return true;

  // Every meaningful content token in value must relate to the quote (prefix/stem match >= 3 chars).
  return valueTokens.every((vt) => {
    if (refTokenSet.has(vt)) return true;
    const alt = numMap[vt];
    if (alt && refTokenSet.has(alt)) return true;
    return Array.from(refTokenSet).some(
      (rt) => (vt.length >= 3 && rt.startsWith(vt.slice(0, 4))) || (rt.length >= 3 && vt.startsWith(rt.slice(0, 4))),
    );
  });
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
