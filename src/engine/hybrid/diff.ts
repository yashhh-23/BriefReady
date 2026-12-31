import type { Decision, StagedSuggestion } from '../../domain/types';

export interface SuggestionDiffSummary {
  badge: string;
  title: string;
  detail: string;
  hasConcurrentEdit: boolean;
}

/**
 * Produce a human-readable, non-destructive summary of what applying a staged
 * suggestion will change relative to the reviewer's current decision state.
 */
export function describeSuggestionDiff(
  suggestion: StagedSuggestion,
  currentById: Record<string, Decision>,
): SuggestionDiffSummary {
  const target = suggestion.targetDecisionId ? currentById[suggestion.targetDecisionId] : undefined;
  const currentText = target
    ? target.editedValue ??
      (target.finding.kind === 'confirmed'
        ? target.finding.value
        : target.finding.kind === 'unclear'
          ? target.finding.value ?? ''
          : target.finding.reason)
    : undefined;
  const hasConcurrentEdit = Boolean(
    target &&
      suggestion.targetValueSnapshot !== undefined &&
      currentText !== suggestion.targetValueSnapshot,
  );

  if (suggestion.action === 'corroborate') {
    return {
      badge: `Matches ${suggestion.provider}`,
      title: currentText || suggestion.quote,
      detail: `Adds ${suggestion.provider} as corroborating provenance without changing your review status.`,
      hasConcurrentEdit,
    };
  }
  if (suggestion.action === 'flag_unclear') {
    return {
      badge: 'Differs from local',
      title: suggestion.finding.kind === 'unclear' ? suggestion.finding.value ?? suggestion.quote : suggestion.quote,
      detail: hasConcurrentEdit
        ? 'You edited this item while AI ran — applying will leave your edit intact and mark it for review.'
        : suggestion.reason,
      hasConcurrentEdit,
    };
  }
  if (suggestion.action === 'add_gap') {
    return {
      badge: 'Suggested gap',
      title: `${suggestion.finding.topic.field} · ${suggestion.finding.topic.subject}`,
      detail: suggestion.reason,
      hasConcurrentEdit: false,
    };
  }
  return {
    badge: suggestion.finding.kind === 'confirmed' && suggestion.finding.scope === 'excluded'
      ? 'Suggested exclusion'
      : suggestion.finding.kind === 'unclear'
        ? 'Suggested unclear'
        : 'New finding',
    title: suggestion.finding.kind === 'confirmed'
      ? suggestion.finding.value
      : suggestion.finding.kind === 'unclear'
        ? suggestion.finding.value ?? suggestion.quote
        : suggestion.quote,
    detail: suggestion.reason,
    hasConcurrentEdit: false,
  };
}
