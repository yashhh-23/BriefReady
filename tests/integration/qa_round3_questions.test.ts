import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { deriveHiddenQuestions, deriveQuestions } from '../../src/outputs/questions';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import type { ReviewAction, ReviewState } from '../../src/review/actions';

const loaded = loadProfile('website');
if (!loaded.ok) throw new Error('website profile failed');
const profile = loaded.profile;
const seg = createIntlSegmenter();

function analyzeToState(source: string): ReviewState {
  const res = analyzeRequest({ source, revision: 1, profile: profile, segmenter: seg });
  return reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
}

const run = (s: ReviewState, a: ReviewAction) => reviewReducer(s, a);

const clip = (s: ReviewState, mode: 'questions' | 'combined' = 'questions') => formatOutput(s, mode).text;

const MAP = 'Build a website. No map. Include a map.';
const DATES = 'Build a website. Launch on 3 May 2027. Launch on 7 May 2027.';
const MAP_Q = 'Your message both includes and excludes "map" for launch. Should it be included?';
const DATE_Q =
  'Which date applies to launch: "3 May 2027" or "7 May 2027"? Please give the exact date if it is a different one.';

describe('F4: grouped client question is the unit of hide, restore, edit and reorder', () => {
  it('derives one grouped question with a stable ID and every contributing decision ID', () => {
    const q = deriveQuestions(analyzeToState(MAP)).find((x) => x.text === MAP_Q)!;
    expect(q.decisionIds.length).toBe(2);
    expect(q.id).toBe(q.decisionIds[0]);
    const dq = deriveQuestions(analyzeToState(DATES)).find((x) => x.text === DATE_Q)!;
    expect(dq.decisionIds.length).toBe(2);
  });

  it('map input: hide removes the question from every output, restore brings back exactly one', () => {
    let s = analyzeToState(MAP);
    const id = deriveQuestions(s).find((x) => x.text === MAP_Q)!.id;
    expect(clip(s)).toBe(
      ['Questions for the client', `1. ${MAP_Q}`, '2. Which date should the site go live?', '3. What will you check before approving it?'].join('\n'),
    );

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: true });
    for (const mode of ['questions', 'combined'] as const) {
      expect(formatOutput(s, mode).text).not.toContain('includes and excludes');
    }
    expect(clip(s)).toBe(
      ['Questions for the client', '1. Which date should the site go live?', '2. What will you check before approving it?'].join('\n'),
    );
    expect(deriveQuestions(s).map((q) => q.text)).not.toContain(MAP_Q);
    expect(deriveHiddenQuestions(s)).toHaveLength(1);
    // The unresolved requirement stays visible in the review and brief.
    expect(formatOutput(s, 'brief').text).toContain('- map: To be confirmed');

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: false });
    const restored = clip(s).split('\n').filter((l) => l.includes('includes and excludes'));
    expect(restored).toEqual([`1. ${MAP_Q}`]);
    expect(deriveHiddenQuestions(s)).toHaveLength(0);
  });

  it('map input: editing to a new prompt then reordering never re-adds the original or siblings', () => {
    let s = analyzeToState(MAP);
    const id = deriveQuestions(s)[0]!.id;
    s = run(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: id, text: 'Which version is correct?' });
    expect(clip(s)).toBe(
      ['Questions for the client', '1. Which version is correct?', '2. Which date should the site go live?', '3. What will you check before approving it?'].join('\n'),
    );
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: id, direction: 'down' });
    expect(clip(s)).toBe(
      ['Questions for the client', '1. Which date should the site go live?', '2. Which version is correct?', '3. What will you check before approving it?'].join('\n'),
    );
    expect(clip(s, 'combined')).not.toContain('includes and excludes');
    expect(clip(s).match(/Which version is correct\?/g)).toHaveLength(1);
  });

  it('date input: hide removes both date versions, restore returns exactly one', () => {
    let s = analyzeToState(DATES);
    const id = deriveQuestions(s)[0]!.id;
    expect(clip(s)).toBe(['Questions for the client', `1. ${DATE_Q}`, '2. What will you check before approving it?'].join('\n'));

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: true });
    expect(clip(s)).toBe(['Questions for the client', '1. What will you check before approving it?'].join('\n'));
    expect(clip(s, 'combined')).not.toMatch(/Should launch use|7 May 2027|3 May 2027\?/);
    expect(formatOutput(s, 'brief').text).toContain('- launch date: To be confirmed');

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: false });
    expect(clip(s)).toBe(['Questions for the client', `1. ${DATE_Q}`, '2. What will you check before approving it?'].join('\n'));
  });

  it('date input: editing the combined question leaves no second date prompt, also after reorder', () => {
    let s = analyzeToState(DATES);
    const id = deriveQuestions(s)[0]!.id;
    s = run(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: id, text: 'Which version is correct?' });
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: id, direction: 'down' });
    expect(clip(s)).toBe(
      ['Questions for the client', '1. What will you check before approving it?', '2. Which version is correct?'].join('\n'),
    );
    expect(clip(s, 'combined')).not.toMatch(/Should launch use|Which date applies/);
    expect(deriveQuestions(s).map((q) => q.text)).toEqual(['What will you check before approving it?', 'Which version is correct?']);
  });

  const texts = (s: ReviewState) => deriveQuestions(s).map((q) => q.text);
  const DATE_GAP = 'Which date should the site go live?';
  const ACCEPT = 'What will you check before approving it?';

  it('moves a gap question past a conflict group in the middle of the list', () => {
    let s = analyzeToState(MAP);
    const qs = deriveQuestions(s);
    const mapId = qs.find((x) => x.text === MAP_Q)!.id;
    const acceptId = qs.find((x) => x.text === ACCEPT)!.id;
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: mapId, direction: 'down' });
    expect(texts(s)).toEqual([DATE_GAP, MAP_Q, ACCEPT]);
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: acceptId, direction: 'up' });
    expect(texts(s)).toEqual([DATE_GAP, ACCEPT, MAP_Q]);
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: acceptId, direction: 'up' });
    expect(texts(s)).toEqual([ACCEPT, DATE_GAP, MAP_Q]);
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: acceptId, direction: 'down' });
    expect(texts(s)).toEqual([DATE_GAP, ACCEPT, MAP_Q]);
    expect(clip(s).match(/includes and excludes/g)).toHaveLength(1);
  });

  it('keeps the moved order across hide and restore of the conflict group in the middle', () => {
    let s = analyzeToState(MAP);
    const mapId = deriveQuestions(s).find((x) => x.text === MAP_Q)!.id;
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: mapId, direction: 'down' });
    expect(texts(s)).toEqual([DATE_GAP, MAP_Q, ACCEPT]);

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: mapId, hidden: true });
    expect(texts(s)).toEqual([DATE_GAP, ACCEPT]);
    expect(clip(s)).not.toContain('includes and excludes');

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: mapId, hidden: false });
    expect(texts(s)).toEqual([DATE_GAP, MAP_Q, ACCEPT]);
    expect(clip(s)).toBe(['Questions for the client', `1. ${DATE_GAP}`, `2. ${MAP_Q}`, `3. ${ACCEPT}`].join('\n'));
  });
});
