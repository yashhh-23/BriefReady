import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { loadProfile } from '../../src/profiles/schema';
import { buildAnswerPreview } from '../../src/review/answerPreview';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import { deriveQuestions } from '../../src/outputs/questions';
import { formatOutput } from '../../src/outputs/format';

const seg = createIntlSegmenter();
const webLoaded = loadProfile('website');
if (!webLoaded.ok) throw new Error('website profile failed');
const profile = webLoaded.profile;

const CAFE =
  'Build a one-page site for our café with a menu and a map. We’ll send the photos. Make it modern and launch ASAP. No online ordering at launch.';

function setupCafe() {
  const res = analyzeRequest({ source: CAFE, revision: 1, profile, segmenter: seg });
  let state = reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source: CAFE,
    result: res,
    nextSeq: res.decisions.length,
  });
  state = reviewReducer(state, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: 1 });
  const menuQ = deriveQuestions(state).find((q) => /menu/i.test(q.text))!;
  return { state, menuQ };
}

describe('Client Response Simulator (answerPreview)', () => {
  it('simulates café menu reply keeping asset date separate from launch date', () => {
    const { state, menuQ } = setupCafe();
    const res = buildAnswerPreview(state, profile, seg, menuQ.id, 'I’ll send the menu by 10 March 2027.');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const { diff, decisions } = res.preview;
    expect(diff.resolved.some((i) => /menu/i.test(i.label))).toBe(true);
    expect(diff.added.some((i) => /10 March 2027/.test(i.label))).toBe(true);
    expect(diff.stillOpen.some((i) => /launch date/i.test(i.label))).toBe(true);
    expect(diff.stillOpen.some((i) => /design direction/i.test(i.label))).toBe(true);
    expect(diff.stillOpen.some((i) => /acceptance/i.test(i.label))).toBe(true);

    // Unchanged confirmed decisions carry over their accepted status, while new reply facts stay pending.
    const photos = decisions.find((d) => d.finding.topic.field === 'ownership' && d.finding.topic.subject === 'photos');
    expect(photos?.review).toBe('accepted');
    const menuOwner = decisions.find((d) => d.finding.topic.field === 'ownership' && d.finding.topic.subject === 'menu');
    expect(menuOwner?.review).toBe('pending');
  });

  it('rejects empty, invisible, and oversized replies without truncation', () => {
    const { state, menuQ } = setupCafe();
    expect(buildAnswerPreview(state, profile, seg, menuQ.id, '   \u200B  ').ok).toBe(false);
    expect(buildAnswerPreview(state, profile, seg, menuQ.id, 'a'.repeat(10_000)).ok).toBe(false);
  });

  it('keeps the menu question open when the reply only mentions photos', () => {
    const { state, menuQ } = setupCafe();
    const res = buildAnswerPreview(state, profile, seg, menuQ.id, 'I’ll send the photos.');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.preview.diff.stillOpen.some((i) => /menu/i.test(i.label))).toBe(true);
  });

  it('keeps uncertain replies ("Maybe add chat later.") in needsReview', () => {
    const { state, menuQ } = setupCafe();
    const res = buildAnswerPreview(state, profile, seg, menuQ.id, 'Maybe add chat later.');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.preview.diff.needsReview.some((i) => /chat/i.test(i.label))).toBe(true);
  });

  it('rejects apply when unconfirmed, when review changed, or on double-click', () => {
    const { state, menuQ } = setupCafe();
    const res = buildAnswerPreview(state, profile, seg, menuQ.id, 'I’ll send the menu.');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Unconfirmed actual reply rejected.
    const unconfirmed = reviewReducer(state, {
      type: 'APPLY_ANSWER_PREVIEW',
      sessionId: state.sessionId,
      preview: res.preview,
      actualReplyConfirmed: false,
    });
    expect(unconfirmed.revision).toBe(state.revision);
    expect(unconfirmed.announcement).toBe('The review changed. Preview this answer again.');

    // Review modified after preview -> rejected.
    const edited = reviewReducer(state, {
      type: 'EDIT_QUESTION',
      sessionId: state.sessionId,
      decisionId: menuQ.id,
      text: 'Different question?',
    });
    const staleApply = reviewReducer(edited, {
      type: 'APPLY_ANSWER_PREVIEW',
      sessionId: edited.sessionId,
      preview: res.preview,
      actualReplyConfirmed: true,
    });
    expect(staleApply.revision).toBe(edited.revision);
    expect(staleApply.announcement).toBe('The review changed. Preview this answer again.');

    // Valid apply commits once, creates undo snapshot, and second click is ignored.
    const applied = reviewReducer(state, {
      type: 'APPLY_ANSWER_PREVIEW',
      sessionId: state.sessionId,
      preview: res.preview,
      actualReplyConfirmed: true,
    });
    expect(applied.revision).toBe(state.revision + 1);
    expect(applied.undo).not.toBeNull();
    expect(applied.analyzedSource).toContain('I’ll send the menu.');

    const doubleApplied = reviewReducer(applied, {
      type: 'APPLY_ANSWER_PREVIEW',
      sessionId: applied.sessionId,
      preview: res.preview,
      actualReplyConfirmed: true,
    });
    expect(doubleApplied.revision).toBe(applied.revision);

    // Undo restores exact prior state.
    const undone = reviewReducer(applied, { type: 'UNDO_REANALYSIS', sessionId: applied.sessionId });
    expect(undone.analyzedSource).toBe(CAFE);
    expect(undone.undo).toBeNull();
  });

  it('handles literal HTML and emoji without corrupting spans', () => {
    const { state, menuQ } = setupCafe();
    const res = buildAnswerPreview(state, profile, seg, menuQ.id, 'Show <b>SALE</b> ☕ on the menu.');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const applied = reviewReducer(state, {
      type: 'APPLY_ANSWER_PREVIEW',
      sessionId: state.sessionId,
      preview: res.preview,
      actualReplyConfirmed: true,
    });
    const confirmed = reviewReducer(applied, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: applied.sessionId });
    expect(formatOutput(confirmed, 'brief').text).toContain('<b>SALE</b>');
  });
});
