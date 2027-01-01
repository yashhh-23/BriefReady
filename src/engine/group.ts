import { normalizeToken } from '../domain/evidence';
import { amountIdentity, findCurrencies } from '../domain/quantities';
import { topicKey, type CandidateFinding, type ProviderId, type Span } from '../domain/types';

export interface GroupedCandidate extends CandidateFinding {
  competingValues?: boolean;
  polarityConflict?: boolean;
}

function spanKey(s: Span): string {
  return `${s.revision}:${s.start}:${s.end}`;
}

function subjectPhaseKey(item: CandidateFinding): string {
  return `${normalizeToken(item.topic.subject)}|${item.topic.phase}`;
}

const PERIOD_IN_VALUE_RE = /\b(?:per|a|every|each)\s+(month|year|annum|week|quarter)\b|\b(monthly|yearly|annually|quarterly|weekly)\b/i;

/**
 * Dedup identity of a candidate's value. Equivalent budget amounts ("Rs. 50,000", "50000 rupees") are one value, so
 * two spellings of the same amount merge into one finding instead of competing.
 */
function valueIdentity(item: CandidateFinding): string {
  if (item.topic.field === 'budget') {
    const amount = amountIdentity(item.value);
    if (amount !== null) return `${amount}|${PERIOD_IN_VALUE_RE.exec(item.value)?.[0]?.toLowerCase() ?? ''}`;
  }
  return normalizeToken(item.value.replace(/\s+/g, ' ').trim());
}

/**
 * Candidates compete only within the same topic and phase. Budgets also need the same currency and billing period:
 * "$500" and "₹50,000" are never compared as raw figures, and a monthly figure never competes with a one-off one.
 */
function comparisonKey(item: CandidateFinding): string {
  const base = topicKey(item.topic);
  if (item.topic.field !== 'budget') return base;
  const currency = [...findCurrencies(item.value)].sort().join('+');
  const period = PERIOD_IN_VALUE_RE.exec(item.value)?.[0]?.toLowerCase() ?? '';
  return `${base}|${currency}|${period}`;
}

/**
 * Group and deduplicate candidates in expected O(k + r) using Map + Set<spanKey>.
 * - B02 fix: detects opposite included/excluded claims for the SAME subject & phase
 *   (e.g. "No map. Include a map.") and downgrades BOTH to `unclear` with `polarityConflict: true`.
 * - H12 fix: neutral client-facing question templates (no internal "pair to dispute" instructions).
 */
export function groupCandidates(candidates: CandidateFinding[]): GroupedCandidate[] {
  const byValueKey = new Map<string, { cand: CandidateFinding; refSet: Set<string>; refs: Span[] }>();
  const orderedKeys: string[] = [];

  for (const cand of candidates) {
    const tKey = topicKey(cand.topic);
    const valNorm = valueIdentity(cand);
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

  // 1. B02: Cross-field polarity contradiction check ("No map. Include a map." in same phase).
  const bySubjectPhase = new Map<string, GroupedCandidate[]>();
  for (const item of deduped) {
    if (item.kind !== 'confirmed') continue;
    const isScopeField =
      item.topic.field === 'feature' ||
      item.topic.field === 'deliverable' ||
      item.topic.field === 'exclusion';
    if (!isScopeField) continue;
    const key = subjectPhaseKey(item);
    const list = bySubjectPhase.get(key) ?? [];
    list.push(item);
    bySubjectPhase.set(key, list);
  }

  for (const [, items] of bySubjectPhase) {
    const hasIncluded = items.some((i) => i.scope === 'included');
    const hasExcluded = items.some((i) => i.scope === 'excluded');
    if (hasIncluded && hasExcluded) {
      for (const item of items) {
        const subjectLabel = item.topic.subject.replace(/_/g, ' ');
        item.kind = 'unclear';
        item.polarityConflict = true;
        item.reasonCode = 'POLARITY_CONFLICT';
        item.reason = `Conflicting statements were found for "${subjectLabel}" (both included and excluded in ${item.topic.phase}). Confirm which applies before exporting.`;
        item.questionTemplate = `Your message both includes and excludes "${subjectLabel}" for ${item.topic.phase === 'phase_two' ? 'phase two' : 'launch'}. Should it be included?`;
      }
    }
  }

  // 2. Single-valued competing values check (page_count, date, budget).
  const singleValuedFields = new Set(['page_count', 'date', 'budget']);
  const groupsByTopic = new Map<string, GroupedCandidate[]>();

  for (const item of deduped) {
    if (!singleValuedFields.has(item.topic.field)) continue;
    const key = comparisonKey(item);
    const list = groupsByTopic.get(key) ?? [];
    list.push(item);
    groupsByTopic.set(key, list);
  }

  for (const [, items] of groupsByTopic) {
    const confirmedItems = items.filter((i) => i.kind === 'confirmed' && i.scope === 'included');
    if (confirmedItems.length <= 1) continue;

    for (const item of confirmedItems) {
      item.kind = 'unclear';
      item.competingValues = true;
      item.reasonCode = 'COMPETING_VALUES';
      item.reason = `Multiple competing values were stated for "${item.topic.subject}" (${item.topic.phase}). Resolve which one applies before exporting.`;
      if (!item.questionTemplate) {
        const cleanVal = item.value.replace(/\s*\((?:launch|phase_two)\)\s*$/i, '');
        // H12: neutral client-facing wording (no internal "pair to dispute" instruction).
        item.questionTemplate =
          item.topic.field === 'page_count'
            ? `Should ${item.topic.phase === 'phase_two' ? 'phase two' : 'launch'} include "${cleanVal}"?`
            : item.topic.field === 'date'
              ? `Should ${item.topic.subject} use "${cleanVal}"?`
              : `Should ${item.topic.subject} use "${cleanVal}"?`;
      }
    }
  }

  return deduped;
}
