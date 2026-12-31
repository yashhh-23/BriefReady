import { describe, expect, it } from 'vitest';
import type { ProviderCandidate } from '../../shared/analysis';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { anchorProviderCandidates } from '../../src/engine/hybrid/anchor';
import { reconcileHybridSuggestions } from '../../src/engine/hybrid/reconcile';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';

const loaded = loadProfile('website');
if (!loaded.ok) throw new Error('website profile failed');
const profile = loaded.profile;
const segmenter = createIntlSegmenter();

type Outcome = 'rejected' | 'held' | 'accepted';

/** Run one synthetic provider claim through anchoring, reconciliation and the apply step. */
function judge(source: string, candidate: ProviderCandidate): { outcome: Outcome; reason?: string | undefined } {
  const result = analyzeRequest({ source, revision: 1, profile, segmenter });
  const { anchored, rejected } = anchorProviderCandidates(source, 1, [candidate]);
  if (anchored.length === 0) return { outcome: 'rejected', reason: rejected[0]?.reasonCode };

  const suggestions = reconcileHybridSuggestions({
    existingDecisions: [],
    provider: 'groq',
    anchored,
    gaps: [],
    runId: 'run_1',
  });
  let state = reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: { ...result, decisions: [] },
    nextSeq: 0,
  });
  state = reviewReducer(state, { type: 'SET_ANALYSIS_MODE', sessionId: 1, mode: 'assisted' });
  state = reviewReducer(state, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run_1' });
  state = reviewReducer(state, {
    type: 'AI_STAGED',
    sessionId: 1,
    runId: 'run_1',
    revision: 1,
    profileId: 'website',
    profileVersion: result.profileVersion,
    banner: { status: 'ready', provider: 'groq', message: null },
    suggestions,
  });
  for (const s of state.stagedSuggestions) {
    state = reviewReducer(state, { type: 'APPLY_SUGGESTION', sessionId: 1, suggestionId: s.id });
  }
  const added = state.orderedIds.map((id) => state.byId[id]!).filter(Boolean);
  const okIncluded = added.some(
    (d) =>
      d.finding.kind === 'confirmed' &&
      d.finding.scope === 'included' &&
      d.finding.topic.phase === candidate.phase &&
      !d.unsupportedEdit &&
      !d.polarityConflict,
  );
  if (okIncluded && candidate.polarity === 'included') {
    // Bulk confirm must be willing to take a verified claim and nothing else.
    return { outcome: 'accepted' };
  }
  return { outcome: 'held' };
}

const base = { field: 'budget', subject: 'project', phase: 'launch', polarity: 'included', segmentId: 0, question: '' } as const;

describe('AI claim regression pairs (quote support, value support, polarity, phase)', () => {
  it('accepts INR 150000 when the quote says ₹1.5 lakh', () => {
    const r = judge('Our budget is ₹1.5 lakh for the site.', {
      ...base,
      value: 'INR 150000',
      quote: '₹1.5 lakh',
    });
    expect(r.outcome).toBe('accepted');
  });

  it('rejects a different amount than the quote supports', () => {
    const r = judge('Our budget is ₹1.5 lakh for the site.', { ...base, value: 'INR 200000', quote: '₹1.5 lakh' });
    expect(r.outcome).toBe('rejected');
  });

  it('does not turn a monthly amount into a total', () => {
    const source = 'Hosting costs ₹2,500 per month.';
    for (const value of ['INR 2,500 total', 'INR 30000 per year', 'INR 2500 one-time']) {
      const r = judge(source, { ...base, field: 'price', subject: 'hosting', value, quote: '₹2,500 per month' });
      expect(r.outcome, value).toBe('rejected');
    }
  });

  it('does not expand "map" into a named paid integration', () => {
    const r = judge('Build a website with a map.', {
      ...base,
      field: 'feature',
      subject: 'map',
      value: 'Google Maps paid API integration',
      quote: 'a map',
    });
    expect(r.outcome).toBe('rejected');
  });

  it('does not flip an exclusion into an inclusion', () => {
    const r = judge('No online payments at launch.', {
      ...base,
      field: 'feature',
      subject: 'payments',
      value: 'online payments',
      quote: 'online payments',
    });
    expect(r.outcome).toBe('rejected');
  });

  it('does not promote a tentative later feature to launch', () => {
    const r = judge('Launch with a menu page. Maybe add Razorpay in phase two.', {
      ...base,
      field: 'feature',
      subject: 'razorpay',
      value: 'Razorpay',
      quote: 'Maybe add Razorpay in phase two.',
      segmentId: 0,
    });
    expect(r.outcome).toBe('rejected');
    expect(r.reason).toBe('PHASE_CONFLICT');
    const r2 = judge('Launch with a menu page. Maybe add Razorpay later.', {
      ...base,
      field: 'feature',
      subject: 'razorpay',
      value: 'Razorpay',
      quote: 'add Razorpay later',
    });
    expect(r2.outcome).toBe('rejected');
    expect(r2.reason).toBe('PHASE_CONFLICT');
  });

  it('does not let a model-chosen subject ground an unrelated value in a harmless quote', () => {
    const source = 'Add a map and Stripe checkout.';
    const { anchored, rejected } = anchorProviderCandidates(source, 1, [
      { ...base, field: 'feature', subject: 'stripe checkout', value: 'Stripe checkout', quote: 'map' },
    ]);
    expect(anchored).toHaveLength(0);
    expect(rejected[0]!.reasonCode).toBe('UNSUPPORTED_QUOTE_VALUE');
    // The honest claim for the same sentence still anchors.
    const ok = anchorProviderCandidates(source, 1, [
      { ...base, field: 'feature', subject: 'stripe checkout', value: 'Stripe checkout', quote: 'Stripe checkout' },
    ]);
    expect(ok.anchored).toHaveLength(1);
  });

  it('only a later-phase cue in the quote sub-clause blocks a launch claim', () => {
    const source = 'We want a blog now and will review feedback later.';
    const mk = (quote: string) => anchorProviderCandidates(source, 1, [{ ...base, field: 'feature', subject: 'blog', value: 'blog', quote }]);
    expect(mk('a blog').anchored).toHaveLength(1);
    const later = anchorProviderCandidates('Launch with a menu, and a blog later.', 1, [
      { ...base, field: 'feature', subject: 'blog', value: 'blog', quote: 'a blog' },
    ]);
    expect(later.rejected[0]?.reasonCode).toBe('PHASE_CONFLICT');
  });

  it('rejects a launch claim whose deferral cue trails after a boundary', () => {
    const cases: Array<[string, string]> = [
      ['Payments, later.', 'Payments'],
      ['Add a blog: phase two.', 'a blog'],
      ['Add a blog, but later.', 'a blog'],
      ['Build the blog and payments later.', 'the blog'],
      ['Build the blog and payments later.', 'payments'],
      ['Add a blog; phase-two.', 'a blog'],
    ];
    for (const [source, quote] of cases) {
      const r = anchorProviderCandidates(source, 1, [{ ...base, field: 'feature', subject: 'blog', value: quote, quote }]);
      expect(r.anchored, source).toHaveLength(0);
      expect(r.rejected[0]?.reasonCode, source).toBe('PHASE_CONFLICT');
    }
  });

  it('keeps launch anchoring when the trailing cue belongs to a separate statement', () => {
    for (const [source, quote] of [
      ['We want a blog now and will review feedback later.', 'a blog'],
      ['Launch with a menu, and a blog later.', 'a menu'],
      ['We need a blog, and we will revisit pricing later.', 'a blog'],
    ] as const) {
      const r = anchorProviderCandidates(source, 1, [{ ...base, field: 'feature', subject: 'x', value: quote, quote }]);
      expect(r.anchored, source).toHaveLength(1);
    }
  });

  it('accepts hyphenated phase-two wording for a phase_two claim', () => {
    for (const source of ['Phase-two: payments.', 'Phase 2: payments.', 'Phase-2: payments.']) {
      const { anchored } = anchorProviderCandidates(source, 1, [
        { ...base, field: 'feature', subject: 'payments', phase: 'phase_two', polarity: 'included', value: 'payments', quote: 'payments' },
      ]);
      expect(anchored, source).toHaveLength(1);
    }
  });

  it('accepts a quote that differs only by whitespace and typographic quotes, anchored to the original text', () => {
    const source = 'The client wants a  \u201cpremium\u201d  look.';
    const { anchored } = anchorProviderCandidates(source, 1, [
      {
        field: 'design_direction',
        subject: 'design',
        phase: 'launch',
        polarity: 'included',
        value: 'premium look',
        segmentId: 0,
        quote: 'a "premium" look',
        question: '',
      },
    ]);
    expect(anchored).toHaveLength(1);
    expect(anchored[0]!.matchKind).toBe('normalized');
    expect(source.slice(anchored[0]!.span.start, anchored[0]!.span.end)).toBe('a  \u201cpremium\u201d  look');
    expect(anchored[0]!.originalQuote).toBe('a  \u201cpremium\u201d  look');
  });

  it('rejects a quote that appears in another segment', () => {
    const source = 'Build a site.\nNo payments at launch.';
    const { anchored, rejected } = anchorProviderCandidates(source, 1, [
      { ...base, field: 'feature', subject: 'payments', value: 'payments', quote: 'No payments at launch.', segmentId: 0 },
    ]);
    expect(anchored).toHaveLength(0);
    expect(rejected[0]!.reasonCode).toBe('QUOTE_NOT_FOUND');
  });
});
