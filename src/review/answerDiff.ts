import { canonicalSubject, sliceSpan } from '../domain/evidence';
import type { Decision } from '../domain/types';
import { getDisplayWording, formatTopicLabel } from './selectors';
import type { ReviewState } from './actions';

export interface AnswerDiffItem {
  key: string;
  label: string;
  detail: string;
  quotes: string[];
  pending: boolean;
}

export interface AnswerDiff {
  added: AnswerDiffItem[];
  changed: AnswerDiffItem[];
  resolved: AnswerDiffItem[];
  stillOpen: AnswerDiffItem[];
  needsReview: AnswerDiffItem[];
}

function semanticKey(d: Decision): string {
  const { field, subject, phase } = d.finding.topic;
  return `${field}|${canonicalSubject(subject)}|${phase}`;
}

function quotesOf(d: Decision, source: string): string[] {
  if (d.finding.kind === 'missing') return [];
  return d.finding.refs.map((r) => sliceSpan(source, r)).filter((q) => q.length > 0);
}

/**
 * Pure O(n + r) semantic comparison between the current review state and a simulated candidate review.
 * Separates newly proposed confirmed facts (`added`), modified items (`changed`), open topics answered by
 * the candidate reply (`resolved`), topics that remain open (`stillOpen`), and unclear/conflicting items
 * (`needsReview`). Never mutates either state.
 */
export function diffAnswerStates(before: ReviewState, after: ReviewState): AnswerDiff {
  const beforeSource = before.analyzedSource ?? '';
  const afterSource = after.analyzedSource ?? '';

  const beforeByKey = new Map<string, Decision[]>();
  for (const id of before.orderedIds) {
    const d = before.byId[id];
    if (!d || d.review === 'dismissed') continue;
    const k = semanticKey(d);
    const list = beforeByKey.get(k) ?? [];
    list.push(d);
    beforeByKey.set(k, list);
  }

  const afterByKey = new Map<string, Decision[]>();
  for (const id of after.orderedIds) {
    const d = after.byId[id];
    if (!d || d.review === 'dismissed') continue;
    const k = semanticKey(d);
    const list = afterByKey.get(k) ?? [];
    list.push(d);
    afterByKey.set(k, list);
  }

  const added: AnswerDiffItem[] = [];
  const changed: AnswerDiffItem[] = [];
  const resolved: AnswerDiffItem[] = [];
  const stillOpen: AnswerDiffItem[] = [];
  const needsReview: AnswerDiffItem[] = [];

  for (const [k, afterList] of afterByKey) {
    const beforeList = beforeByKey.get(k) ?? [];
    const lead = afterList[0]!;
    const leadWording = getDisplayWording(lead);
    const quotes = afterList.flatMap((d) => quotesOf(d, afterSource));
    const uniqueQuotes = Array.from(new Set(quotes));

    const wasOpen = beforeList.some((d) => d.finding.kind === 'missing' || d.finding.kind === 'unclear');
    const nowOpen = afterList.some((d) => d.finding.kind === 'missing' || d.finding.kind === 'unclear');
    const nowConfirmed = afterList.some((d) => d.finding.kind === 'confirmed');
    const nowUnclear = afterList.some((d) => d.finding.kind === 'unclear');

    if (beforeList.length === 0) {
      if (nowUnclear) {
        needsReview.push({
          key: k,
          label: formatTopicLabel(lead),
          detail: lead.finding.kind === 'unclear' ? lead.finding.reason : leadWording,
          quotes: uniqueQuotes,
          pending: true,
        });
      } else if (nowConfirmed) {
        added.push({
          key: k,
          label: leadWording,
          detail:
            lead.finding.kind === 'confirmed' && lead.finding.scope === 'excluded'
              ? 'Proposed exclusion (pending your review)'
              : 'Proposed from reply (pending your approval)',
          quotes: uniqueQuotes,
          pending: lead.review === 'pending',
        });
      } else {
        stillOpen.push({
          key: k,
          label: formatTopicLabel(lead),
          detail: lead.finding.kind === 'missing' ? lead.finding.reason : leadWording,
          quotes: uniqueQuotes,
          pending: true,
        });
      }
      continue;
    }

    // Topic existed before.
    if (wasOpen && !nowOpen && nowConfirmed) {
      resolved.push({
        key: k,
        label: formatTopicLabel(lead),
        detail: `Proposed answer: ${leadWording} (accept after applying to confirm)`,
        quotes: uniqueQuotes,
        pending: lead.review === 'pending',
      });
      continue;
    }

    if (nowUnclear) {
      const beforeLead = beforeList[0]!;
      const beforeWording = getDisplayWording(beforeLead);
      const changedText =
        beforeLead.finding.kind !== lead.finding.kind ||
        beforeWording !== leadWording ||
        beforeList.length !== afterList.length;
      if (changedText) {
        needsReview.push({
          key: k,
          label: formatTopicLabel(lead),
          detail: lead.finding.kind === 'unclear' ? lead.finding.reason : leadWording,
          quotes: uniqueQuotes,
          pending: true,
        });
      } else {
        stillOpen.push({
          key: k,
          label: formatTopicLabel(lead),
          detail: lead.finding.kind === 'unclear' ? lead.finding.reason : leadWording,
          quotes: uniqueQuotes,
          pending: true,
        });
      }
      continue;
    }

    if (nowOpen) {
      stillOpen.push({
        key: k,
        label: formatTopicLabel(lead),
        detail: lead.finding.kind === 'missing' ? lead.finding.reason : leadWording,
        quotes: uniqueQuotes,
        pending: true,
      });
      continue;
    }

    const beforeLead = beforeList[0]!;
    const beforeWording = getDisplayWording(beforeLead);
    const beforeQuotes = Array.from(new Set(beforeList.flatMap((d) => quotesOf(d, beforeSource))));
    if (
      beforeLead.finding.kind !== lead.finding.kind ||
      beforeWording !== leadWording ||
      uniqueQuotes.length !== beforeQuotes.length
    ) {
      changed.push({
        key: k,
        label: formatTopicLabel(lead),
        detail: `Updated from "${beforeWording}" to "${leadWording}"`,
        quotes: uniqueQuotes,
        pending: lead.review === 'pending',
      });
    }
  }

  // Also capture open items from `before` that were completely superseded/retired in `after`.
  for (const [k, beforeList] of beforeByKey) {
    if (afterByKey.has(k)) continue;
    const wasOpen = beforeList.some((d) => d.finding.kind === 'missing' || d.finding.kind === 'unclear');
    if (wasOpen) {
      const lead = beforeList[0]!;
      resolved.push({
        key: k,
        label: formatTopicLabel(lead),
        detail: 'No longer open after applying this reply.',
        quotes: beforeList.flatMap((d) => quotesOf(d, beforeSource)),
        pending: false,
      });
    }
  }

  return { added, changed, resolved, stillOpen, needsReview };
}
