import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import type { ProfileId } from '../../src/domain/types';
import { analyzeRequest } from '../../src/engine/analyze';
import { deriveQuestions } from '../../src/outputs/questions';
import { loadProfile } from '../../src/profiles/schema';
import { selectCoverage } from '../../src/review/selectors';
import type { ReviewAction, ReviewState } from '../../src/review/actions';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import { countResetByReanalysis, hasEditsSinceReanalysis, isUnchangedReanalysis, takeReviewSnapshot } from '../../src/review/snapshot';

const seg = createIntlSegmenter();

const BASE = 'Build a website with dark mode and a map. Budget is INR 150000. Launch by 15 February 2027.';
const DEADLINE = 'Build a website with dark mode and a map. Budget is INR 150000. Launch by 15 March 2027.';

/** Mirrors ReviewProvider.runAnalysis: next revision, ID sequence continues from the session counter. */
function commit(state: ReviewState, source: string, profileId: ProfileId = 'website'): ReviewState {
  const loaded = loadProfile(profileId);
  if (!loaded.ok) throw new Error('profile failed');
  const revision = state.revision + 1;
  let seq = state.nextDecisionSeq;
  const result = analyzeRequest({
    source,
    revision,
    profile: loaded.profile,
    segmenter: seg,
    nextId: () => `d-${revision}-${++seq}`,
  });
  return reviewReducer(state, { type: 'ANALYZE_COMMIT', sessionId: state.sessionId, source, result, nextSeq: seq });
}

const run = (s: ReviewState, a: ReviewAction) => reviewReducer(s, a);
const sid = (s: ReviewState) => s.sessionId;

function reviewed(source = BASE): ReviewState {
  let s = commit(createInitialReviewState(1), source);
  s = run(s, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: sid(s) });
  const first = s.orderedIds[0]!;
  s = run(s, { type: 'SET_NOTE', sessionId: sid(s), decisionId: first, note: 'private note' });
  s = run(s, { type: 'SET_OUTPUT_MODE', sessionId: sid(s), mode: 'combined' });
  return s;
}

function changeDeadline(s: ReviewState, next = DEADLINE): ReviewState {
  return run(s, { type: 'SET_DRAFT_SOURCE', sessionId: sid(s), value: next });
}

function quotesOf(s: ReviewState): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const id of s.orderedIds) {
    const f = s.byId[id]!.finding;
    if (f.kind === 'missing') continue;
    out[id] = f.refs.map((r) => s.analyzedSource!.slice(r.start, r.end));
  }
  return out;
}

describe('reversible reanalysis', () => {
  it('a changed rerun keeps the previous complete review as one undo level', () => {
    const before = reviewed();
    const after = commit(changeDeadline(before), DEADLINE);
    expect(after.undo).not.toBeNull();
    expect(after.analyzedSource).toBe(DEADLINE);
    expect(after.undo!.snapshot.analyzedSource).toBe(BASE);
    expect(after.orderedIds.every((id) => after.byId[id]!.review === 'pending')).toBe(true);
  });

  it('undo restores source, decisions, order, output mode, diagnostics and counters together', () => {
    let s = reviewed();
    const q = deriveQuestions(s);
    if (q.length > 1) s = run(s, { type: 'MOVE_QUESTION', sessionId: sid(s), decisionId: q[1]!.id, direction: 'up' });
    s = run(s, { type: 'EDIT_QUESTION', sessionId: sid(s), decisionId: deriveQuestions(s)[0]!.id, text: 'Custom question?' });
    expect(Object.values(s.byId).some((d) => d.questionOverride === 'Custom question?')).toBe(true);
    const before = s;
    const rerun = commit(changeDeadline(s), DEADLINE);
    const undone = run(rerun, { type: 'UNDO_REANALYSIS', sessionId: sid(rerun) });

    expect(undone.analyzedSource).toBe(BASE);
    expect(undone.draftSource).toBe(BASE);
    expect(undone.isStale).toBe(false);
    expect(undone.revision).toBe(before.revision);
    expect(undone.orderedIds).toEqual(before.orderedIds);
    expect(undone.byId).toEqual(before.byId);
    expect(undone.questionOrder).toEqual(before.questionOrder);
    expect(undone.outputMode).toBe('combined');
    expect(undone.diagnostics).toEqual(before.diagnostics);
    expect(undone.nextDecisionSeq).toBe(before.nextDecisionSeq);
    expect(undone.coveragePhrases).toEqual(before.coveragePhrases);
    expect(undone.analyzedProfileId).toBe(before.analyzedProfileId);
    expect(undone.analyzedProfileVersion).toBe(before.analyzedProfileVersion);
    expect(undone.byId[before.orderedIds[0]!]!.note).toBe('private note');
    expect(undone.undo).toBeNull();
    expect(undone.selectedDecisionId).toBeNull();
    expect(undone.activeSpan).toBeNull();
  });

  it('undo uses a fresh session generation and clears AI state', () => {
    const rerun = commit(changeDeadline(reviewed()), DEADLINE);
    const withRun = run(rerun, { type: 'AI_REQUESTED', sessionId: sid(rerun), runId: 'run-1' });
    const undone = run(withRun, { type: 'UNDO_REANALYSIS', sessionId: sid(withRun) });
    expect(undone.sessionId).toBe(withRun.sessionId + 1);
    expect(undone.activeRunId).toBeNull();
    expect(undone.stagedSuggestions).toEqual([]);
    expect(undone.aiBanner.status).toBe('idle');
  });

  it('delayed AI responses after undo and after a session reset are ignored', () => {
    const rerun = commit(changeDeadline(reviewed()), DEADLINE);
    const oldSession = sid(rerun);
    const withRun = run(rerun, { type: 'SET_ANALYSIS_MODE', sessionId: oldSession, mode: 'assisted' });
    const requested = run(withRun, { type: 'AI_REQUESTED', sessionId: oldSession, runId: 'run-1' });
    const staged = (s: ReviewState, runId: string): ReviewAction => ({
      type: 'AI_STAGED',
      sessionId: oldSession,
      runId,
      revision: s.revision,
      profileId: 'website',
      profileVersion: s.analyzedProfileVersion!,
      banner: { status: 'ready', provider: 'groq', message: 'x' },
      suggestions: [],
    });

    const undone = run(requested, { type: 'UNDO_REANALYSIS', sessionId: oldSession });
    expect(run(undone, staged(undone, 'run-1'))).toBe(undone);
    expect(run(undone, { type: 'AI_FAILED', sessionId: oldSession, runId: 'run-1', banner: { status: 'unavailable', provider: null, message: 'x' } })).toBe(undone);

    const cleared = run(requested, { type: 'CLEAR' });
    expect(run(cleared, staged(requested, 'run-1'))).toBe(cleared);
  });

  it('a delayed response from the undone review cannot land on a later rerun that reuses its revision number', () => {
    const rerun = commit(changeDeadline(reviewed()), DEADLINE);
    const oldSession = sid(rerun);
    const requested = run(run(rerun, { type: 'SET_ANALYSIS_MODE', sessionId: oldSession, mode: 'assisted' }), {
      type: 'AI_REQUESTED',
      sessionId: oldSession,
      runId: 'run-9',
    });
    const undone = run(requested, { type: 'UNDO_REANALYSIS', sessionId: oldSession });
    const again = commit(changeDeadline(undone, DEADLINE), DEADLINE);
    expect(again.revision).toBe(requested.revision);
    const late = run(again, {
      type: 'AI_STAGED',
      sessionId: oldSession,
      runId: 'run-9',
      revision: requested.revision,
      profileId: 'website',
      profileVersion: again.analyzedProfileVersion!,
      banner: { status: 'ready', provider: 'groq', message: 'x' },
      suggestions: [],
    });
    expect(late).toBe(again);
  });

  it('every restored span still selects its original quote', () => {
    const before = reviewed();
    const quotes = quotesOf(before);
    const rerun = commit(changeDeadline(before), DEADLINE);
    let undone = run(rerun, { type: 'UNDO_REANALYSIS', sessionId: sid(rerun) });
    expect(Object.keys(quotes).length).toBeGreaterThan(0);
    for (const id of undone.orderedIds) {
      const f = undone.byId[id]!.finding;
      if (f.kind === 'missing') continue;
      f.refs.forEach((ref, i) => {
        undone = run(undone, { type: 'SELECT_DECISION', sessionId: sid(undone), decisionId: id, span: ref });
        expect(undone.activeSpan).toEqual(ref);
        expect(undone.analyzedSource!.slice(undone.activeSpan!.start, undone.activeSpan!.end)).toBe(quotes[id]![i]);
      });
    }
  });

  it('identical reruns reuse the review: no snapshot, no reset, approvals kept', () => {
    const before = reviewed();
    const v = loadProfile('website');
    if (!v.ok) throw new Error('profile failed');
    expect(isUnchangedReanalysis(before, BASE, 'website', v.profile.version)).toBe(true);
    expect(isUnchangedReanalysis(before, BASE + ' ', 'website', v.profile.version)).toBe(false);
    expect(isUnchangedReanalysis(before, BASE, 'general', v.profile.version)).toBe(false);
    expect(isUnchangedReanalysis(before, BASE, 'website', 'other-version')).toBe(false);
    expect(isUnchangedReanalysis(changeDeadline(before), BASE, 'website', v.profile.version)).toBe(false);
    expect(isUnchangedReanalysis(createInitialReviewState(1), BASE, 'website', v.profile.version)).toBe(false);
    expect(before.undo).toBeNull();
    expect(Object.values(before.byId).some((d) => d.review === 'accepted')).toBe(true);
  });

  it('a profile change is a changed rerun and is reversible', () => {
    const before = reviewed();
    const changed = run(before, { type: 'SET_PROFILE', sessionId: sid(before), profileId: 'general' });
    expect(changed.isStale).toBe(true);
    const rerun = commit(changed, BASE, 'general');
    expect(rerun.analyzedProfileId).toBe('general');
    expect(rerun.undo!.snapshot.analyzedProfileId).toBe('website');
    const undone = run(rerun, { type: 'UNDO_REANALYSIS', sessionId: sid(rerun) });
    expect(undone.analyzedProfileId).toBe('website');
    expect(undone.profileId).toBe('website');
    expect(undone.byId).toEqual(before.byId);
  });

  it('an analysis error keeps the edited text, the earlier review and any existing undo', () => {
    const first = commit(changeDeadline(reviewed()), DEADLINE);
    const edited = changeDeadline(first, DEADLINE + ' Also add a blog.');
    const failed = run(edited, { type: 'SET_ERROR', sessionId: sid(edited), message: 'boom', code: 'ANALYSIS_ERROR' });
    expect(failed.draftSource).toBe(DEADLINE + ' Also add a blog.');
    expect(failed.analyzedSource).toBe(DEADLINE);
    expect(failed.byId).toBe(first.byId);
    expect(failed.undo).toBe(first.undo);
    expect(failed.isStale).toBe(true);
  });

  it('two consecutive reruns keep a single undo level that restores the middle review', () => {
    const v1 = reviewed();
    const v2 = commit(changeDeadline(v1), DEADLINE);
    const v2Approved = run(v2, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: sid(v2) });
    const third = 'Build a website with dark mode and a map. Budget is INR 150000. Launch by 1 April 2027.';
    const v3 = commit(changeDeadline(v2Approved, third), third);
    expect(v3.undo!.snapshot.analyzedSource).toBe(DEADLINE);
    expect(v3.undo!.snapshot).not.toHaveProperty('undo');
    const undone = run(v3, { type: 'UNDO_REANALYSIS', sessionId: sid(v3) });
    expect(undone.analyzedSource).toBe(DEADLINE);
    expect(undone.byId).toEqual(v2Approved.byId);
    expect(undone.undo).toBeNull();
    expect(run(undone, { type: 'UNDO_REANALYSIS', sessionId: sid(undone) })).toBe(undone);
  });

  it('undo is cleared by New request', () => {
    const rerun = commit(changeDeadline(reviewed()), DEADLINE);
    const cleared = run(rerun, { type: 'CLEAR' });
    expect(cleared.undo).toBeNull();
  });

  it('old approvals never attach to the changed source', () => {
    const rerun = commit(changeDeadline(reviewed()), DEADLINE);
    expect(countResetByReanalysis(rerun)).toEqual({ approvals: 0, editedQuestions: 0 });
    for (const id of rerun.orderedIds) {
      expect(rerun.byId[id]!.review).toBe('pending');
      expect(rerun.byId[id]!.note).toBeUndefined();
    }
  });

  it('counts the approvals and edited questions a rerun would reset', () => {
    let s = reviewed('Build a website. No map. Include a map. Launch on 3 May 2027. Launch on 7 May 2027. Budget is INR 150000.');
    const accepted = Object.values(s.byId).filter((d) => d.review === 'accepted').length;
    expect(accepted).toBeGreaterThan(0);
    expect(countResetByReanalysis(s)).toEqual({ approvals: accepted, editedQuestions: 0 });
    const qs = deriveQuestions(s);
    expect(qs.length).toBeGreaterThan(1);
    s = run(s, { type: 'EDIT_QUESTION', sessionId: sid(s), decisionId: qs[0]!.id, text: 'Custom question?' });
    s = run(s, { type: 'HIDE_QUESTION', sessionId: sid(s), decisionId: qs[1]!.id, hidden: true });
    expect(countResetByReanalysis(s).editedQuestions).toBe(2);
  });

  it('detects new edits made after a rerun so undo can ask for confirmation', () => {
    const rerun = commit(changeDeadline(reviewed()), DEADLINE);
    expect(hasEditsSinceReanalysis(rerun)).toBe(false);
    const edited = run(rerun, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: sid(rerun) });
    expect(hasEditsSinceReanalysis(edited)).toBe(true);
    expect(hasEditsSinceReanalysis(commit(createInitialReviewState(1), BASE))).toBe(false);
  });

  it('the projection uses an explicit field list with no UI, consent, provider or chain data', () => {
    const snap = takeReviewSnapshot(reviewed())!;
    expect(Object.keys(snap).sort()).toEqual(
      [
        'analyzedProfileId',
        'analyzedProfileVersion',
        'analyzedSource',
        'byId',
        'coveragePhrases',
        'diagnostics',
        'ignoredCoverageIds',
        'lastDurationMs',
        'nextDecisionSeq',
        'orderedIds',
        'outputMode',
        'questionOrder',
        'revision',
        'segmenterKind',
        'suggestedProfile',
        'truncatedMatches',
        'unclassified',
      ].sort(),
    );
    expect(Object.values(snap.byId).some((d) => d.note === 'private note')).toBe(true);
    expect(takeReviewSnapshot(createInitialReviewState(1))).toBeNull();
  });

  it('keeps ignored coverage IDs with the review they belong to', () => {
    let s = commit(createInitialReviewState(1), 'Build a website with dark mode and a table reservation widget.');
    const id = selectCoverage(s)[0]?.id;
    expect(id).toBeDefined();
    if (id) s = run(s, { type: 'IGNORE_COVERAGE', sessionId: sid(s), itemId: id });
    const ignored = s.ignoredCoverageIds;
    const rerun = commit(changeDeadline(s, 'Build a website with dark mode.'), 'Build a website with dark mode.');
    expect(rerun.ignoredCoverageIds).toEqual([]);
    const undone = run(rerun, { type: 'UNDO_REANALYSIS', sessionId: sid(rerun) });
    expect(undone.ignoredCoverageIds).toEqual(ignored);
    expect(undone.coveragePhrases).toEqual(s.coveragePhrases);
  });
});
