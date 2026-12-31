import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { deriveQuestions } from '../../src/outputs/questions';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import { selectCoverage } from '../../src/review/selectors';
import type { ReviewState } from '../../src/review/actions';
import { RESTAURANT } from '../fixtures/scenarios';

/** Plan section 10: the final acceptance scenario, reviewed in Website and General profiles. */

function review(profileId: 'website' | 'general'): ReviewState {
  const loaded = loadProfile(profileId);
  if (!loaded.ok) throw new Error(profileId);
  const result = analyzeRequest({ source: RESTAURANT, revision: 1, profile: loaded.profile, segmenter: createIntlSegmenter() });
  return reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source: RESTAURANT,
    result,
    nextSeq: result.decisions.length,
  });
}

const quote = (ref: { start: number; end: number }) => RESTAURANT.slice(ref.start, ref.end);

describe.each(['website', 'general'] as const)('restaurant acceptance scenario (%s profile)', (profileId) => {
  const state = review(profileId);
  const decisions = state.orderedIds.map((id) => state.byId[id]!);
  const find = (field: string, subject?: string) =>
    decisions.filter((d) => d.finding.topic.field === field && (subject === undefined || d.finding.topic.subject === subject));
  const questions = deriveQuestions(state).map((q) => q.text);
  const brief = formatOutput(state, 'brief').text;
  const everything = JSON.stringify(decisions.map((d) => d.finding)) + questions.join('\n') + brief;

  it('scope: three pages, named features with evidence, dark mode and widget as review prompts', () => {
    const pages = find('page_count');
    expect(pages).toHaveLength(1);
    expect(quote((pages[0]!.finding as { refs: { start: number; end: number }[] }).refs[0]!)).toBe('three-page');
    for (const subject of ['menu', 'map']) {
      const d = find('feature', subject);
      expect(d).toHaveLength(1);
      expect(d[0]!.finding.kind).toBe('confirmed');
    }
    const flagged = selectCoverage(state).map((c) => c.label.toLowerCase());
    expect(flagged).toEqual(['dark mode', 'table reservation widget']);
  });

  it('scope: no named map provider or other unsupported implementation choice', () => {
    expect(everything).not.toMatch(/google|mapbox|openstreet|leaflet|stripe|wordpress|react/i);
  });

  it('dependencies: photos and logo are client supplied', () => {
    expect(find('ownership', 'photos')[0]!.finding).toMatchObject({ kind: 'confirmed', value: 'Client supplies photos' });
    expect(find('ownership', 'logo')[0]!.finding).toMatchObject({ kind: 'confirmed', value: 'Client supplies logo' });
  });

  it('money: 1.5 lakh stays the project budget and 2,500 hosting is separate and excluded from it', () => {
    const budgets = find('budget');
    expect(budgets).toHaveLength(1);
    expect(budgets[0]!.finding).toMatchObject({ kind: 'confirmed', value: 'Budget: ₹1.5 lakh' });
    const budgetRef = (budgets[0]!.finding as { refs: { start: number; end: number }[] }).refs[0]!;
    expect(quote(budgetRef)).toBe('₹1.5 lakh');
    const hosting = find('exclusion').filter((d) => /hosting/.test(d.finding.topic.subject));
    expect(hosting).toHaveLength(1);
    const ref = (hosting[0]!.finding as { refs: { start: number; end: number }[] }).refs[0]!;
    expect(quote(ref)).toContain('monthly hosting charges of ₹2,500');
    expect(ref.start >= budgetRef.end || ref.end <= budgetRef.start).toBe(true);
    expect(hosting[0]!.finding).toMatchObject({ scope: 'excluded' });
    expect(everything).not.toMatch(/₹\s?4,?000|1,?52,?500|152500/);
  });

  it('timing: the launch date is preserved and the only date', () => {
    const dates = find('date');
    expect(dates).toHaveLength(1);
    expect(dates[0]!.finding).toMatchObject({ kind: 'confirmed', topic: { subject: 'launch' }, value: 'Launch: 15 February 2027' });
    expect(questions.join('\n')).not.toMatch(/which date applies/i);
  });

  it('exclusions: no launch payments, Razorpay stays a tentative phase two question', () => {
    expect(find('exclusion', 'payments')[0]!.finding).toMatchObject({ kind: 'confirmed', scope: 'excluded' });
    const razorpay = find('optional_scope', 'razorpay');
    expect(razorpay).toHaveLength(1);
    expect(razorpay[0]!.finding).toMatchObject({ kind: 'unclear', topic: { phase: 'phase_two' } });
    expect(questions).toContain('Should "Razorpay" be planned for phase two or left out of scope?');
  });

  it('clarification: asks for a design reference and acceptance criteria, once each, with no duplicates', () => {
    expect(questions.filter((q) => /style you have in mind/.test(q))).toHaveLength(1);
    expect(questions.filter((q) => /approving/.test(q))).toHaveLength(1);
    expect(new Set(questions).size).toBe(questions.length);
    const ids = deriveQuestions(state).flatMap((q) => q.decisionIds);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('restaurant acceptance scenario (website only)', () => {
  const state = review('website');
  const questions = deriveQuestions(state).map((q) => q.text);

  it('asks for the page names and the menu content owner', () => {
    expect(questions).toContain('Which exact pages should be included at launch?');
    expect(questions).toContain('Who will supply the menu and prices?');
  });

  it('asks exactly the expected questions', () => {
    expect([...questions].sort()).toEqual(
      [
        'Should "Razorpay" be planned for phase two or left out of scope?',
        'Which exact pages should be included at launch?',
        'Who will supply the menu and prices?',
        'What will you check before approving it?',
        'Which website best shows the style you have in mind?',
      ].sort(),
    );
  });
});
