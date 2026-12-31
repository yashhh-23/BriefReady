import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import type { ReviewState } from '../../src/review/actions';

const webLoaded = loadProfile('website');
if (!webLoaded.ok) throw new Error('website profile failed');
const websiteProfile = webLoaded.profile;
const seg = createIntlSegmenter();

function analyzeToState(source: string): ReviewState {
  const res = analyzeRequest({ source, revision: 1, profile: websiteProfile, segmenter: seg });
  return reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
}

function confirmAll(state: ReviewState): ReviewState {
  return reviewReducer(state, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: state.sessionId });
}

/** Sections of the brief keyed by heading, so assertions target the right section. */
function sections(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('- ') || line.startsWith('  ')) out[current] = `${out[current] ?? ''}${line}\n`;
    else if (line.trim()) {
      current = line.trim();
      out[current] ??= '';
    }
  }
  return out;
}

function runBrief(source: string) {
  const state = confirmAll(analyzeToState(source));
  const brief = formatOutput(state, 'brief').text;
  return {
    state,
    brief,
    checklist: formatOutput(state, 'checklist').text,
    questions: formatOutput(state, 'questions').text,
    sec: sections(brief),
  };
}



describe('F1: "leave ... out" exclusions', () => {
  for (const src of [
    'We need a website. Please leave login out.',
    'We need a website. Please leave out login.',
    'We need a website. Please leave the login page out of phase one.',
  ]) {
    it(`excludes login and keeps the website: ${src}`, () => {
      const r = runBrief(src);
      expect(r.sec['Confirmed scope']).toBe('- website\n');
      expect(r.sec['Out of scope']).toMatch(/login/);
      expect(r.checklist).toMatch(/\[ \] website/);
      expect(r.checklist).not.toMatch(/\[ \] login/);
    });
  }

  it('control: "leave" without "out" does not exclude', () => {
    const r = runBrief('We need a website. Please leave the login for the client to test.');
    expect(r.sec['Out of scope']).toBeUndefined();
  });
});

describe('F2: trailing exclusion keeps the main deliverable', () => {
  it('"A 3-page website, with login not included."', () => {
    const r = runBrief('A 3-page website, with login not included.');
    expect(r.sec['Confirmed scope']).toMatch(/website/);
    expect(r.sec['Confirmed scope']).toMatch(/3-page/);
    expect(r.sec['Confirmed scope']).not.toMatch(/login/);
    expect(r.sec['Out of scope']).toMatch(/login/);
    expect(r.sec['Out of scope']).not.toMatch(/website|3-page/);
    expect(r.checklist).toMatch(/\[ \] website/);
  });

  it('control: "Website with menu and map, no online ordering."', () => {
    const r = runBrief('Website with menu and map, no online ordering.');
    expect(r.sec['Confirmed scope']).toContain('Website');
    expect(r.sec['Confirmed scope']).toContain('menu');
    expect(r.sec['Confirmed scope']).toContain('map');
    expect(r.sec['Out of scope']).toMatch(/online ordering/);
  });
});

describe('F3: current circumstances are not scope', () => {
  it('"We don\'t have a website. Please build one." requests a website', () => {
    const r = runBrief("We don't have a website. Please build one.");
    expect(r.sec['Confirmed scope']).toBe('- website\n');
    expect(r.sec['Out of scope']).toBeUndefined();
    expect(r.checklist).toMatch(/\[ \] website/);
  });

  it('"We already have a website. We only need a logo." requests only the logo', () => {
    const r = runBrief('We already have a website. We only need a logo.');
    expect(r.sec['Confirmed scope']).toBe('- logo\n');
    expect(r.checklist).toMatch(/\[ \] logo/);
    expect(r.checklist).not.toMatch(/website/);
  });

  it('control: "We don\'t want a website." is still excluded', () => {
    const r = runBrief("We don't want a website.");
    expect(r.sec['Out of scope']).toMatch(/website/);
    expect(r.sec['Confirmed scope']).toBeUndefined();
  });

  it('asks instead of guessing when "one" has no single antecedent', () => {
    const r = runBrief('Please build one.');
    expect(r.sec['Confirmed scope']).toBeUndefined();
    expect(r.questions).toMatch(/What should be built/);
  });
});

describe('F3 follow-up: negated possession of non-site objects', () => {
  it.each(['blog', 'shop', 'login'])('"We don\'t have a %s. We need a website." keeps the missing item out of scope and exclusions', (noun) => {
    const r = runBrief(`We don't have a ${noun}. We need a website.`);
    expect(r.sec['Confirmed scope']).toBe('- website\n');
    expect(r.sec['Out of scope']).toBeUndefined();
  });

  it('"We don\'t have a logo. Please design one." requests the logo with no stray open item', () => {
    const r = runBrief("We don't have a logo. Please design one.");
    expect(r.sec['Confirmed scope']).toBe('- logo\n');
    expect(r.questions).not.toMatch(/What should be built/);
    expect(r.checklist).toMatch(/\[ \] logo/);
  });

  it('control: asking for the blog after lacking it still requests the blog', () => {
    const r = runBrief("We don't have a blog. Please add a blog.");
    expect(r.sec['Confirmed scope']).toContain('blog');
  });
});

describe('F7 follow-up: "not after" is a date bound, not an exclusion', () => {
  it('"Complete not after 15 May 2027." keeps the website in scope and the date', () => {
    const r = runBrief('Build a website. Complete not after 15 May 2027.');
    expect(r.sec['Confirmed scope']).toContain('website');
    expect(r.sec['Out of scope']).toBeUndefined();
    expect(r.brief).toContain('15 May 2027');
  });

  it('control: a plain "No map" is still excluded', () => {
    const r = runBrief('Build a website. No map.');
    expect(r.sec['Out of scope']).toMatch(/map/);
  });
});

describe('F5: amounts keep period, unit, and tax qualifiers', () => {
  it.each([
    ['Build a website. Budget ₹2,500 per month.', 'Budget: ₹2,500 per month'],
    ['Build a website. Budget is ₹1,20,000 plus GST.', 'Budget: ₹1,20,000 plus GST'],
    ['Build a website. Budget is ₹60,000 annually.', 'Budget: ₹60,000 annually'],
    ['Build a website. Budget is ₹50,000 one-time.', 'Budget: ₹50,000 one-time'],
    ['Build a website. Budget is ₹2,500 per month plus GST.', 'Budget: ₹2,500 per month plus GST'],
  ])('%s', (src, expected) => {
    expect(runBrief(src).sec['Confirmed details']).toContain(expected);
  });

  it('control: a plain amount stays as written', () => {
    const r = runBrief('Build a website. Budget is ₹50,000.');
    expect(r.sec['Confirmed details']).toContain('Budget: ₹50,000\n');
  });
});

describe('F6: "maybe" applies only to the optional phrase', () => {
  it('"We need a website, maybe a map."', () => {
    const r = runBrief('We need a website, maybe a map.');
    expect(r.sec['Confirmed scope']).toBe('- website\n');
    expect(r.questions).toMatch(/"map"/);
    expect(r.checklist).not.toMatch(/map/);
  });

  it('control: a fully hedged sentence stays unresolved', () => {
    const r = runBrief('Maybe a website, maybe a map.');
    expect(r.sec['Confirmed scope']).toBeUndefined();
  });
});

describe('F7: month-first dates and upper-bound deadlines', () => {
  it('"Launch on June 1, 2027."', () => {
    const r = runBrief('Build a website. Launch on June 1, 2027.');
    expect(r.sec['Confirmed details']).toContain('Launch: June 1, 2027');
    expect(r.questions).not.toMatch(/go live/);
  });

  it('"No later than 15 May 2027." keeps the qualifier', () => {
    const r = runBrief('Build a website. No later than 15 May 2027.');
    expect(r.sec['Confirmed details']).toContain('No later than 15 May 2027');
    expect(r.sec['Confirmed scope']).toBe('- website\n');
    expect(r.sec['Out of scope']).toBeUndefined();
  });

  it('rejects impossible calendar dates in both orders', () => {
    for (const src of ['Build a website. Launch on April 31, 2027.', 'Build a website. No later than 31 April 2027.']) {
      const r = runBrief(src);
      expect(r.sec['Confirmed details'] ?? '', src).not.toMatch(/April 31|31 April/);
      expect(r.questions, src).toMatch(/not a valid calendar date/);
    }
  });

  it('control: day-first dates still work', () => {
    expect(runBrief('Build a website. Launch on 1 June 2027.').sec['Confirmed details']).toContain('Launch: 1 June 2027');
  });
});

describe('F8: Indian currency aliases', () => {
  it('"Rs. 50,000" is not a sentence break and becomes the budget', () => {
    const r = runBrief('We need a website. Our budget is Rs. 50,000.');
    expect(r.sec['Confirmed details']).toContain('Budget: Rs. 50,000');
    expect(r.questions).not.toMatch(/currency/i);
  });

  it('"Budget is 50000 rupees."', () => {
    const r = runBrief('Build a website. Budget is 50000 rupees.');
    expect(r.sec['Confirmed details']).toContain('Budget: 50000 rupees');
    expect(r.questions).not.toMatch(/currency/i);
  });

  it('control: a genuinely unspecified currency is still asked about', () => {
    const r = runBrief('Build a website. Budget is 50000.');
    expect(r.brief).not.toMatch(/Budget: 50000/);
    expect(r.questions).toMatch(/Which currency applies to the "50000" budget/);
  });

  it('control: normal sentences ending in a period still split', () => {
    const r = runBrief('Build a website. Budget is Rs. 50,000. Launch on 1 June 2027.');
    expect(r.sec['Confirmed details']).toContain('Budget: Rs. 50,000');
    expect(r.sec['Confirmed details']).toContain('Launch: 1 June 2027');
  });
});
