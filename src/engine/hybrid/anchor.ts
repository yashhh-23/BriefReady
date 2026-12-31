import { buildSourceSegments, type ProviderCandidate, type SourceSegment } from '../../../shared/analysis';
import { createQuoteMatcher, type QuoteMatch } from '../../../shared/quoteMatch';
import { getEnclosingClause, normalizeToken } from '../../domain/evidence';
import { isGroundedInRefs } from '../../domain/invariants';
import type { Span } from '../../domain/types';
import { classifySpanPolarity } from '../rules/polarity';

export interface AnchoredCandidate {
  candidate: ProviderCandidate;
  span: Span;
  clauseSpan: Span;
  enclosingText: string;
  /** 'exact' when the provider quote is verbatim, 'normalized' when whitespace, NFC or quote style differed. */
  matchKind?: 'exact' | 'normalized';
  /** The exact original source substring the span covers. Always shown to the reviewer instead of the model's copy. */
  originalQuote?: string;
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
    | 'PHASE_CONFLICT'
    | 'UNSUPPORTED_QUOTE_VALUE'
    | 'SLICE_MISMATCH';
}

const PHASE_WORDING_RE =
  /\b(phase[\s-]*(?:two|2|ii)|second[\s-]+phase|next\s+phase|later|future|afterwards?|after\s+launch|post[- ]launch|v2|version\s*2|follow[- ]up)\b/i;
const CONDITIONAL_OR_UNCERTAIN_RE =
  /\b(if|unless|maybe|perhaps|possibly|might|could|later|tbd|consider|depending)\b/i;
const PHASE_BOUNDARY_RE = /[,;:]|\b(?:and|but|then|while|whereas)\b/gi;
const NOT_ONLY_IDIOM_RE = /\bnot\s+only\b[\s\S]*\bbut\s+also\b/i;
const FLEXIBLE_RE = /\bno\s+rush\b|\bno\s+deadline\b|\bflexible\b/i;

/** The quote plus the words around it up to the nearest comma, semicolon, colon or coordinator inside its clause. */
function subClauseAround(source: string, clause: { start: number; end: number }, span: Span): string {
  const lastBoundary = (text: string) => {
    let end = 0;
    for (const m of text.matchAll(PHASE_BOUNDARY_RE)) end = m.index + m[0].length;
    return end;
  };
  const before = source.slice(clause.start, span.start);
  const after = source.slice(span.end, clause.end);
  const firstAfter = after.search(new RegExp(PHASE_BOUNDARY_RE.source, 'i'));
  return normalizeToken(
    `${before.slice(lastBoundary(before))}${source.slice(span.start, span.end)}${firstAfter < 0 ? after : after.slice(0, firstAfter)}`,
  );
}

const PHASE_BOUNDARY_RUN_RE = new RegExp(`(?:${PHASE_BOUNDARY_RE.source})(?:\\s*(?:${PHASE_BOUNDARY_RE.source}))*`, 'gi');
const CUE_FILLER_RE =
  /\b(?:is|are|will|be|to|come|comes|for|in|a|the|just|only|so|it|its|that|this|can|wait|waits|please|but|and|then)\b|[^\p{L}\p{N}\s]/giu;
const CLAUSE_MARKER_RE = /\b(?:will|would|shall|should|can|may|to|we|i|they|you|it|he|she|is|are|be|has|have|need|needs|want|wants|plan|plans)\b/i;

/**
 * True when wording after the quote's own sub-clause defers it: a cue-only fragment ("Payments, later.",
 * "Add a blog: phase two.", "Add a blog, but later.") or a cue ending a bare coordinated list
 * ("Build the blog and payments later."). A fragment with its own verb ("and will review feedback later") is a
 * separate statement and does not count.
 */
function trailingDeferral(source: string, clause: { end: number }, span: Span): boolean {
  const after = source.slice(span.end, clause.end);
  const first = after.search(new RegExp(PHASE_BOUNDARY_RE.source, 'i'));
  if (first < 0) return false;
  const rest = after.slice(first);
  const matches = [...rest.matchAll(PHASE_BOUNDARY_RUN_RE)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const start = m.index + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1]!.index : rest.length;
    const fragment = normalizeToken(rest.slice(start, end));
    const plainJoin = /^(?:and|then)$/i.test(m[0].trim());
    if (PHASE_WORDING_RE.test(fragment)) {
      const cueOnly = fragment.replace(new RegExp(PHASE_WORDING_RE.source, 'gi'), ' ').replace(CUE_FILLER_RE, ' ').trim() === '';
      if (cueOnly || (plainJoin && !CLAUSE_MARKER_RE.test(fragment))) return true;
      return false;
    }
    if (!plainJoin || CLAUSE_MARKER_RE.test(fragment)) return false;
  }
  return false;
}

/**
 * Anchor provider quotes strictly inside their declared segment (shared/quoteMatch: exact first, then the allowed
 * normalization with an offset map back to the original text).
 * - A quote that can still resolve to more than one place needs review and is not staged.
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

  // Per run only: the matcher builds each used segment's normalized form once and is dropped afterwards.
  const matcher = createQuoteMatcher();
  const lookupCache = new Map<string, QuoteMatch>();
  const anchored: AnchoredCandidate[] = [];
  const rejected: RejectedCandidate[] = [];

  for (const candidate of candidates) {
    const seg = segById.get(candidate.segmentId);
    if (!seg) {
      rejected.push({ candidate, reasonCode: 'INVALID_SEGMENT' });
      continue;
    }

    const cacheKey = `${candidate.segmentId}::${candidate.quote}`;
    let found = lookupCache.get(cacheKey);
    if (!found) {
      found = matcher.match(seg, candidate.quote);
      lookupCache.set(cacheKey, found);
    }

    if (found.status === 'absent') {
      rejected.push({ candidate, reasonCode: 'QUOTE_NOT_FOUND' });
      continue;
    }
    if (found.status === 'ambiguous') {
      rejected.push({ candidate, reasonCode: 'AMBIGUOUS_DUPLICATE_QUOTE' });
      continue;
    }

    const match = { start: seg.start + found.start, end: seg.start + found.end };
    const matchKind = found.kind;
    const originalQuote = source.slice(match.start, match.end);
    if (matchKind === 'exact' && originalQuote !== candidate.quote) {
      rejected.push({ candidate, reasonCode: 'SLICE_MISMATCH' });
      continue;
    }

    const span: Span = { revision, start: match.start, end: match.end };
    const clause = getEnclosingClause(source, span);
    const clauseSpan: Span = { revision, start: clause.start, end: clause.end };
    const clauseNorm = normalizeToken(clause.text);

    // B03 fix: verify the quoted span ACTUALLY supports the proposed value & subject!
    // Never accept an invented feature ("Stripe checkout") anchored to an unrelated quote ("map").
    // The value is grounded in the quoted span alone. Model-chosen labels (subject) never count as support.
    const valueGrounded = isGroundedInRefs(candidate.value, source, [span], candidate.field);
    const subjectGrounded =
      candidate.subject === 'scope_item' ||
      candidate.subject === 'project' ||
      candidate.subject === 'design' ||
      candidate.subject === 'currency' ||
      isGroundedInRefs(candidate.subject.replace(/_/g, ' '), source, [span, clauseSpan]);

    // A phase other than launch needs wording in the source that actually places the item in that phase.
    const phaseGrounded = candidate.phase === 'launch' || PHASE_WORDING_RE.test(clauseNorm);
    const quoteSubClause = subClauseAround(source, clause, span);

    // The reverse also holds: wording that places the item later or in another phase can never become a launch claim.
    const phaseConflict = candidate.phase === 'launch' &&
      (PHASE_WORDING_RE.test(quoteSubClause) || trailingDeferral(source, clause, span));
    if (phaseConflict) {
      rejected.push({ candidate, reasonCode: 'PHASE_CONFLICT' });
      continue;
    }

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
          matchKind,
          originalQuote,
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
          matchKind,
          originalQuote,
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
      matchKind,
      originalQuote,
    });
  }

  return { anchored, rejected };
}
