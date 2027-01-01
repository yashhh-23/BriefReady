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

  const PAGE_SCOPE_Q = 'Is this a single page or a multi-page site, and which pages are essential?';
  const ACTION_Q = 'What must visitors be able to do at launch?';
  const CONTENT_Q = 'Who will supply the final copy and images?';
  const DATE_GAP = 'Which date should the site go live?';
  const ACCEPT = 'What will you check before approving it?';

  it('map input: hide removes the question from every output, restore brings back exactly one', () => {
    let s = analyzeToState(MAP);
    const id = deriveQuestions(s).find((x) => x.text === MAP_Q)!.id;
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([MAP_Q, PAGE_SCOPE_Q, ACTION_Q, CONTENT_Q, DATE_GAP, ACCEPT]);

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: true });
    for (const mode of ['questions', 'combined'] as const) {
      expect(formatOutput(s, mode).text).not.toContain('includes and excludes');
    }
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([PAGE_SCOPE_Q, ACTION_Q, CONTENT_Q, DATE_GAP, ACCEPT]);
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
    const id = deriveQuestions(s).find((x) => x.text === MAP_Q)!.id;
    s = run(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: id, text: 'Which version is correct?' });
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([
      'Which version is correct?',
      PAGE_SCOPE_Q,
      ACTION_Q,
      CONTENT_Q,
      DATE_GAP,
      ACCEPT,
    ]);
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: id, direction: 'down' });
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([
      PAGE_SCOPE_Q,
      'Which version is correct?',
      ACTION_Q,
      CONTENT_Q,
      DATE_GAP,
      ACCEPT,
    ]);
    expect(clip(s, 'combined')).not.toContain('includes and excludes');
    expect(clip(s).match(/Which version is correct\?/g)).toHaveLength(1);
  });

  it('date input: hide removes both date versions, restore returns exactly one', () => {
    let s = analyzeToState(DATES);
    const id = deriveQuestions(s).find((x) => x.text === DATE_Q)!.id;
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([PAGE_SCOPE_Q, ACTION_Q, CONTENT_Q, DATE_Q, ACCEPT]);

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: true });
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([PAGE_SCOPE_Q, ACTION_Q, CONTENT_Q, ACCEPT]);
    expect(clip(s, 'combined')).not.toMatch(/Should launch use|7 May 2027|3 May 2027\?/);
    expect(formatOutput(s, 'brief').text).toContain('- launch date: To be confirmed');

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: false });
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([PAGE_SCOPE_Q, ACTION_Q, CONTENT_Q, DATE_Q, ACCEPT]);
  });

  it('date input: editing the combined question leaves no second date prompt, also after reorder', () => {
    let s = analyzeToState(DATES);
    const id = deriveQuestions(s).find((x) => x.text === DATE_Q)!.id;
    s = run(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: id, text: 'Which version is correct?' });
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: id, direction: 'down' });
    expect(deriveQuestions(s).map((q) => q.text)).toEqual([
      PAGE_SCOPE_Q,
      ACTION_Q,
      CONTENT_Q,
      ACCEPT,
      'Which version is correct?',
    ]);
    expect(clip(s, 'combined')).not.toMatch(/Should launch use|Which date applies/);
  });

  const texts = (s: ReviewState) => deriveQuestions(s).map((q) => q.text);

  it('moves a gap question past a conflict group in the middle of the list', () => {
    let s = analyzeToState(MAP);
    const qs = deriveQuestions(s);
    const mapId = qs.find((x) => x.text === MAP_Q)!.id;
    const acceptId = qs.find((x) => x.text === ACCEPT)!.id;
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: mapId, direction: 'down' });
    expect(texts(s)).toEqual([PAGE_SCOPE_Q, MAP_Q, ACTION_Q, CONTENT_Q, DATE_GAP, ACCEPT]);
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: acceptId, direction: 'up' });
    expect(texts(s)).toEqual([PAGE_SCOPE_Q, MAP_Q, ACTION_Q, CONTENT_Q, ACCEPT, DATE_GAP]);
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: acceptId, direction: 'down' });
    expect(texts(s)).toEqual([PAGE_SCOPE_Q, MAP_Q, ACTION_Q, CONTENT_Q, DATE_GAP, ACCEPT]);
    expect(clip(s).match(/includes and excludes/g)).toHaveLength(1);
  });

  it('keeps the moved order across hide and restore of the conflict group in the middle', () => {
    let s = analyzeToState(MAP);
    const mapId = deriveQuestions(s).find((x) => x.text === MAP_Q)!.id;
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: mapId, direction: 'down' });
    expect(texts(s)).toEqual([PAGE_SCOPE_Q, MAP_Q, ACTION_Q, CONTENT_Q, DATE_GAP, ACCEPT]);

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: mapId, hidden: true });
    expect(texts(s)).toEqual([PAGE_SCOPE_Q, ACTION_Q, CONTENT_Q, DATE_GAP, ACCEPT]);
    expect(clip(s)).not.toContain('includes and excludes');

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: mapId, hidden: false });
    expect(texts(s)).toEqual([PAGE_SCOPE_Q, MAP_Q, ACTION_Q, CONTENT_Q, DATE_GAP, ACCEPT]);
    expect(clip(s)).toBe(
      ['Questions for the client', `1. ${PAGE_SCOPE_Q}`, `2. ${MAP_Q}`, `3. ${ACTION_Q}`, `4. ${CONTENT_Q}`, `5. ${DATE_GAP}`, `6. ${ACCEPT}`].join('\n'),
    );
  });
});

describe('FEAT-003: related questions combine into one group with stable identity', () => {
  const GAP_PAGES = 'Which exact pages should be included at launch?';
  const DATE_GAP = 'Which date should the site go live?';
  const ACCEPT = 'What will you check before approving it?';
  const PAGES_Q =
    'Which page count applies to the site at launch: "Three pages" or "Five pages"? Please give the exact count if it is a different one.';
  const BUDGET_Q = 'Which budget applies: "INR 50000" or "INR 60000"? Please give the exact amount if it is a different one.';
  const CURRENCY_Q =
    'The budget is stated in more than one currency: "INR 50000" and "USD 800". Which currency applies, and what is the amount?';
  const texts = (s: ReviewState) => deriveQuestions(s).map((q) => q.text);
  const PAGES = 'Build a website. Three pages at launch. Five pages at launch.';

  it('competing same-phase page counts become one question with neither count confirmed', () => {
    const s = analyzeToState(PAGES);
    const qs = deriveQuestions(s);
    expect(qs.filter((q) => q.text === PAGES_Q)).toHaveLength(1);
    const q = qs.find((x) => x.text === PAGES_Q)!;
    expect(q.decisionIds).toHaveLength(2);
    expect(q.id).toBe(q.decisionIds[0]);
    for (const id of q.decisionIds) {
      expect(s.byId[id]!.finding.kind).toBe('unclear');
      expect(s.byId[id]!.review).not.toBe('accepted');
    }
    expect(texts(s)).toContain(GAP_PAGES);
    expect(clip(s)).toContain(`1. ${PAGES_Q}`);
    expect(clip(s).match(/Which page count/g)).toHaveLength(1);
  });

  it('three pages at launch and five in phase two stay separate', () => {
    const s = analyzeToState('Build a website. Three pages at launch, five in phase two.');
    expect(texts(s).some((t) => t.includes('Which page count'))).toBe(false);
  });

  it('page count group: edit, hide and restore act on the whole group and change the clipboard', () => {
    let s = analyzeToState(PAGES);
    const id = deriveQuestions(s).find((q) => q.text === PAGES_Q)!.id;
    const members = deriveQuestions(s).find((q) => q.id === id)!.decisionIds;

    s = run(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: id, text: 'Is it three or five pages?' });
    expect(clip(s)).toContain('Is it three or five pages?');
    expect(clip(s)).not.toContain('Which page count');
    expect(clip(s, 'combined')).toContain('Is it three or five pages?');
    expect(deriveQuestions(s).find((q) => q.id === id)!.decisionIds).toEqual(members);
    for (const m of members) expect(s.byId[m]!.questionOverride).toBe('Is it three or five pages?');

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: members[1]!, hidden: true });
    for (const mode of ['questions', 'combined'] as const) {
      expect(formatOutput(s, mode).text).not.toContain('three or five');
    }
    expect(deriveHiddenQuestions(s)).toHaveLength(1);
    // Hiding the prompt leaves both counts unresolved.
    for (const m of members) expect(s.byId[m]!.finding.kind).toBe('unclear');
    expect(formatOutput(s, 'brief').text).not.toContain('Three pages\n');

    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: id, hidden: false });
    expect(clip(s).match(/three or five/g)).toHaveLength(1);
    expect(deriveHiddenQuestions(s)).toHaveLength(0);
  });

  it('page count group: move keeps both members together and the preview matches the clipboard', () => {
    let s = analyzeToState(PAGES);
    const id = deriveQuestions(s)[0]!.id;
    expect(deriveQuestions(s)[0]!.text).toBe(PAGES_Q);
    s = run(s, { type: 'MOVE_QUESTION', sessionId: 1, decisionId: id, direction: 'down' });
    expect(texts(s)).toEqual([
      GAP_PAGES,
      PAGES_Q,
      'What must visitors be able to do at launch?',
      'Who will supply the final copy and images?',
      DATE_GAP,
      ACCEPT,
    ]);
    expect(clip(s)).toBe(
      [
        'Questions for the client',
        `1. ${GAP_PAGES}`,
        `2. ${PAGES_Q}`,
        '3. What must visitors be able to do at launch?',
        '4. Who will supply the final copy and images?',
        `5. ${DATE_GAP}`,
        `6. ${ACCEPT}`,
      ].join('\n'),
    );
  });

  it('competing budgets in one currency combine into one question', () => {
    const s = analyzeToState('Build a website. Budget is INR 50000. Budget is INR 60000.');
    expect(texts(s).filter((t) => t === BUDGET_Q)).toHaveLength(1);
    const q = deriveQuestions(s).find((x) => x.text === BUDGET_Q)!;
    expect(q.decisionIds).toHaveLength(2);
  });

  it('mixed-currency budgets ask which currency applies without converting or comparing', () => {
    let s = analyzeToState('Build a website. Budget is INR 50000. Budget is USD 800.');
    const q = deriveQuestions(s).find((x) => x.text === CURRENCY_Q)!;
    expect(q).toBeDefined();
    expect(q.decisionIds).toHaveLength(2);
    expect(clip(s)).not.toMatch(/Which budget applies/);
    expect(clip(s)).not.toMatch(/\b(?:approximately|equivalent|about)\b/i);
    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: q.id, hidden: true });
    expect(clip(s)).not.toContain('more than one currency');
    s = run(s, { type: 'HIDE_QUESTION', sessionId: 1, decisionId: q.id, hidden: false });
    expect(clip(s).match(/more than one currency/g)).toHaveLength(1);
  });

  it('a single budget range is one fact and recurring hosting stays separate from the budget', () => {
    const s = analyzeToState('Build a website. Budget is INR 50000 to INR 60000. Hosting is INR 2,500 per month.');
    expect(texts(s).some((t) => /Which budget|currency/.test(t))).toBe(false);
    const budgets = Object.values(s.byId).filter((d) => d.finding.topic.field === 'budget');
    expect(budgets).toHaveLength(1);
  });

  it('competing budgets plus recurring hosting keep hosting out of the budget group', () => {
    const s = analyzeToState('Build a website. Budget is INR 50000. Budget is INR 60000. Hosting is INR 2,500 per month.');
    const q = deriveQuestions(s).find((x) => x.text === BUDGET_Q)!;
    expect(q.decisionIds.map((id) => s.byId[id]!.finding.topic.field)).toEqual(['budget', 'budget']);
  });

  it('two different custom questions on one group are both preserved and the overlap is flagged', () => {
    let s = analyzeToState(PAGES);
    const q = deriveQuestions(s).find((x) => x.text === PAGES_Q)!;
    const [a, b] = q.decisionIds as [string, string];
    s = {
      ...s,
      byId: {
        ...s.byId,
        [a]: { ...s.byId[a]!, questionOverride: 'Are there three pages?' },
        [b]: { ...s.byId[b]!, questionOverride: 'Are there five pages?' },
      },
    };
    const merged = deriveQuestions(s).find((x) => x.id === a)!;
    expect(merged.overlap).toBe(true);
    expect(merged.text).toContain('Are there three pages?');
    expect(merged.text).toContain('Are there five pages?');
    expect(clip(s)).toContain('Are there three pages?');
    expect(clip(s)).toContain('Are there five pages?');
    // Editing resolves the overlap and membership never changes.
    s = run(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: a, text: 'How many pages?' });
    const after = deriveQuestions(s).find((x) => x.id === a)!;
    expect(after.overlap).toBe(false);
    expect(after.decisionIds).toEqual([a, b]);
    expect(clip(s)).toContain('How many pages?');
  });

  it('a single custom edit is not flagged as an overlap', () => {
    let s = analyzeToState(PAGES);
    const id = deriveQuestions(s)[0]!.id;
    s = run(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: id, text: 'How many pages?' });
    expect(deriveQuestions(s)[0]!.overlap).toBe(false);
  });
});
