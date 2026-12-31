import { isValidSpan } from './evidence';
import type { Decision, InvariantViolation } from './types';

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

    if (decision.disputed && finding.kind === 'confirmed') {
      violations.push({
        code: 'DISPUTED_STILL_CONFIRMED',
        decisionId: decision.id,
        message: `Disputed decision "${decision.id}" must not remain confirmed.`,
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
  if (decision.disputed) return false;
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
  if (decision.disputed) return false;
  if (decision.finding.kind !== 'confirmed') return false;
  if (decision.finding.scope !== 'excluded') return false;
  if (decision.finding.refs.length === 0) return false;
  return decision.finding.refs.every((r) => isValidSpan(r, source, revision));
}

/**
 * Guard verifying whether a decision represents a confirmed constraint/fact (date, owner, budget, acceptance, flexible timing).
 */
export function isEligibleForFacts(
  decision: Decision,
  source: string,
  revision: number,
  isStale: boolean,
): boolean {
  if (isStale) return false;
  if (decision.review !== 'accepted') return false;
  if (decision.disputed) return false;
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
    field === 'note_fact'
  );
}
