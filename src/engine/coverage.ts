import type { CoverageItem, FeaturePhrase, Span } from '../domain/types';
import { getEnclosingClause } from '../domain/evidence';

export interface CoverageInput {
  source: string;
  revision: number;
  phrases: readonly FeaturePhrase[];
  /** Evidence spans of every decision (any status). Wide clause explanations are included only if the decision uses them as evidence. */
  evidence: readonly Span[];
  ignoredIds: ReadonlySet<string>;
}

export function coverageItemId(revision: number, start: number, end: number): string {
  return `cov-${revision}-${start}-${end}`;
}

/** Sort and merge k evidence ranges: O(k log k). */
function mergeRanges(spans: readonly Span[], revision: number): Array<[number, number]> {
  const sorted = spans
    .filter((s) => s.revision === revision && s.end > s.start)
    .map((s): [number, number] => [s.start, s.end])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

function groupKey(label: string, phrase: FeaturePhrase): string {
  return `${label.toLowerCase().replace(/\s+/g, ' ')}|${phrase.phase}|${phrase.stance}`;
}

/**
 * Phrases not touched by any decision's evidence, one item per canonical wording. A phrase counts as covered when any
 * evidence range overlaps it, so a narrow evidence span ("menu") covers its phrase ("interactive menu") while an
 * unrelated phrase in the same sentence stays visible. Phrases are sorted by start, so one scan over the merged ranges
 * suffices after the sort.
 */
export function computeCoverage(input: CoverageInput): CoverageItem[] {
  const { source, revision, ignoredIds } = input;
  const ranges = mergeRanges(input.evidence, revision);
  const phrases = [...input.phrases].sort((a, b) => a.start - b.start || a.end - b.end);
  const groups = new Map<string, CoverageItem>();
  let r = 0;
  for (const p of phrases) {
    if (p.start < 0 || p.end > source.length || p.end <= p.start) continue;
    while (r < ranges.length && ranges[r]![1] <= p.start) r++;
    // Ranges are disjoint and sorted, so only the range at r can overlap [p.start, p.end).
    if (r < ranges.length && ranges[r]![0] < p.end) continue;
    const label = source.slice(p.start, p.end);
    const key = groupKey(label, p);
    const span: Span = { revision, start: p.start, end: p.end };
    const existing = groups.get(key);
    if (existing) {
      existing.occurrences.push(span);
      continue;
    }
    const id = coverageItemId(revision, p.start, p.end);
    groups.set(key, {
      id,
      span,
      label,
      context: getEnclosingClause(source, span).text,
      reason: p.reason,
      stance: p.stance,
      phase: p.phase,
      occurrences: [],
      ignored: ignoredIds.has(id),
    });
  }
  return [...groups.values()];
}
