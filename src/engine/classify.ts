import type { Decision, Finding } from '../domain/types';
import type { GroupedCandidate } from './group';

/**
 * Convert grouped candidates into pending Decision records with stable session-local IDs.
 * Every auto-extracted finding ALWAYS starts in `pending` state.
 */
export function classifyToDecisions(
  candidates: GroupedCandidate[],
  nextId: () => string,
): Decision[] {
  const sorted = [...candidates].sort((a, b) => a.sourceOrder - b.sourceOrder);
  return sorted.map((cand) => {
    let finding: Finding;
    if (cand.kind === 'confirmed' && cand.scope) {
      finding = {
        kind: 'confirmed',
        topic: cand.topic,
        refs: cand.refs,
        scope: cand.scope,
        value: cand.value,
        reasonCode: cand.reasonCode,
        ...(cand.explanation ? { explanation: cand.explanation } : {}),
      };
    } else {
      finding = {
        kind: 'unclear',
        topic: cand.topic,
        refs: cand.refs,
        reason: cand.reason,
        reasonCode: cand.reasonCode,
        value: cand.value,
        ...(cand.questionTemplate ? { questionTemplate: cand.questionTemplate } : {}),
      };
    }

    return {
      id: nextId(),
      finding,
      review: 'pending',
      sourceOrder: cand.sourceOrder,
      category: cand.category,
      origin: 'auto',
      provenance: cand.provenance ?? ['local'],
      ...(cand.clauseSpan ? { clauseSpan: cand.clauseSpan } : {}),
      ...(cand.polarityConflict ? { polarityConflict: true } : {}),
    };
  });
}
