import {
  isEligibleForChecklist,
  isEligibleForExclusions,
  isEligibleForFacts,
} from '../domain/invariants';
import type { Decision, QuestionCategory } from '../domain/types';
import type { ReviewState } from './actions';

export interface DecisionCounts {
  total: number;
  pending: number;
  accepted: number;
  dismissed: number;
  openUnresolved: number;
  excludedConfirmed: number;
  checklistCount: number;
}

export function selectDecisionsInOrder(state: ReviewState): Decision[] {
  return state.orderedIds
    .map((id) => state.byId[id])
    .filter((d): d is Decision => Boolean(d));
}

export function selectDecisionCounts(state: ReviewState): DecisionCounts {
  const list = selectDecisionsInOrder(state);
  let pending = 0;
  let accepted = 0;
  let dismissed = 0;
  let openUnresolved = 0;
  let excludedConfirmed = 0;
  let checklistCount = 0;

  const source = state.analyzedSource ?? '';

  for (const d of list) {
    if (d.review === 'pending') pending++;
    else if (d.review === 'accepted') accepted++;
    else if (d.review === 'dismissed') dismissed++;

    if (d.review !== 'dismissed' && (d.finding.kind === 'missing' || d.finding.kind === 'unclear')) {
      openUnresolved++;
    }
    if (isEligibleForExclusions(d, source, state.revision, state.isStale)) {
      excludedConfirmed++;
    }
    if (isEligibleForChecklist(d, source, state.revision, state.isStale)) {
      checklistCount++;
    }
  }

  return {
    total: list.length,
    pending,
    accepted,
    dismissed,
    openUnresolved,
    excludedConfirmed,
    checklistCount,
  };
}

export function selectChecklistDecisions(state: ReviewState): Decision[] {
  if (state.analyzedSource === null || state.isStale) return [];
  return selectDecisionsInOrder(state).filter((d) =>
    isEligibleForChecklist(d, state.analyzedSource!, state.revision, state.isStale),
  );
}

export function selectExclusionDecisions(state: ReviewState): Decision[] {
  if (state.analyzedSource === null || state.isStale) return [];
  return selectDecisionsInOrder(state).filter((d) =>
    isEligibleForExclusions(d, state.analyzedSource!, state.revision, state.isStale),
  );
}

export function selectFactDecisions(state: ReviewState): Decision[] {
  if (state.analyzedSource === null || state.isStale) return [];
  return selectDecisionsInOrder(state).filter((d) =>
    isEligibleForFacts(d, state.analyzedSource!, state.revision, state.isStale),
  );
}

export function selectOpenDecisions(state: ReviewState): Decision[] {
  if (state.analyzedSource === null) return [];
  return selectDecisionsInOrder(state).filter(
    (d) =>
      d.review !== 'dismissed' &&
      (d.finding.kind === 'missing' || d.finding.kind === 'unclear'),
  );
}

const CATEGORY_RANK: Record<QuestionCategory, number> = {
  scope: 0,
  dependencies: 1,
  timing: 2,
  acceptance: 3,
  preferences: 4,
};

/**
 * Returns visible open questions in user-controlled order (default: fixed Round 2 category sequence
 * scope -> dependencies -> timing -> acceptance -> preferences, then source order).
 * Hidden questions are omitted from the prompt list while their underlying fields remain visibly open.
 */
export function selectQuestionDecisions(state: ReviewState): Decision[] {
  const orderedIds = state.questionOrder.length > 0 ? state.questionOrder : state.orderedIds;
  const seen = new Set<string>();
  const result: Decision[] = [];

  for (const id of orderedIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const d = state.byId[id];
    if (!d) continue;
    if (d.review === 'dismissed') continue;
    if (d.questionHidden) continue;
    if (d.finding.kind === 'missing' || d.finding.kind === 'unclear') {
      result.push(d);
    }
  }

  // Fallback for any newly added unresolved decision not yet in questionOrder
  const extras = selectDecisionsInOrder(state)
    .filter(
      (d) =>
        !seen.has(d.id) &&
        d.review !== 'dismissed' &&
        !d.questionHidden &&
        (d.finding.kind === 'missing' || d.finding.kind === 'unclear'),
    )
    .sort((a, b) => {
      const ca = CATEGORY_RANK[a.category];
      const cb = CATEGORY_RANK[b.category];
      if (ca !== cb) return ca - cb;
      return a.sourceOrder - b.sourceOrder;
    });

  return [...result, ...extras];
}

export function selectPendingFields(state: ReviewState): string[] {
  const counts = new Map<string, number>();
  const order: string[] = [];
  for (const d of selectDecisionsInOrder(state)) {
    if (d.review !== 'pending') continue;
    const label = formatTopicLabel(d);
    const prev = counts.get(label) ?? 0;
    if (prev === 0) order.push(label);
    counts.set(label, prev + 1);
  }
  return order.map((label) => {
    const n = counts.get(label) ?? 1;
    return n > 1 ? `${label} (×${n})` : label;
  });
}

export { describeSuggestionDiff, type SuggestionDiffSummary } from '../engine/hybrid/diff';

export function formatTopicLabel(decision: Decision): string {
  const { field, subject } = decision.finding.topic;
  if (field === 'ownership') return `${subject} provider`;
  if (field === 'date' && subject === 'launch') return 'launch date';
  if (field === 'date' && subject === 'delivery') return 'delivery date';
  if (field === 'date') return `${subject} date`;
  if (field === 'design_direction') return 'design direction';
  if (field === 'acceptance') return 'acceptance criteria';
  if (field === 'deliverable' && subject === 'project') return 'deliverable';
  if (field === 'page_scope') return 'page list';
  if (field === 'budget' && subject === 'currency') return 'budget currency';
  if (field === 'page_count') return 'page count';
  if (decision.editedValue) return decision.editedValue;
  if (decision.finding.kind === 'confirmed') return decision.finding.value;
  if (decision.finding.kind === 'unclear' && decision.finding.value) return decision.finding.value;
  return subject.replace(/_/g, ' ');
}

export function getDisplayWording(decision: Decision): string {
  if (decision.editedValue && decision.editedValue.trim().length > 0) {
    return decision.editedValue.trim();
  }
  if (decision.finding.kind === 'confirmed') {
    return decision.finding.value;
  }
  if (decision.finding.kind === 'unclear') {
    return decision.finding.value ?? decision.finding.reason;
  }
  return decision.finding.reason;
}
