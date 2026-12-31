import type { Decision } from '../domain/types';
import type { ReviewState } from '../review/actions';
import {
  formatTopicLabel,
  getDisplayWording,
  selectChecklistDecisions,
  selectExclusionDecisions,
  selectFactDecisions,
  selectOpenDecisions,
} from '../review/selectors';

export interface DerivedBrief {
  scopeItems: string[];
  exclusions: string[];
  facts: string[];
  openLabels: string[];
  isEmpty: boolean;
}

export function deriveBrief(state: ReviewState): DerivedBrief {
  const scopeDecisions = selectChecklistDecisions(state);
  const exclusionDecisions = selectExclusionDecisions(state);
  const factDecisions = selectFactDecisions(state);
  const openDecisions = selectOpenDecisions(state);

  const scopeItems = scopeDecisions.map((d) => getDisplayWording(d));
  const exclusions = exclusionDecisions.map((d) =>
    getDisplayWording(d).replace(/^Excluded:\s*/i, ''),
  );
  const facts = factDecisions.map((d) => getDisplayWording(d));

  const seenOpen = new Set<string>();
  const openLabels: string[] = [];
  for (const d of openDecisions) {
    const label = formatTopicLabel(d);
    const key = label.toLowerCase();
    if (!seenOpen.has(key)) {
      seenOpen.add(key);
      openLabels.push(label);
    }
  }

  return {
    scopeItems,
    exclusions,
    facts,
    openLabels,
    isEmpty:
      scopeItems.length === 0 &&
      exclusions.length === 0 &&
      facts.length === 0 &&
      openLabels.length === 0,
  };
}

export function formatDecisionStatusWord(decision: Decision): string {
  if (decision.review === 'dismissed') return 'Dismissed';
  if (decision.disputed) return 'Disputed — unclear';
  if (decision.finding.kind === 'missing') return 'Missing';
  if (decision.finding.kind === 'unclear') {
    return decision.review === 'accepted' ? 'Open (acknowledged)' : 'Unclear (pending)';
  }
  if (decision.finding.scope === 'excluded') {
    return decision.review === 'accepted' ? 'Confirmed exclusion' : 'Exclusion (pending)';
  }
  return decision.review === 'accepted' ? 'Confirmed' : 'Pending review';
}
