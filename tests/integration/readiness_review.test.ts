import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { deriveQuestions } from '../../src/outputs/questions';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import type { ProfileId } from '../../src/domain/types';

const seg = createIntlSegmenter();
const webLoaded = loadProfile('website');
const genLoaded = loadProfile('general');
if (!webLoaded.ok || !genLoaded.ok) throw new Error('profiles failed');
const web = webLoaded.profile;
const gen = genLoaded.profile;

function analyzeAndAcceptAll(source: string, profileId: ProfileId = 'website') {
  const profile = profileId === 'website' ? web : gen;
  const result = analyzeRequest({ source, revision: 1, profile, segmenter: seg });
  let state = reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result,
    nextSeq: result.decisions.length,
  });
  state = reviewReducer(state, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: 1 });
  return { result, state };
}

describe('Round 2 readiness review regressions', () => {
  describe('1. Withdrawn date, budget, or feature never survives confirmation', () => {
    it('withdraws launch date when followed by "Ignore that date, we have not decided yet."', () => {
      const { state } = analyzeAndAcceptAll(
        'Build a website. Launch on 12 March 2027. Ignore that date, we have not decided yet.',
      );
      const brief = formatOutput(state, 'brief').text;
      const combined = formatOutput(state, 'combined').text;
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(brief).not.toMatch(/Confirmed details[\s\S]*12 March 2027/);
      expect(combined).not.toMatch(/Out of scope[\s\S]*decided yet/i);
      expect(combined).not.toMatch(/Out of scope[\s\S]*Ignore that date/i);
      expect(questions.some((q) => /12 March 2027/.test(q) && /date/i.test(q))).toBe(true);
    });

    it('withdraws budget when followed by "Ignore that budget, it is undecided."', () => {
      const { state } = analyzeAndAcceptAll(
        'Build a site. Budget ₹50,000. Ignore that budget, it is undecided.',
      );
      const brief = formatOutput(state, 'brief').text;
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(brief).not.toMatch(/Confirmed details[\s\S]*₹50,000/);
      expect(questions.some((q) => /₹50,000/.test(q) && /budget/i.test(q))).toBe(true);
    });

    it('blocks login from confirmed scope when followed by "Actually, remove login."', () => {
      const { state } = analyzeAndAcceptAll('Build a website. Add login. Actually, remove login.');
      const checklist = formatOutput(state, 'checklist').text;
      const tasks = checklist.split('Out of scope')[0] ?? '';
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(tasks.toLowerCase()).not.toContain('login');
      expect(questions.some((q) => /login/i.test(q))).toBe(true);
    });

    it('flags multiple dates as ambiguous targets on generic "Ignore that."', () => {
      const { state } = analyzeAndAcceptAll(
        'Build a website. Photos due on 8 March 2027. Launch on 12 March 2027. Ignore that.',
      );
      const brief = formatOutput(state, 'brief').text;
      expect(brief).not.toMatch(/Confirmed details[\s\S]*12 March 2027/);
      expect(brief).not.toMatch(/Confirmed details[\s\S]*8 March 2027/);
    });
  });

  describe('2. Conflicting sole ownership collapses into one open question', () => {
    it('flags "We will provide photos. You provide photos." as one ownership conflict', () => {
      const { state } = analyzeAndAcceptAll('Build a website. We will provide photos. You provide photos.');
      const brief = formatOutput(state, 'brief').text;
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(brief).not.toContain('Client supplies photos');
      expect(brief).not.toContain('Builder supplies photos');
      expect(questions.some((q) => q === 'Who will supply the photos, you or the project team?')).toBe(true);
    });

    it('allows different actions on the same asset to coexist (client supplies, builder edits)', () => {
      const { state } = analyzeAndAcceptAll('Build a website. We will provide photos. You will edit photos.');
      const brief = formatOutput(state, 'brief').text;

      expect(brief).toContain('Client supplies photos');
      expect(brief).toContain('Builder edits photos');
    });
  });

  describe('3. Café follow-up retires ASAP question cleanly, and withdrawal restores one', () => {
    const cafeBase =
      'Build a one-page site for our café with a menu and a map. We’ll send the photos. Make it modern and launch ASAP. No online ordering at launch.';

    it('keeps only design and approval open once the exact launch date is accepted', () => {
      const { state } = analyzeAndAcceptAll(`${cafeBase}\n\nI’ll send the menu. Go live on 12 March 2027.`);
      const brief = formatOutput(state, 'brief').text;
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(brief).toContain('Launch: 12 March 2027');
      expect(brief.toLowerCase()).not.toContain('launch date: to be confirmed');
      expect(questions).toHaveLength(2);
      expect(questions.some((q) => /style/i.test(q))).toBe(true);
      expect(questions.some((q) => /approv/i.test(q))).toBe(true);
    });

    it('restores exactly one launch question if the exact date is withdrawn', () => {
      const { state } = analyzeAndAcceptAll(
        `${cafeBase}\n\nI’ll send the menu. Go live on 12 March 2027. Ignore that date.`,
      );
      const brief = formatOutput(state, 'brief').text;
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(brief).not.toMatch(/Confirmed details[\s\S]*12 March 2027/);
      const launchQs = questions.filter((q) => /date/i.test(q) || /go live/i.test(q));
      expect(launchQs).toHaveLength(1);
    });
  });

  describe('4. Official vague website example asks the four central decisions first', () => {
    it('asks page scope, visitor action, content owner, and "quickly" launch date', () => {
      const { state } = analyzeAndAcceptAll('Build a modern website quickly.');
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(questions.slice(0, 4)).toEqual([
        'Is this a single page or a multi-page site, and which pages are essential?',
        'What must visitors be able to do at launch?',
        'Who will supply the final copy and images?',
        'What launch date does "quickly" mean?',
      ]);
      expect(questions.some((q) => /approv/i.test(q))).toBe(true);
      expect(questions.some((q) => /style/i.test(q))).toBe(true);
    });
  });

  describe('5. Opposite phases inside one sentence stay separate', () => {
    it('separates "three pages at launch and five pages in phase two"', () => {
      const { state } = analyzeAndAcceptAll(
        'Build a site. We want three pages at launch and five pages in phase two.',
      );
      const brief = formatOutput(state, 'brief').text;
      const questions = deriveQuestions(state).map((q) => q.text);

      expect(brief).toContain('three pages (launch)');
      expect(brief).toContain('Phase two expands to five pages');
      expect(questions.some((q) => /Which page count applies/i.test(q))).toBe(false);
    });

    it('keeps "three to five pages" as a single range', () => {
      const { state } = analyzeAndAcceptAll('Build a site with three to five pages.');
      const brief = formatOutput(state, 'brief').text;
      expect(brief).toContain('three to five pages');
    });
  });

  describe('6. Sparse requests get properly targeted prompts', () => {
    it('asks deliverable first for "Need something nice." in Website mode', () => {
      const { state } = analyzeAndAcceptAll('Need something nice.', 'website');
      const questions = deriveQuestions(state).map((q) => q.text);
      expect(questions[0]).toBe('What should the final output or website be?');
    });

    it('asks file formats for "Design a logo." in General mode', () => {
      const { state } = analyzeAndAcceptAll('Design a logo.', 'general');
      const questions = deriveQuestions(state).map((q) => q.text);
      expect(questions.some((q) => /file formats/i.test(q))).toBe(true);
    });

    it('produces zero questions for a complete SVG logo request', () => {
      const { state } = analyzeAndAcceptAll(
        'Deliver one SVG logo on 12 May 2027. I will provide the final artwork. I will approve when the SVG matches my artwork.',
        'general',
      );
      const questions = deriveQuestions(state);
      expect(questions).toHaveLength(0);
    });
  });
});
