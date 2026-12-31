import { buildSourceSegments, type ProviderCandidate, type SourceSegment } from '../../../shared/analysis';
import { getEnclosingClause, normalizeToken } from '../../domain/evidence';
import { isGroundedInRefs } from '../../domain/invariants';
import type { Span } from '../../domain/types';
import { classifySpanPolarity } from '../rules/polarity';

export interface AnchoredCandidate {
  candidate: ProviderCandidate;
  span: Span;
  clauseSpan: Span;
  enclosingText: string;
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
    | 'NO_NEGATIVE_EVIDENCE'
    | 'UNSUPPORTED_QUOTE_VALUE'
    | 'SLICE_MISMATCH';
}

const PHASE_WORDING_RE =
  /\b(phase\s*(?:two|2|ii)|second\s+phase|next\s+phase|later|future|afterwards?|after\s+launch|post[- ]launch|v2|version\s*2|follow[- ]up)\b/i;
const CONDITIONAL_OR_UNCERTAIN_RE =
  /\b(if|unless|maybe|perhaps|possibly|might|could|later|tbd|consider|depending)\b/i;
const NOT_ONLY_IDIOM_RE = /\bnot\s+only\b[\s\S]*\bbut\s+also\b/i;
const FLEXIBLE_RE = /\bno\s+rush\b|\bno\s+deadline\b|\bflexible\b/i;

/**
 * Anchor provider quotes strictly inside their declared segment using exact verbatim matching.
 * - Stops on a second occurrence (ambiguous duplicate).
 * - B03 fix: requires semantic grounding between the candidate's subject/value and the
 *   actual quoted words / enclosing clause (e.g. rejects "Stripe checkout" anchored to "map").
 * - Rejects positive "included" claims inside negated clauses; downgrades conditional claims.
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

    if (source.slice(match.start, match.end) !== candidate.quote) {
      rejected.push({ candidate, reasonCode: 'SLICE_MISMATCH' });
      continue;
    }

    const span: Span = { revision, start: match.start, end: match.end };
    const clause = getEnclosingClause(source, span);
    const clauseSpan: Span = { revision, start: clause.start, end: clause.end };
    const clauseNorm = normalizeToken(clause.text);

    // B03 fix: verify the quoted span ACTUALLY supports the proposed value & subject!
    // Never accept an invented feature ("Stripe checkout") anchored to an unrelated quote ("map").
    const valueGrounded = isGroundedInRefs(
      candidate.value,
      source,
      [span],
      `${candidate.field} ${candidate.subject.replace(/_/g, ' ')}`,
    );
    const subjectGrounded =
      candidate.subject === 'scope_item' ||
      candidate.subject === 'project' ||
      candidate.subject === 'design' ||
      candidate.subject === 'currency' ||
      isGroundedInRefs(candidate.subject.replace(/_/g, ' '), source, [span, clauseSpan]);

    // A phase other than launch needs wording in the source that actually places the item in that phase.
    const phaseGrounded = candidate.phase === 'launch' || PHASE_WORDING_RE.test(clauseNorm);

    if (!valueGrounded || !subjectGrounded || !phaseGrounded) {
      rejected.push({ candidate, reasonCode: 'UNSUPPORTED_QUOTE_VALUE' });
      continue;
    }

    // An exclusion claim needs actual negative wording in its own sub-clause (P1-6). The same cue rules as the local
    // engine decide, so "Build a website with a map." can never yield an excluded "map".
    if (candidate.polarity === 'excluded' || candidate.field === 'exclusion') {
      if (candidate.polarity !== 'excluded' || classifySpanPolarity(source, span) !== 'excluded') {
        rejected.push({ candidate, reasonCode: 'NO_NEGATIVE_EVIDENCE' });
        continue;
      }
    }

    if (candidate.polarity === 'included') {
      const isIdiom = NOT_ONLY_IDIOM_RE.test(clauseNorm);
      const isFlex = FLEXIBLE_RE.test(clauseNorm);
      // Same cue rules as the local engine, applied to the sub-clause that holds the quote:
      // "out of scope", "excluded", "except", "leave out", "is not required" and trailing "no X" reject
      // an included claim, while "not out of scope" does not.
      const spanPolarity = isIdiom || isFlex ? 'included' : classifySpanPolarity(source, span);
      if (spanPolarity === 'excluded') {
        rejected.push({ candidate, reasonCode: 'POLARITY_CONFLICT_NEGATED' });
        continue;
      }
      if (spanPolarity === 'inquiry') {
        anchored.push({
          candidate: { ...candidate, polarity: 'unclear' },
          span,
          clauseSpan,
          enclosingText: clause.text,
          downgraded: true,
          downgradeReason: 'Downgraded to unclear because the quote appears in a question, not a commitment.',
        });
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
