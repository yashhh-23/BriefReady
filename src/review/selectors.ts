import {
  findScopeConflicts,
  isEligibleForChecklist,
  isEligibleForExclusions,
  isEligibleForFacts,
} from '../domain/invariants';
import type { ScopeConflict } from '../domain/invariants';
import { PHASE_TWO_CUE_RE } from '../domain/phase';
import type { CoverageItem, Decision, Span } from '../domain/types';
import { computeCoverage } from '../engine/coverage';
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

/** Subjects that are both included and excluded in the same phase across any fields (P1-6). */
export function selectScopeConflicts(state: ReviewState): ScopeConflict[] {
  if (state.analyzedSource === null) return [];
  return findScopeConflicts(selectDecisionsInOrder(state));
}

function conflictedIds(state: ReviewState): Set<string> {
  return new Set(selectScopeConflicts(state).flatMap((c) => c.decisionIds));
}

export function describeScopeConflict(conflict: ScopeConflict): string {
  const phase = conflict.phase === 'phase_two' ? 'phase two' : conflict.phase === 'later' ? 'a later phase' : 'launch';
  return `"${conflict.subject}" is listed as both included and out of scope for ${phase}. Which is correct?`;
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
  const conflicted = conflictedIds(state);

  for (const d of list) {
    if (d.review === 'pending') pending++;
    else if (d.review === 'accepted') accepted++;
    else if (d.review === 'dismissed') dismissed++;

    if (d.review !== 'dismissed' && (d.finding.kind === 'missing' || d.finding.kind === 'unclear')) {
      openUnresolved++;
    }
    if (!conflicted.has(d.id) && isEligibleForExclusions(d, source, state.revision, state.isStale)) {
      excludedConfirmed++;
    }
    if (!conflicted.has(d.id) && isEligibleForChecklist(d, source, state.revision, state.isStale)) {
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
  const conflicted = conflictedIds(state);
  return selectDecisionsInOrder(state).filter(
    (d) => !conflicted.has(d.id) && isEligibleForChecklist(d, state.analyzedSource!, state.revision, state.isStale),
  );
}

export function selectExclusionDecisions(state: ReviewState): Decision[] {
  if (state.analyzedSource === null || state.isStale) return [];
  const conflicted = conflictedIds(state);
  return selectDecisionsInOrder(state).filter(
    (d) => !conflicted.has(d.id) && isEligibleForExclusions(d, state.analyzedSource!, state.revision, state.isStale),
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
  // Relative timing keeps the client's own words so the brief shows what was said ("launch date (stated: "by Friday")").
  if (field === 'date' && decision.finding.kind === 'unclear' && decision.finding.reasonCode === 'RELATIVE_TIMING_PHRASE') {
    return `${subject === 'launch' ? 'launch' : subject} date (stated: "${decision.finding.value ?? ''}")`;
  }
  if (field === 'date' && subject === 'launch') return 'launch date';
  if (field === 'date' && subject === 'delivery') return 'delivery date';
  if (field === 'date') return `${subject} date`;
  if (field === 'design_direction') return 'design direction';
  if (field === 'acceptance') return 'acceptance criteria';
  if (field === 'deliverable' && subject === 'project') return 'deliverable';
  if (field === 'page_scope') return 'page list';
  if (field === 'file_format') return `${subject} file formats`;
  if (field === 'budget' && subject === 'currency') return 'budget currency';
  if (field === 'budget' && subject === 'project') return 'budget';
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

/** Wording with its phase made visible ("login (phase two)") so a later-phase item never reads as a launch item (P1-7). */
export function getPhasedWording(decision: Decision, wording: string): string {
  const phase = decision.finding.topic.phase;
  if (phase === 'phase_two' && !PHASE_TWO_CUE_RE.test(wording)) return `${wording} (phase two)`;
  if (phase === 'later' && !/\blater\b/i.test(wording)) return `${wording} (later)`;
  return wording;
}

const coverageCache = new WeakMap<
  ReviewState['byId'],
  { phrases: ReviewState['coveragePhrases']; ignored: string[]; revision: number; items: CoverageItem[] }
>();

/**
 * Possible requirements still unresolved, recomputed from the current decisions so adding, tagging, applying an AI
 * suggestion or dismissing an item updates it. Ignored items stay in the list (flagged) so they can be restored.
 * Memoized per decision map: decisions are replaced immutably by the reducer.
 */
export function selectCoverage(state: ReviewState): CoverageItem[] {
  if (state.analyzedSource === null || state.coveragePhrases.length === 0) return [];
  const hit = coverageCache.get(state.byId);
  if (
    hit &&
    hit.phrases === state.coveragePhrases &&
    hit.ignored === state.ignoredCoverageIds &&
    hit.revision === state.revision
  ) {
    return hit.items;
  }
  const evidence: Span[] = [];
  for (const id of state.orderedIds) {
    const f = state.byId[id]?.finding;
    if (f && f.kind !== 'missing') evidence.push(...f.refs);
  }
  const items = computeCoverage({
    source: state.analyzedSource,
    revision: state.revision,
    phrases: state.coveragePhrases,
    evidence,
    ignoredIds: new Set(state.ignoredCoverageIds),
  });
  coverageCache.set(state.byId, {
    phrases: state.coveragePhrases,
    ignored: state.ignoredCoverageIds,
    revision: state.revision,
    items,
  });
  return items;
}

/** Count shown in the coverage panel: unresolved phrases the reviewer has not set aside. */
export function countOpenCoverage(items: readonly CoverageItem[]): number {
  return items.filter((c) => !c.ignored).length;
}
