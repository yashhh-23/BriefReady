import type { ReviewState } from '../review/actions';
import {
  formatTopicLabel,
  describeScopeConflict,
  getDisplayWording,
  getPhasedWording,
  selectChecklistDecisions,
  selectExclusionDecisions,
  selectFactDecisions,
  selectOpenDecisions,
  selectScopeConflicts,
} from '../review/selectors';

export interface DerivedBrief {
  scopeItems: string[];
  exclusions: string[];
  facts: string[];
  openLabels: string[];
  /** Client-facing questions for subjects that are both included and excluded. */
  conflictQuestions: string[];
  isEmpty: boolean;
}

export function deriveBrief(state: ReviewState): DerivedBrief {
  const scopeDecisions = selectChecklistDecisions(state);
  const exclusionDecisions = selectExclusionDecisions(state);
  const factDecisions = selectFactDecisions(state);
  const openDecisions = selectOpenDecisions(state);

  const scopeItems = scopeDecisions.map((d) => getPhasedWording(d, getDisplayWording(d)));
  const exclusions = exclusionDecisions.map((d) =>
    getPhasedWording(d, getDisplayWording(d).replace(/^Excluded:\s*/i, '')),
  );
  const facts = factDecisions.map((d) => getPhasedWording(d, getDisplayWording(d)));

  // Final invariant: if a single-valued milestone/phase (date or budget) is already confirmed in `facts`,
  // never emit a contradictory "To be confirmed" open label for that same milestone/phase.
  const confirmedSingleKeys = new Set<string>();
  for (const d of factDecisions) {
    const { field, subject, phase } = d.finding.topic;
    if (field === 'date' || field === 'budget') {
      confirmedSingleKeys.add(`${field}|${subject}|${phase}`);
    }
  }

  const seenOpen = new Set<string>();
  const openLabels: string[] = [];
  for (const d of openDecisions) {
    const { field, subject, phase } = d.finding.topic;
    if ((field === 'date' || field === 'budget') && confirmedSingleKeys.has(`${field}|${subject}|${phase}`)) {
      continue;
    }
    const label = formatTopicLabel(d);
    const key = label.toLowerCase();
    if (!seenOpen.has(key)) {
      seenOpen.add(key);
      openLabels.push(label);
    }
  }

  // Cross-field conflicts (e.g. "map" both included and out of scope) stay open until resolved.
  const conflictQuestions: string[] = [];
  for (const conflict of selectScopeConflicts(state)) {
    const label = `${conflict.subject} (included and out of scope)`;
    if (!seenOpen.has(label.toLowerCase())) {
      seenOpen.add(label.toLowerCase());
      openLabels.push(label);
    }
    conflictQuestions.push(describeScopeConflict(conflict));
  }

  return {
    scopeItems,
    exclusions,
    facts,
    openLabels,
    conflictQuestions,
    isEmpty:
      scopeItems.length === 0 &&
      exclusions.length === 0 &&
      facts.length === 0 &&
      openLabels.length === 0,
  };
}
