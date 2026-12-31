import { normalizeToken } from '../domain/evidence';
import { topicKey, type CandidateFinding, type ProviderId, type Span } from '../domain/types';

export interface GroupedCandidate extends CandidateFinding {
  /** True if multiple incompatible confirmed values appeared for the same (field, subject, phase). */
  competingValues?: boolean;
}

function spanKey(s: Span): string {
  return `${s.revision}:${s.start}:${s.end}`;
}

/**
 * Group and deduplicate candidates by composite topic key (field, subject, phase).
 * Uses a Map + Set<spanKey> per group so duplicate merging runs in expected O(k + r)
 * rather than O(r^2) cloning and linear scanning.
 */
export function groupCandidates(candidates: CandidateFinding[]): GroupedCandidate[] {
  const byValueKey = new Map<string, { cand: CandidateFinding; refSet: Set<string>; refs: Span[] }>();
  const orderedKeys: string[] = [];

  for (const cand of candidates) {
    const tKey = topicKey(cand.topic);
    const valNorm = normalizeToken(cand.value.replace(/\s+/g, ' ').trim());
    const vKey = `${tKey}||${cand.kind}||${cand.scope ?? ''}||${valNorm}`;

    const existing = byValueKey.get(vKey);
    if (existing) {
      for (const ref of cand.refs) {
        const sk = spanKey(ref);
        if (!existing.refSet.has(sk)) {
          existing.refSet.add(sk);
          existing.refs.push(ref);
        }
      }
      if (cand.provenance) {
        const pSet = new Set<ProviderId>(existing.cand.provenance ?? ['local']);
        for (const p of cand.provenance) pSet.add(p);
        existing.cand.provenance = Array.from(pSet);
      }
      existing.cand.sourceOrder = Math.min(existing.cand.sourceOrder, cand.sourceOrder);
      continue;
    }

    const refSet = new Set<string>();
    const refs: Span[] = [];
    for (const ref of cand.refs) {
      const sk = spanKey(ref);
      if (!refSet.has(sk)) {
        refSet.add(sk);
        refs.push(ref);
      }
    }

    byValueKey.set(vKey, {
      cand: {
        ...cand,
        refs: refs as [Span, ...Span[]],
        provenance: cand.provenance ? [...cand.provenance] : ['local'],
      },
      refSet,
      refs,
    });
    orderedKeys.push(vKey);
  }

  const deduped: GroupedCandidate[] = orderedKeys.map((k) => {
    const entry = byValueKey.get(k)!;
    entry.cand.refs = entry.refs as [Span, ...Span[]];
    return entry.cand;
  });

  // Detect incompatible values inside the same single-valued topic group.
  const singleValuedFields = new Set(['page_count', 'date', 'budget']);
  const groupsByTopic = new Map<string, GroupedCandidate[]>();

  for (const item of deduped) {
    if (!singleValuedFields.has(item.topic.field)) continue;
    const key = topicKey(item.topic);
    const list = groupsByTopic.get(key) ?? [];
    list.push(item);
    groupsByTopic.set(key, list);
  }

  for (const [, items] of groupsByTopic) {
    const confirmedItems = items.filter((i) => i.kind === 'confirmed' && i.scope === 'included');
    if (confirmedItems.length <= 1) continue;

    // Never pick the last one silently — keep both pending as unclear for human resolution.
    for (const item of confirmedItems) {
      item.kind = 'unclear';
      item.competingValues = true;
      item.reasonCode = 'COMPETING_VALUES';
      item.reason = `Multiple competing values were stated for "${item.topic.subject}" (${item.topic.phase}). Select both quotes and mark disputed, or dismiss the superseded one.`;
      if (!item.questionTemplate) {
        const cleanVal = item.value.replace(/\s*\((?:launch|phase_two)\)\s*$/i, '');
        item.questionTemplate =
          item.topic.field === 'page_count'
            ? `Should ${item.topic.phase === 'phase_two' ? 'phase two' : 'launch'} include "${cleanVal}"? (Competing value detected — pair to dispute.)`
            : item.topic.field === 'date'
              ? `Should ${item.topic.subject} use "${cleanVal}"? (Competing value detected — pair to dispute.)`
              : `Should ${item.topic.subject} use "${cleanVal}"? (Competing value detected.)`;
      }
    }
  }

  return deduped;
}
