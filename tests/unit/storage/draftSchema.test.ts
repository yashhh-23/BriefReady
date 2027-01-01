/* eslint-disable @typescript-eslint/no-explicit-any -- stored records are untyped JSON that these tests mutate on purpose */
import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../../src/adapters/segmentation';
import type { ProfileId } from '../../../src/domain/types';
import { analyzeRequest } from '../../../src/engine/analyze';
import { getProfileVersion } from '../../../src/profiles/registry';
import { loadProfile } from '../../../src/profiles/schema';
import type { ReviewState } from '../../../src/review/actions';
import { createInitialReviewState, reviewReducer } from '../../../src/review/reducer';
import {
  buildRecord,
  DRAFT_TTL_MS,
  projectDraft,
  validateRecord,
  type StoredDraftRecord,
} from '../../../src/storage/draftSchema';

const seg = createIntlSegmenter();
const SOURCE = 'Build a website with dark mode and a map. Budget is INR 150000. Launch by 15 February 2027.';
const NOW = 1_800_000_000_000;
const ctx = { now: NOW + 1000, profileVersion: (id: ProfileId) => getProfileVersion(id) };

function analyzed(source = SOURCE): ReviewState {
  const s0 = createInitialReviewState(1);
  const loaded = loadProfile('website');
  if (!loaded.ok) throw new Error('profile');
  let seq = 0;
  const result = analyzeRequest({
    source,
    revision: 1,
    profile: loaded.profile,
    segmenter: seg,
    nextId: () => `d-1-${++seq}`,
  });
  let s = reviewReducer(s0, { type: 'ANALYZE_COMMIT', sessionId: 1, source, result, nextSeq: seq });
  s = reviewReducer(s, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: s.sessionId });
  s = reviewReducer(s, { type: 'SET_NOTE', sessionId: s.sessionId, decisionId: s.orderedIds[0]!, note: 'SECRET-NOTE' });
  return s;
}

function recordFor(state: ReviewState): StoredDraftRecord {
  const draft = projectDraft(state)!;
  return buildRecord(draft, { draftId: 'id-1', generation: 1, savedAt: NOW });
}

/** A record as it comes back from IndexedDB: plain JSON. */
function roundTrip<T>(v: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
}

describe('draftSchema projection allowlist', () => {
  it('saves nothing for an empty review', () => {
    expect(projectDraft(createInitialReviewState(1))).toBeNull();
  });

  it('never includes private notes, consent, staged suggestions, undo or run state', () => {
    const state = { ...analyzed(), activeRunId: 'run-1', undo: null };
    const json = JSON.stringify(recordFor(state));
    expect(json).not.toContain('SECRET-NOTE');
    for (const key of ['"note"', 'consent', 'stagedSuggestions', 'undo', 'activeRunId', 'aiBanner', 'apiKey', 'announcement']) {
      expect(json).not.toContain(key);
    }
    expect(Object.keys(recordFor(state)).sort()).toEqual(
      ['draft', 'draftId', 'expiresAt', 'generation', 'savedAt', 'schemaVersion'].sort(),
    );
  });

  it('expires 24 hours after the save time', () => {
    const rec = recordFor(analyzed());
    expect(rec.expiresAt - rec.savedAt).toBe(DRAFT_TTL_MS);
  });
});

describe('draftSchema validation', () => {
  it('accepts a saved review and restores it without notes', () => {
    const state = analyzed();
    const result = validateRecord(roundTrip(recordFor(state)), ctx);
    expect(result.status).toBe('valid');
    if (result.status !== 'valid') return;
    const a = result.restorable.analysis!;
    expect(a.orderedIds).toEqual(state.orderedIds);
    expect(Object.values(a.byId).every((d) => d.note === undefined)).toBe(true);
    expect(a.byId[state.orderedIds[0]!]!.review).toBe(state.byId[state.orderedIds[0]!]!.review);
    expect(a.analyzedSource).toBe(SOURCE);
  });

  it('keeps hidden questions, overrides and order', () => {
    let s = analyzed();
    const open = s.orderedIds.find((id) => s.byId[id]!.finding.kind !== 'confirmed')!;
    s = reviewReducer(s, { type: 'EDIT_QUESTION', sessionId: s.sessionId, decisionId: open, text: 'Which pages exactly?' });
    s = reviewReducer(s, { type: 'HIDE_QUESTION', sessionId: s.sessionId, decisionId: open, hidden: true });
    const result = validateRecord(roundTrip(recordFor(s)), ctx);
    if (result.status !== 'valid') throw new Error('expected valid');
    const d = result.restorable.analysis!.byId[open]!;
    expect(d.questionOverride).toBe('Which pages exactly?');
    expect(d.questionHidden).toBe(true);
  });

  it('drops fields outside the allowlist if a stored record carries them', () => {
    const raw = roundTrip(recordFor(analyzed()));
    const draft = raw.draft as { analysis: { decisions: Record<string, unknown>[] } };
    draft.analysis.decisions[0]!.note = 'SMUGGLED';
    (raw as Record<string, unknown>).consent = true;
    const result = validateRecord(raw, ctx);
    if (result.status !== 'valid') throw new Error('expected valid');
    expect(JSON.stringify(result.restorable)).not.toContain('SMUGGLED');
  });

  it('rejects non-objects, unknown schema versions and bad envelopes as corrupt', () => {
    const good = roundTrip(recordFor(analyzed()));
    expect(validateRecord(null, ctx).status).toBe('corrupt');
    expect(validateRecord('x', ctx).status).toBe('corrupt');
    expect(validateRecord({ ...good, schemaVersion: 2 }, ctx).status).toBe('corrupt');
    expect(validateRecord({ ...good, generation: 0 }, ctx).status).toBe('corrupt');
    expect(validateRecord({ ...good, savedAt: 'x' }, ctx).status).toBe('corrupt');
    expect(validateRecord({ ...good, expiresAt: (good.expiresAt as number) + 1 }, ctx).status).toBe('corrupt');
    expect(validateRecord({ ...good, savedAt: NOW + 3_600_000, expiresAt: NOW + 3_600_000 + DRAFT_TTL_MS }, ctx).status).toBe('corrupt');
  });

  it('rejects an expired record, including at the exact expiry time', () => {
    const rec = roundTrip(recordFor(analyzed()));
    expect(validateRecord(rec, { ...ctx, now: NOW + DRAFT_TTL_MS - 1 }).status).toBe('valid');
    expect(validateRecord(rec, { ...ctx, now: NOW + DRAFT_TTL_MS }).status).toBe('expired');
    expect(validateRecord(rec, { ...ctx, now: NOW + DRAFT_TTL_MS * 3 }).status).toBe('expired');
  });

  type Mutate = (draft: { analysis: Record<string, any>; draftSource: string; profileId: string }) => void;
  const corruptCases: Array<[string, Mutate]> = [
    ['duplicate decision IDs', (d) => (d.analysis.decisions[1].id = d.analysis.decisions[0].id)],
    ['order references a missing decision', (d) => (d.analysis.orderedIds[0] = 'nope')],
    ['duplicate order IDs', (d) => (d.analysis.orderedIds[1] = d.analysis.orderedIds[0])],
    ['order shorter than decisions', (d) => d.analysis.orderedIds.pop()],
    ['question order references a missing decision', (d) => (d.analysis.questionOrder = ['nope'])],
    ['evidence span from another revision', (d) => (d.analysis.decisions.find((x: any) => x.finding.refs).finding.refs[0].revision = 9)],
    ['evidence span beyond the source', (d) => (d.analysis.decisions.find((x: any) => x.finding.refs).finding.refs[0].end = 99999)],
    ['empty evidence span', (d) => {
      const r = d.analysis.decisions.find((x: any) => x.finding.refs).finding.refs[0];
      r.end = r.start;
    }],
    ['clause span out of bounds', (d) => (d.analysis.decisions.find((x: any) => x.finding.refs).clauseSpan = { revision: 1, start: 0, end: 99999 })],
    ['source over the length limit', (d) => (d.analysis.analyzedSource = 'a'.repeat(10_001))],
    ['draft source over the length limit', (d) => (d.draftSource = 'a'.repeat(10_001))],
    ['unknown profile ID', (d) => (d.profileId = 'mystery')],
    ['unknown review status', (d) => (d.analysis.decisions[0].review = 'maybe')],
    ['unknown finding kind', (d) => (d.analysis.decisions[0].finding.kind = 'guess')],
    ['revision zero', (d) => (d.analysis.revision = 0)],
    ['coverage phrase out of bounds', (d) => (d.analysis.coveragePhrases = [{ start: 0, end: 99999, cue: 'add', stance: 'included', phase: 'launch', weak: false, reason: 'r' }])],
    ['decisions not an array', (d) => (d.analysis.decisions = {})],
  ];
  for (const [name, mutate] of corruptCases) {
    it(`rejects as corrupt: ${name}`, () => {
      const raw = roundTrip(recordFor(analyzed()));
      mutate(raw.draft as never);
      expect(validateRecord(raw, ctx).status).toBe('corrupt');
    });
  }

  it('offers an unreviewed-source restore when only the profile version changed', () => {
    const raw = roundTrip(recordFor(analyzed()));
    const result = validateRecord(raw, { ...ctx, profileVersion: () => 'some-future-version' });
    expect(result.status).toBe('profile_version_mismatch');
    if (result.status !== 'profile_version_mismatch') return;
    expect(result.restorable.analysis).toBeNull();
    expect(result.restorable.draftSource).toBe(SOURCE);
    expect(result.summary.reviewed).toBe(false);
  });

  it('still rejects corrupt data when the profile version also changed', () => {
    const raw = roundTrip(recordFor(analyzed()));
    ((raw.draft as any).analysis.orderedIds as string[])[0] = 'nope';
    expect(validateRecord(raw, { ...ctx, profileVersion: () => 'other' }).status).toBe('corrupt');
  });

  it('restores unreviewed text-only drafts and rejects an empty one', () => {
    const textOnly = createInitialReviewState(1);
    const draft = projectDraft({ ...textOnly, draftSource: 'Hello world request' })!;
    const rec = roundTrip(buildRecord(draft, { draftId: 'a', generation: 1, savedAt: NOW }));
    const ok = validateRecord(rec, ctx);
    expect(ok.status).toBe('valid');
    if (ok.status === 'valid') expect(ok.restorable.analysis).toBeNull();
    (rec.draft as any).draftSource = '';
    expect(validateRecord(rec, ctx).status).toBe('corrupt');
  });
});

describe('RESTORE_DRAFT', () => {
  it('returns a fresh local session with no consent state, AI run, undo or notes', () => {
    const before = { ...analyzed(), analysisMode: 'assisted' as const, activeRunId: 'run-9' };
    const result = validateRecord(roundTrip(recordFor(before)), ctx);
    if (result.status !== 'valid') throw new Error('expected valid');
    const after = reviewReducer(before, { type: 'RESTORE_DRAFT', draft: result.restorable });
    expect(after.sessionId).toBe(before.sessionId + 1);
    expect(after.analysisMode).toBe('local');
    expect(after.activeRunId).toBeNull();
    expect(after.stagedSuggestions).toEqual([]);
    expect(after.undo).toBeNull();
    expect(after.aiBanner.status).toBe('idle');
    expect(after.view).toBe('review');
    expect(after.isStale).toBe(false);
    expect(Object.values(after.byId).every((d) => d.note === undefined)).toBe(true);
    expect(after.orderedIds).toEqual(before.orderedIds);
  });

  it('recomputes stale status when the saved draft text differs from the analysed text', () => {
    let s = analyzed();
    s = reviewReducer(s, { type: 'SET_DRAFT_SOURCE', sessionId: s.sessionId, value: SOURCE + ' Also a blog.' });
    const result = validateRecord(roundTrip(recordFor(s)), ctx);
    if (result.status !== 'valid') throw new Error('expected valid');
    const after = reviewReducer(createInitialReviewState(4), { type: 'RESTORE_DRAFT', draft: result.restorable });
    expect(after.isStale).toBe(true);
    expect(after.sessionId).toBe(5);
  });
});
