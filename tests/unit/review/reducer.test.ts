import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../../src/adapters/segmentation';
import { analyzeRequest } from '../../../src/engine/analyze';
import { formatOutput } from '../../../src/outputs/format';
import { loadProfile } from '../../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../../src/review/reducer';

const websiteLoaded = loadProfile('website');
if (!websiteLoaded.ok) throw new Error('website profile failed');
const websiteProfile = websiteLoaded.profile;

function analyzeIntoState(source: string) {
  const init = createInitialReviewState(1);
  const res = analyzeRequest({
    source,
    revision: 1,
    profile: websiteProfile,
    segmenter: createIntlSegmenter(),
  });
  return reviewReducer(init, {
    type: 'ANALYZE_COMMIT',
    sessionId: init.sessionId,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
}

describe('Review reducer guards & state transitions', () => {
  it('never allows missing findings to be accepted as confirmed fact', () => {
    let state = analyzeIntoState('Build a menu page.');
    const missing = state.orderedIds.map((id) => state.byId[id]!).find((d) => d.finding.kind === 'missing');
    expect(missing).toBeDefined();
    state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: missing!.id });
    expect(state.byId[missing!.id]?.review).toBe('pending');
  });

  it('clears approval when wording is edited', () => {
    let state = analyzeIntoState('Build a one-page site with a map.');
    const mapItem = state.orderedIds.map((id) => state.byId[id]!).find((d) => d.finding.topic.subject === 'map')!;
    state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: mapItem.id });
    expect(state.byId[mapItem.id]?.review).toBe('accepted');

    state = reviewReducer(state, {
      type: 'EDIT_VALUE',
      sessionId: state.sessionId,
      decisionId: mapItem.id,
      value: 'interactive map',
    });
    expect(state.byId[mapItem.id]?.review).toBe('pending');
    expect(state.byId[mapItem.id]?.editedValue).toBe('interactive map');
  });

  it('keeps private notes out of all outputs', () => {
    let state = analyzeIntoState('Build a one-page site with a map.');
    const mapItem = state.orderedIds.map((id) => state.byId[id]!).find((d) => d.finding.topic.subject === 'map')!;
    state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: mapItem.id });
    state = reviewReducer(state, {
      type: 'SET_NOTE',
      sessionId: state.sessionId,
      decisionId: mapItem.id,
      note: 'SECRET_PRIVATE_NOTE_XYZ',
    });
    expect(formatOutput(state, 'combined').text).not.toContain('SECRET_PRIVATE_NOTE_XYZ');
    expect(formatOutput(state, 'checklist').text).not.toContain('SECRET_PRIVATE_NOTE_XYZ');
    expect(formatOutput(state, 'brief').text).not.toContain('SECRET_PRIVATE_NOTE_XYZ');
    expect(formatOutput(state, 'questions').text).not.toContain('SECRET_PRIVATE_NOTE_XYZ');
  });

  it('marks outputs stale immediately on source edit and restores on cancel', () => {
    let state = analyzeIntoState('Build a one-page site with a map.');
    const mapItem = state.orderedIds.map((id) => state.byId[id]!).find((d) => d.finding.topic.subject === 'map')!;
    state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: mapItem.id });
    expect(formatOutput(state, 'checklist').canCopy).toBe(true);

    state = reviewReducer(state, {
      type: 'SET_DRAFT_SOURCE',
      sessionId: state.sessionId,
      value: 'Build a one-page site with a map. Add blog.',
    });
    expect(state.isStale).toBe(true);
    expect(formatOutput(state, 'combined').canCopy).toBe(false);
    expect(formatOutput(state, 'checklist').canCopy).toBe(false);

    state = reviewReducer(state, { type: 'CANCEL_SOURCE_CHANGE', sessionId: state.sessionId });
    expect(state.isStale).toBe(false);
    expect(formatOutput(state, 'checklist').canCopy).toBe(true);
  });

  it('ignores stale events from a previous session after CLEAR', () => {
    const state = analyzeIntoState('Build a one-page site.');
    const oldSession = state.sessionId;
    const cleared = reviewReducer(state, { type: 'CLEAR' });
    expect(cleared.sessionId).toBeGreaterThan(oldSession);
    expect(cleared.orderedIds.length).toBe(0);

    const ignored = reviewReducer(cleared, {
      type: 'SET_DRAFT_SOURCE',
      sessionId: oldSession,
      value: 'late ghost input',
    });
    expect(ignored.draftSource).toBe('');
  });

  it('combines two competing quotes into one disputed unclear decision', () => {
    let state = analyzeIntoState('Launch with three pages. Launch with five pages.');
    const pageCounts = state.orderedIds
      .map((id) => state.byId[id]!)
      .filter((d) => d.finding.topic.field === 'page_count');
    expect(pageCounts.length).toBe(2);

    state = reviewReducer(state, {
      type: 'MARK_DISPUTED',
      sessionId: state.sessionId,
      firstId: pageCounts[0]!.id,
      secondId: pageCounts[1]!.id,
    });

    const after = state.orderedIds
      .map((id) => state.byId[id]!)
      .filter((d) => d.finding.topic.field === 'page_count');
    expect(after.length).toBe(1);
    expect(after[0]!.disputed).toBe(true);
    expect(after[0]!.finding.kind).toBe('unclear');
    if (after[0]!.finding.kind === 'unclear') {
      expect(after[0]!.finding.refs.length).toBe(2);
    }
    expect(formatOutput(state, 'checklist').canCopy).toBe(false);
  });

  it('hides question prompt only while keeping the field visibly open in the brief', () => {
    let state = analyzeIntoState('Build a menu page.');
    const menuGap = state.orderedIds
      .map((id) => state.byId[id]!)
      .find((d) => d.finding.kind === 'missing' && d.finding.topic.subject === 'menu')!;
    expect(formatOutput(state, 'questions').text).toContain('menu');

    state = reviewReducer(state, {
      type: 'HIDE_QUESTION',
      sessionId: state.sessionId,
      decisionId: menuGap.id,
      hidden: true,
    });
    expect(formatOutput(state, 'questions').text).not.toContain('Who will supply the menu');
    expect(formatOutput(state, 'brief').text).toContain('menu provider: To be confirmed');
  });

  it('supports reordering open questions deterministically', () => {
    let state = analyzeIntoState('Build a menu page.');
    const qBefore = formatOutput(state, 'questions').text;
    const firstQId = state.questionOrder.find((id) => {
      const d = state.byId[id];
      return d && (d.finding.kind === 'missing' || d.finding.kind === 'unclear');
    })!;
    state = reviewReducer(state, {
      type: 'MOVE_QUESTION',
      sessionId: state.sessionId,
      decisionId: firstQId,
      direction: 'down',
    });
    const qAfter = formatOutput(state, 'questions').text;
    expect(qAfter).not.toBe(qBefore);
  });

  it('preserves trailing and internal spaces during inline question editing (regression)', () => {
    let state = analyzeIntoState('Build a menu page.');
    const firstQId = state.questionOrder.find((id) => {
      const d = state.byId[id];
      return d && (d.finding.kind === 'missing' || d.finding.kind === 'unclear');
    })!;
    state = reviewReducer(state, {
      type: 'EDIT_QUESTION',
      sessionId: state.sessionId,
      decisionId: firstQId,
      text: 'Who will supply the menu and prices? (urgent check) ',
    });
    expect(state.byId[firstQId]?.questionOverride).toBe('Who will supply the menu and prices? (urgent check) ');
    expect(formatOutput(state, 'questions').text).toContain('Who will supply the menu and prices? (urgent check)');
    // Clearing input stays empty instead of snapping back
    state = reviewReducer(state, {
      type: 'EDIT_QUESTION',
      sessionId: state.sessionId,
      decisionId: firstQId,
      text: '',
    });
    expect(state.byId[firstQId]?.questionOverride).toBe('');
  });
});
