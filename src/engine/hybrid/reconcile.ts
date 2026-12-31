import type { ProviderGap, ProviderName } from '../../../shared/analysis';
import { normalizeToken } from '../../domain/evidence';
import {
  topicKey,
  type Decision,
  type Finding,
  type QuestionCategory,
  type StagedSuggestion,
} from '../../domain/types';
import type { AnchoredCandidate } from './anchor';

function categoryForField(field: string): QuestionCategory {
  if (field === 'ownership') return 'dependencies';
  if (field === 'date' || field === 'timing_flexible') return 'timing';
  if (field === 'acceptance') return 'acceptance';
  if (field === 'design_direction') return 'preferences';
  return 'scope';
}

/**
 * Reconcile verified, anchored AI candidates and gaps against existing local decisions.
 * - H03 fix: deduplicates identical incoming rows before staging.
 * - Requires exact compatible occurrence for corroboration.
 * - Preserves validated gap question templates (H04).
 */
export function reconcileHybridSuggestions(args: {
  existingDecisions: readonly Decision[];
  provider: ProviderName;
  anchored: readonly AnchoredCandidate[];
  gaps: readonly ProviderGap[];
  runId: string;
}): StagedSuggestion[] {
  const { existingDecisions, provider, anchored, gaps, runId } = args;
  const staged: StagedSuggestion[] = [];
  const seenIncoming = new Set<string>();
  const seenGapTopics = new Set<string>();
  let seq = 0;

  const byTopic = new Map<string, Decision[]>();
  for (const d of existingDecisions) {
    const key = topicKey(d.finding.topic);
    const list = byTopic.get(key) ?? [];
    list.push(d);
    byTopic.set(key, list);
  }

  for (const item of anchored) {
    const { candidate, span, clauseSpan, downgraded, downgradeReason } = item;
    const tKey = topicKey({
      field: candidate.field,
      subject: candidate.subject,
      phase: candidate.phase,
    });
    const normVal = normalizeToken(candidate.value.replace(/\s+/g, ' ').trim());
    // H03: dedup identical incoming rows (same topic, polarity, value, phase, span)
    const incomingKey = `${tKey}||${candidate.polarity}||${normVal}||${span.start}:${span.end}`;
    if (seenIncoming.has(incomingKey)) continue;
    seenIncoming.add(incomingKey);

    const matches = byTopic.get(tKey) ?? [];
    const category = categoryForField(candidate.field);

    // Require compatible polarity, value, AND overlapping/identical span for corroboration.
    const exactMatch = matches.find((d) => {
      if (d.finding.kind === 'missing') return false;
      const samePolarity =
        (candidate.polarity === 'unclear' && d.finding.kind === 'unclear') ||
        (candidate.polarity !== 'unclear' &&
          d.finding.kind === 'confirmed' &&
          d.finding.scope === candidate.polarity);
      if (!samePolarity) return false;
      const valB = normalizeToken(
        d.finding.kind === 'confirmed' ? d.finding.value : d.finding.value ?? '',
      );
      const valCompatible = normVal === valB || valB === `excluded: ${normVal}` || valB.includes(normVal);
      const spanMatches = d.finding.refs.some(
        (r) => r.revision === span.revision && r.start <= span.end && r.end >= span.start,
      );
      return valCompatible && spanMatches;
    });

    if (exactMatch) {
      if (!exactMatch.provenance?.includes(provider)) {
        staged.push({
          id: `sug-${runId}-${++seq}`,
          provider,
          action: 'corroborate',
          targetDecisionId: exactMatch.id,
          targetValueSnapshot:
            exactMatch.editedValue ??
            (exactMatch.finding.kind === 'confirmed'
              ? exactMatch.finding.value
              : exactMatch.finding.kind === 'unclear'
                ? exactMatch.finding.value ?? ''
                : ''),
          finding: exactMatch.finding,
          category,
          quote: candidate.quote,
          reason: `Corroborated by ${provider} with exact quote match.`,
          clauseSpan,
          selected: true,
        });
      }
      continue;
    }

    const conflicting = matches.find((d) => d.finding.kind === 'confirmed' && d.review !== 'dismissed');
    if (conflicting) {
      const unclearFinding: Finding = {
        kind: 'unclear',
        topic: conflicting.finding.topic,
        refs:
          conflicting.finding.kind !== 'missing'
            ? [conflicting.finding.refs[0], span]
            : [span],
        reason: `${provider} proposed "${candidate.value}" (${candidate.polarity}), which differs from the local reading.`,
        reasonCode: 'HYBRID_DISAGREEMENT',
        value: candidate.value,
        ...(candidate.question ? { questionTemplate: candidate.question } : {}),
      };
      staged.push({
        id: `sug-${runId}-${++seq}`,
        provider,
        action: 'flag_unclear',
        targetDecisionId: conflicting.id,
        targetValueSnapshot:
          conflicting.editedValue ??
          (conflicting.finding.kind === 'confirmed' ? conflicting.finding.value : ''),
        finding: unclearFinding,
        category,
        quote: candidate.quote,
        reason: unclearFinding.reason,
        ...(candidate.question ? { questionTemplate: candidate.question } : {}),
        clauseSpan,
        selected: false,
      });
      continue;
    }

    const newFinding: Finding =
      candidate.polarity === 'unclear' || downgraded
        ? {
            kind: 'unclear',
            topic: { field: candidate.field, subject: candidate.subject, phase: candidate.phase },
            refs: [span],
            reason: downgradeReason ?? `Flagged unclear by ${provider} from exact client wording.`,
            reasonCode: downgraded ? 'HYBRID_DOWNGRADED_UNCLEAR' : 'HYBRID_UNCLEAR',
            value: candidate.value,
            ...(candidate.question ? { questionTemplate: candidate.question } : {}),
          }
        : {
            kind: 'confirmed',
            topic: { field: candidate.field, subject: candidate.subject, phase: candidate.phase },
            refs: [span],
            scope: candidate.polarity,
            value: candidate.value,
            reasonCode: candidate.polarity === 'excluded' ? 'HYBRID_EXCLUSION' : 'HYBRID_SUGGESTION',
            explanation: `Proposed by ${provider} and verified against exact quote.`,
          };

    staged.push({
      id: `sug-${runId}-${++seq}`,
      provider,
      action: 'add',
      finding: newFinding,
      category,
      quote: candidate.quote,
      reason:
        newFinding.kind === 'unclear'
          ? newFinding.reason
          : newFinding.explanation ?? `Proposed by ${provider}.`,
      ...(candidate.question ? { questionTemplate: candidate.question } : {}),
      clauseSpan,
      selected: false,
    });
  }

  for (const gap of gaps) {
    const key = topicKey({ field: gap.field, subject: gap.subject, phase: gap.phase });
    if (byTopic.has(key) || seenGapTopics.has(key)) continue;
    seenGapTopics.add(key);

    staged.push({
      id: `sug-${runId}-${++seq}`,
      provider,
      action: 'add_gap',
      finding: {
        kind: 'missing',
        topic: { field: gap.field, subject: gap.subject, phase: gap.phase },
        reason: gap.reason,
        reasonCode: 'HYBRID_GAP_SUGGESTION',
        questionTemplate: gap.question,
      },
      category: categoryForField(gap.field),
      quote: '',
      reason: gap.reason,
      questionTemplate: gap.question,
      selected: false,
    });
  }

  return staged;
}
