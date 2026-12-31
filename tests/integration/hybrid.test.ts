import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { anchorProviderCandidates } from '../../src/engine/hybrid/anchor';
import { reconcileHybridSuggestions } from '../../src/engine/hybrid/reconcile';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';

const webLoaded = loadProfile('website');
if (!webLoaded.ok) throw new Error('website profile failed');
const websiteProfile = webLoaded.profile;
const seg = createIntlSegmenter();

describe('Hybrid quote verifier, reconciliation & async race guards', () => {
  it('rejects fabricated quote, wrong segment, ambiguous duplicate, and positive claim on negated clause', () => {
    const source = 'Add a map. Add a map.\nNo payments at launch.';
    const { anchored, rejected } = anchorProviderCandidates(source, 1, [
      { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 0, quote: 'Add a map', question: '' },
      { field: 'feature', subject: 'chat', phase: 'launch', polarity: 'included', value: 'chat', segmentId: 0, quote: 'Add live chat', question: '' },
      { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 99, quote: 'Add a map', question: '' },
      { field: 'feature', subject: 'payments', phase: 'launch', polarity: 'included', value: 'payments', segmentId: 1, quote: 'payments', question: '' },
    ]);

    expect(anchored.length).toBe(0);
    expect(rejected.map((r) => r.reasonCode).sort()).toEqual([
      'AMBIGUOUS_DUPLICATE_QUOTE',
      'INVALID_SEGMENT',
      'POLARITY_CONFLICT_NEGATED',
      'QUOTE_NOT_FOUND',
    ]);
  });

  it('downgrades positive AI claim to unclear when clause is conditional', () => {
    const source = 'Build a landing page. Add chat if budget allows.';
    const { anchored } = anchorProviderCandidates(source, 1, [
      { field: 'feature', subject: 'chat', phase: 'launch', polarity: 'included', value: 'chat', segmentId: 0, quote: 'Add chat', question: 'Include chat?' },
    ]);
    expect(anchored.length).toBe(1);
    expect(anchored[0]!.candidate.polarity).toBe('unclear');
    expect(anchored[0]!.downgraded).toBe(true);
  });

  it('merges corroborating provenance without duplicating items, and ignores stale async run results', () => {
    const source = 'Build a one-page site with a menu and a map.';
    const res = analyzeRequest({ source, revision: 1, profile: websiteProfile, segmenter: seg });
    let state = reviewReducer(createInitialReviewState(1), {
      type: 'ANALYZE_COMMIT',
      sessionId: 1,
      source,
      result: res,
      nextSeq: res.decisions.length,
    });
    state = reviewReducer(state, { type: 'SET_ANALYSIS_MODE', sessionId: 1, mode: 'assisted' });

    const { anchored } = anchorProviderCandidates(source, 1, [
      { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 0, quote: 'map', question: '' },
    ]);
    const suggestions = reconcileHybridSuggestions({
      existingDecisions: res.decisions,
      provider: 'groq',
      anchored,
      gaps: [],
      runId: 'run_2',
    });
    expect(suggestions.length).toBe(1);
    expect(suggestions[0]!.action).toBe('corroborate');

    // Start run_1 then supersede with run_2 — late run_1 result MUST be discarded!
    state = reviewReducer(state, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run_1' });
    state = reviewReducer(state, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run_2' });
    state = reviewReducer(state, {
      type: 'AI_STAGED',
      sessionId: 1,
      runId: 'run_1',
      revision: 1,
      profileId: 'website',
      profileVersion: '1.0.0',
      banner: { status: 'ready', provider: 'gemini', message: 'stale' },
      suggestions: [],
    });
    expect(state.activeRunId).toBe('run_2');

    // Now run_2 arrives and applies cleanly while preserving existing user edits!
    // When wording drifted while AI ran, the edit is preserved and stale corroboration is skipped.
    const mapId = suggestions[0]!.targetDecisionId!;
    state = reviewReducer(state, { type: 'EDIT_VALUE', sessionId: 1, decisionId: mapId, value: 'interactive map' });
    state = reviewReducer(state, {
      type: 'AI_STAGED',
      sessionId: 1,
      runId: 'run_2',
      revision: 1,
      profileId: 'website',
      profileVersion: '1.0.0',
      banner: { status: 'ready', provider: 'groq', message: '1 suggestion ready' },
      suggestions,
    });
    expect(state.stagedSuggestions.length).toBe(1);

    state = reviewReducer(state, { type: 'APPLY_SUGGESTION', sessionId: 1, suggestionId: suggestions[0]!.id });
    expect(state.byId[mapId]?.editedValue).toBe('interactive map');
    expect(state.byId[mapId]?.provenance).toEqual(['local']);
    expect(state.byId[mapId]?.review).toBe('pending');
    expect(state.announcement).toContain('skipped');

    // Unedited target merges corroborating provenance cleanly and moves highlight (H02).
    let fresh = reviewReducer(createInitialReviewState(1), {
      type: 'ANALYZE_COMMIT',
      sessionId: 1,
      source,
      result: res,
      nextSeq: res.decisions.length,
    });
    fresh = reviewReducer(fresh, { type: 'SET_ANALYSIS_MODE', sessionId: 1, mode: 'assisted' });
    fresh = reviewReducer(fresh, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run_3' });
    fresh = reviewReducer(fresh, {
      type: 'AI_STAGED',
      sessionId: 1,
      runId: 'run_3',
      revision: 1,
      profileId: 'website',
      profileVersion: '1.0.0',
      banner: { status: 'ready', provider: 'groq', message: '1 suggestion ready' },
      suggestions,
    });
    fresh = reviewReducer(fresh, { type: 'APPLY_SUGGESTION', sessionId: 1, suggestionId: suggestions[0]!.id });
    expect(fresh.byId[mapId]?.provenance).toContain('groq');
    expect(fresh.selectedDecisionId).toBe(mapId);
  });
});
