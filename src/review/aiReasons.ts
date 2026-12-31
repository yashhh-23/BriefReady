/**
 * Plain-language reasons for AI claims that were not staged. Keyed by the rejection code so the banner
 * never has to show provider text. React-free.
 */
const REASONS: Record<string, string> = {
  QUOTE_NOT_FOUND: 'The quoted words are not in the request.',
  AMBIGUOUS_DUPLICATE_QUOTE: 'The quote appears more than once, so it cannot point to one place.',
  INVALID_SEGMENT: 'The quote was attributed to a part of the request that does not exist.',
  UNSUPPORTED_QUOTE_VALUE: 'The proposed wording says more than the quote does.',
  POLARITY_CONFLICT_NEGATED: 'The request rules this item out, but the AI listed it as included.',
  NO_NEGATIVE_EVIDENCE: 'The request has no wording that rules this item out.',
  PHASE_CONFLICT: 'The request puts this item later or in another phase, not at launch.',
  SLICE_MISMATCH: 'The quote did not match the request text.',
};

const FALLBACK_REASON = 'The claim could not be checked against the request.';

export function describeRejectionReason(code: string): string {
  return REASONS[code] ?? FALLBACK_REASON;
}

/** Group rejection codes into stable, count-sorted entries (highest count first, then code). */
export function summarizeRejections(codes: readonly string[]): { code: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}
