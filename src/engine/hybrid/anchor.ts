import { buildSourceSegments, type ProviderCandidate, type SourceSegment } from '../../../shared/analysis';
import { getEnclosingClause, normalizeToken } from '../../domain/evidence';
import type { Span } from '../../domain/types';

export interface AnchoredCandidate {
  candidate: ProviderCandidate;
  span: Span;
  clauseSpan: Span;
  enclosingText: string;
  /** True if the local context verifier downgraded a positive claim to unclear/excluded. */
  downgraded?: boolean;
  downgradeReason?: string;
}

export interface RejectedCandidate {
  candidate: ProviderCandidate;
  reasonCode:
    | 'INVALID_SEGMENT'
    | 'QUOTE_NOT_FOUND'
    | 'AMBIGUOUS_DUPLICATE_QUOTE'
    | 'POLARITY_CONFLICT_NEGATED'
    | 'SLICE_MISMATCH';
}

const NEGATION_CLAUSE_RE =
  /\b(no|not|without|exclude|excluding|skip|omit|avoid|never|don['\u2019]t|doesn['\u2019]t|didn['\u2019]t|won['\u2019]t|can['\u2019]t|cannot|do\s+not|will\s+not)\b/i;
const CONDITIONAL_OR_UNCERTAIN_RE =
  /\b(if|unless|maybe|perhaps|possibly|might|could|later|tbd|consider|depending)\b/i;
const NOT_ONLY_IDIOM_RE = /\bnot\s+only\b[\s\S]*\bbut\s+also\b/i;
const FLEXIBLE_RE = /\bno\s+rush\b|\bno\s+deadline\b|\bflexible\b/i;

/**
 * Anchor provider quotes strictly inside their declared segment using exact verbatim matching.
 * Stops on a second occurrence (ambiguous duplicate) so we never highlight the wrong instance.
 * Also verifies enclosing clause polarity/qualifiers so a model can never smuggle a negated
 * or conditional phrase into confirmed included scope.
 */
export function anchorProviderCandidates(
  source: string,
  revision: number,
  candidates: readonly ProviderCandidate[],
  precomputedSegments?: SourceSegment[],
): { anchored: AnchoredCandidate[]; rejected: RejectedCandidate[] } {
  const segments = precomputedSegments ?? buildSourceSegments(source);
  const segById = new Map<number, SourceSegment>();
  for (const s of segments) segById.set(s.segmentId, s);

  const lookupCache = new Map<string, { start: number; end: number } | 'not_found' | 'ambiguous'>();
  const anchored: AnchoredCandidate[] = [];
  const rejected: RejectedCandidate[] = [];

  for (const candidate of candidates) {
    const seg = segById.get(candidate.segmentId);
    if (!seg) {
      rejected.push({ candidate, reasonCode: 'INVALID_SEGMENT' });
      continue;
    }

    const cacheKey = `${candidate.segmentId}::${candidate.quote}`;
    let match = lookupCache.get(cacheKey);
    if (!match) {
      const firstIdx = seg.text.indexOf(candidate.quote);
      if (firstIdx < 0) {
        match = 'not_found';
      } else {
        const secondIdx = seg.text.indexOf(candidate.quote, firstIdx + 1);
        if (secondIdx >= 0) {
          match = 'ambiguous';
        } else {
          match = {
            start: seg.start + firstIdx,
            end: seg.start + firstIdx + candidate.quote.length,
          };
        }
      }
      lookupCache.set(cacheKey, match);
    }

    if (match === 'not_found') {
      rejected.push({ candidate, reasonCode: 'QUOTE_NOT_FOUND' });
      continue;
    }
    if (match === 'ambiguous') {
      rejected.push({ candidate, reasonCode: 'AMBIGUOUS_DUPLICATE_QUOTE' });
      continue;
    }

    // Verify exact round-trip slicing on the immutable source string.
    if (source.slice(match.start, match.end) !== candidate.quote) {
      rejected.push({ candidate, reasonCode: 'SLICE_MISMATCH' });
      continue;
    }

    const span: Span = { revision, start: match.start, end: match.end };
    const clause = getEnclosingClause(source, span);
    const clauseSpan: Span = { revision, start: clause.start, end: clause.end };
    const clauseNorm = normalizeToken(clause.text);

    // Context safety gate: block positive "included" claim inside a negated clause.
    if (candidate.polarity === 'included') {
      const isIdiom = NOT_ONLY_IDIOM_RE.test(clauseNorm);
      const isFlex = FLEXIBLE_RE.test(clauseNorm);
      if (!isIdiom && !isFlex && NEGATION_CLAUSE_RE.test(clauseNorm)) {
        // Never emit a positive task from a negated clause!
        rejected.push({ candidate, reasonCode: 'POLARITY_CONFLICT_NEGATED' });
        continue;
      }
      if (CONDITIONAL_OR_UNCERTAIN_RE.test(clauseNorm)) {
        anchored.push({
          candidate: { ...candidate, polarity: 'unclear' },
          span,
          clauseSpan,
          enclosingText: clause.text,
          downgraded: true,
          downgradeReason: 'Downgraded to unclear because the surrounding clause uses conditional or tentative wording.',
        });
        continue;
      }
    }

    anchored.push({
      candidate,
      span,
      clauseSpan,
      enclosingText: clause.text,
    });
  }

  return { anchored, rejected };
}
