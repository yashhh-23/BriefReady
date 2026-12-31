import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../../src/adapters/segmentation';
import type { StagedSuggestion } from '../../../src/domain/types';
import { analyzeRequest } from '../../../src/engine/analyze';
import { loadProfile } from '../../../src/profiles/schema';
import type { ReviewAction, ReviewState } from '../../../src/review/actions';
import { createInitialReviewState, reviewReducer } from '../../../src/review/reducer';
import { describeRejectionReason, summarizeRejections } from '../../../src/review/aiReasons';

const loaded = loadProfile('website');
if (!loaded.ok) throw new Error('profile');
const profile = loaded.profile;
const seg = createIntlSegmenter();

function commit(state: ReviewState, source: string): ReviewState {
  const revision = state.revision + 1;
  const result = analyzeRequest({ source, revision, profile, segmenter: seg });
  return reviewReducer(state, {
    type: 'ANALYZE_COMMIT',
    sessionId: state.sessionId,
    source,
    result,
    nextSeq: result.decisions.length + state.nextDecisionSeq,
  });
}

const suggestion: StagedSuggestion = {
  id: 'sug-run-1',
  provider: 'groq',
  action: 'add',
  finding: {
    kind: 'unclear',
    topic: { field: 'feature', subject: 'chat', phase: 'launch' },
    refs: [{ revision: 1, start: 0, end: 5 }],
    reason: 'x',
    reasonCode: 'HYBRID_UNCLEAR',
    value: 'chat',
  },
  category: 'scope',
  quote: 'Build',
  reason: 'x',
  selected: false,
};

function staged(state: ReviewState, runId = 'run-1'): ReviewState {
  return reviewReducer(state, {
    type: 'AI_STAGED',
    sessionId: state.sessionId,
    runId,
    revision: 1,
    profileId: 'website',
    profileVersion: profile.version,
    banner: { status: 'ready', provider: 'groq', message: null },
    suggestions: [suggestion],
  });
}

function pending(source = 'Build a one-page site with a map.'): ReviewState {
  let s = reviewReducer(createInitialReviewState(1), { type: 'SET_ANALYSIS_MODE', sessionId: 1, mode: 'assisted' });
  s = commit(s, source);
  return reviewReducer(s, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run-1' });
}

describe('stale AI responses are never staged', () => {
  it('stages when nothing changed (control)', () => {
    expect(staged(pending()).stagedSuggestions).toHaveLength(1);
  });

  it.each<[string, (s: ReviewState) => ReviewState]>([
    ['source change', (s) => reviewReducer(s, { type: 'SET_DRAFT_SOURCE', sessionId: 1, value: 'Build a different site.' })],
    ['profile change', (s) => reviewReducer(s, { type: 'SET_PROFILE', sessionId: 1, profileId: 'general' })],
    ['local-only selection', (s) => reviewReducer(s, { type: 'SET_ANALYSIS_MODE', sessionId: 1, mode: 'local' })],
    ['keep local', (s) => reviewReducer(s, { type: 'KEEP_LOCAL', sessionId: 1 })],
    ['clear', (s) => reviewReducer(s, { type: 'CLEAR' })],
    [
      'superseding run',
      (s) => reviewReducer(s, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run-2' }),
    ],
  ])('after %s', (_name, change) => {
    const after = staged(change(pending()));
    expect(after.stagedSuggestions).toHaveLength(0);
  });

  it('after undo of a changed rerun (fresh session)', () => {
    let s = pending();
    s = commit(s, 'Build a larger site with a blog.');
    const undone = reviewReducer(s, { type: 'UNDO_REANALYSIS', sessionId: s.sessionId });
    const late: ReviewAction = {
      type: 'AI_STAGED',
      sessionId: s.sessionId,
      runId: 'run-1',
      revision: 1,
      profileId: 'website',
      profileVersion: profile.version,
      banner: { status: 'ready', provider: 'groq', message: null },
      suggestions: [suggestion],
    };
    expect(reviewReducer(undone, late).stagedSuggestions).toHaveLength(0);
  });
});

describe('unsupported claims never reach bulk confirmation', () => {
  it('an applied AI claim whose value the quote does not support is held out of accept-all', () => {
    const unsupported: StagedSuggestion = {
      ...suggestion,
      finding: {
        kind: 'confirmed',
        topic: { field: 'feature', subject: 'checkout', phase: 'launch' },
        refs: [{ revision: 1, start: 0, end: 5 }],
        scope: 'included',
        value: 'Stripe checkout',
        reasonCode: 'HYBRID_SUGGESTION',
      },
    };
    let s = pending();
    s = reviewReducer(s, {
      type: 'AI_STAGED',
      sessionId: 1,
      runId: 'run-1',
      revision: 1,
      profileId: 'website',
      profileVersion: profile.version,
      banner: { status: 'ready', provider: 'groq', message: null },
      suggestions: [unsupported],
    });
    s = reviewReducer(s, { type: 'APPLY_SUGGESTION', sessionId: 1, suggestionId: unsupported.id });
    const added = s.orderedIds.map((id) => s.byId[id]!).find((d) => d.finding.topic.subject === 'checkout')!;
    expect(added.unsupportedEdit).toBe(true);
    const after = reviewReducer(s, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: 1 });
    expect(after.byId[added.id]!.review).toBe('pending');
  });
});

describe('rejection reasons', () => {
  it('groups codes with counts and gives plain-language text without provider content', () => {
    const grouped = summarizeRejections(['QUOTE_NOT_FOUND', 'PHASE_CONFLICT', 'QUOTE_NOT_FOUND']);
    expect(grouped).toEqual([
      { code: 'QUOTE_NOT_FOUND', count: 2 },
      { code: 'PHASE_CONFLICT', count: 1 },
    ]);
    for (const g of grouped) expect(describeRejectionReason(g.code)).toMatch(/^[A-Z].*\.$/);
    expect(describeRejectionReason('SOMETHING_NEW')).toContain('could not be checked');
  });
});
