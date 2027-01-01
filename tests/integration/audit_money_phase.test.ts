import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { extractQuantitiesAndCurrencies, isGroundedInRefs } from '../../src/domain/invariants';
import { findCurrencies, normalizeCurrency, parseNumberText } from '../../src/domain/quantities';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { loadProfile, validateProfile } from '../../src/profiles/schema';
import type { ReviewAction, ReviewState } from '../../src/review/actions';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import type { Decision, ProfileId } from '../../src/domain/types';

const seg = createIntlSegmenter();

function analyze(source: string, profileId: ProfileId = 'website') {
  const loaded = loadProfile(profileId);
  if (!loaded.ok) throw new Error('profile');
  return analyzeRequest({ source, revision: 1, profile: loaded.profile, segmenter: seg });
}

function toState(source: string, profileId: ProfileId = 'website'): ReviewState {
  const res = analyze(source, profileId);
  let s = reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
  s = reviewReducer(s, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: 1 } as ReviewAction);
  return s;
}

const decisionsOf = (source: string, profileId: ProfileId = 'website'): Decision[] => analyze(source, profileId).decisions;
const brief = (s: ReviewState) => formatOutput(s, 'brief').text;
const questions = (s: ReviewState) => formatOutput(s, 'questions').text;
const find = (ds: Decision[], field: string, pred: (d: Decision) => boolean = () => true) =>
  ds.filter((d) => d.finding.topic.field === field && pred(d));
const valueOf = (d: Decision) => ('value' in d.finding ? d.finding.value : '');

describe('audit 1.3: currency, budget and range rules', () => {
  it('"Budget is ₹50,000 and 5 pages" keeps the budget and the five-page requirement apart', () => {
    const src = 'Build a website. Budget is ₹50,000 and 5 pages.';
    const ds = decisionsOf(src);
    const budgets = find(ds, 'budget');
    expect(budgets).toHaveLength(1);
    expect(budgets[0]!.finding.kind).toBe('confirmed');
    expect(valueOf(budgets[0]!)).toBe('Budget: ₹50,000');
    expect(find(ds, 'page_count').map(valueOf)).toEqual(['5 pages (launch)']);
    expect(ds.some((d) => d.finding.kind === 'unclear')).toBe(false);
    const s = toState(src);
    expect(brief(s)).toContain('Budget: ₹50,000');
    expect(brief(s)).toContain('5 pages');
    expect(brief(s)).not.toContain('₹50,000 and 5');
    expect(questions(s)).not.toContain('₹50,000 and 5');
  });

  it('control: "between ₹X and ₹Y" is still one range', () => {
    const ds = decisionsOf('Build a website. Budget between ₹40,000 and ₹60,000.');
    const budgets = find(ds, 'budget');
    expect(budgets).toHaveLength(1);
    expect(budgets[0]!.finding.kind).toBe('confirmed');
    expect(valueOf(budgets[0]!)).toBe('Budget: between ₹40,000 and ₹60,000');
  });

  it('"between ₹X and Y" shares the currency, but a bare endpoint followed by another unit is refused', () => {
    expect(valueOf(find(decisionsOf('Build a website. Budget between ₹40,000 and 60,000.'), 'budget')[0]!)).toBe(
      'Budget: between ₹40,000 and 60,000',
    );
    const ds = decisionsOf('Build a website. Budget ₹50,000 to 5 weeks.');
    expect(valueOf(find(ds, 'budget')[0]!)).toBe('Budget: ₹50,000');
  });

  it('a bare "and" without "between" does not join two amounts into a range', () => {
    const ds = decisionsOf('Build a website. Budget ₹40,000 and ₹60,000.');
    expect(find(ds, 'budget').map(valueOf).sort()).toEqual(['Budget: ₹40,000', 'Budget: ₹60,000']);
  });

  it('USD 500 to INR 600 asks which currency applies and is never confirmed as a range', () => {
    const src = 'Build a website. Budget USD 500 to INR 600.';
    const ds = decisionsOf(src);
    const budget = find(ds, 'budget');
    expect(budget).toHaveLength(1);
    expect(budget[0]!.finding.kind).toBe('unclear');
    expect('reasonCode' in budget[0]!.finding && budget[0]!.finding.reasonCode).toBe('MIXED_CURRENCY_RANGE');
    const s = toState(src);
    expect(brief(s)).not.toContain('USD 500 to INR 600');
    expect(questions(s)).toContain('Which currency applies to "USD 500 to INR 600"?');
  });

  it('hosting per month is a recurring cost, separate from the project budget', () => {
    const src = 'Our budget is ₹50,000 and hosting costs ₹1,000 per month.';
    const ds = decisionsOf(src);
    expect(find(ds, 'budget').map((d) => [d.finding.kind, valueOf(d)])).toEqual([['confirmed', 'Budget: ₹50,000']]);
    const recurring = find(ds, 'price');
    expect(recurring.map(valueOf)).toEqual(['Recurring cost: ₹1,000 per month']);
    expect(ds.some((d) => 'reasonCode' in d.finding && d.finding.reasonCode === 'COMPETING_VALUES')).toBe(false);
    const out = brief(toState(src));
    expect(out).toContain('Budget: ₹50,000');
    expect(out).toContain('Recurring cost: ₹1,000 per month');
  });

  it('"was ... last year, now ..." keeps the prior budget as context and identifies the current one', () => {
    const src = 'Budget was ₹5,000 last year, now ₹20,000.';
    const ds = decisionsOf(src);
    expect(find(ds, 'budget').map(valueOf)).toEqual(['Budget: ₹20,000']);
    expect(find(ds, 'price').map(valueOf)).toEqual(['Previous budget (context only): ₹5,000']);
    const out = brief(toState(src));
    expect(out).toContain('Budget: ₹20,000');
    expect(out).toContain('Previous budget (context only): ₹5,000');
  });

  it('"Rs. 50,000" and "50000 rupees" normalize to the same currency and quantity in every layer', () => {
    for (const text of ['Rs. 50,000', 'Rs.50,000', '50000 rupees', '₹50,000', 'INR 50000', '₹0.5 lakh']) {
      const q = extractQuantitiesAndCurrencies(text);
      expect([...q.currencies]).toEqual(['inr']);
      expect([...q.quantities]).toEqual(text.includes('lakh') ? ['50000'] : ['50000']);
    }
    expect(normalizeCurrency('Rs.')).toBe('inr');
    expect(normalizeCurrency('rupees')).toBe('inr');
    expect([...findCurrencies('USD 5 or £7')].sort()).toEqual(['gbp', 'usd']);
    // The equivalent INR edit passes the direct evidence check.
    const source = 'Build a website. Budget is Rs. 50,000.';
    const start = source.indexOf('Rs.');
    const refs = [{ revision: 1, start, end: source.length - 1 }];
    expect(isGroundedInRefs('INR 50000', source, refs)).toBe(true);
    expect(isGroundedInRefs('₹50,000', source, refs)).toBe(true);
    expect(isGroundedInRefs('USD 50000', source, refs)).toBe(false);
    const rupees = 'Budget is 50000 rupees.';
    expect(isGroundedInRefs('INR 50,000', rupees, [{ revision: 1, start: 10, end: rupees.length - 1 }])).toBe(true);
  });

  it('the engine reads "Rs. 50,000" and "50000 rupees" as project budgets', () => {
    for (const src of ['Build a website. Budget is Rs. 50,000.', 'Build a website. Budget 50000 rupees.']) {
      const budgets = find(decisionsOf(src), 'budget');
      expect(budgets).toHaveLength(1);
      expect(budgets[0]!.finding.kind).toBe('confirmed');
    }
  });
});

describe('audit 1.7: phases are carried through fact creation', () => {
  it('budgets in different phases do not conflict and keep their phase in the client text', () => {
    const src = 'Build a site. Budget ₹10,000 at launch. Budget ₹20,000 in phase 2.';
    const ds = decisionsOf(src);
    const budgets = find(ds, 'budget');
    expect(budgets.map((d) => [d.finding.topic.phase, d.finding.kind, valueOf(d)])).toEqual([
      ['launch', 'confirmed', 'Budget: ₹10,000'],
      ['phase_two', 'confirmed', 'Budget: ₹20,000'],
    ]);
    const s = toState(src);
    expect(brief(s)).toContain('Budget: ₹10,000');
    expect(brief(s)).toContain('Budget: ₹20,000 (phase two)');
    expect(questions(s)).not.toContain('Should project use');
  });

  it('control: two different budgets in the same phase and currency still conflict', () => {
    const src = 'Build a site. Budget ₹10,000 at launch. Budget ₹20,000 at launch.';
    const budgets = find(decisionsOf(src), 'budget');
    expect(budgets).toHaveLength(2);
    expect(budgets.every((d) => d.finding.kind === 'unclear')).toBe(true);
    expect(budgets.every((d) => 'reasonCode' in d.finding && d.finding.reasonCode === 'COMPETING_VALUES')).toBe(true);
    const s = toState(src);
    expect(brief(s)).not.toMatch(/^- Budget: ₹10,000$/m);
    expect(questions(s)).toContain('Which budget applies: "₹10,000" or "₹20,000"? Please give the exact amount if it is a different one.');
  });

  it('budgets in different currencies are not compared as raw figures', () => {
    const budgets = find(decisionsOf('Build a site. Budget ₹50,000 for design. Budget $500 for hosting.'), 'budget');
    expect(budgets.every((d) => d.finding.kind === 'confirmed')).toBe(true);
  });

  it('"We supply photos in phase two." is phase-two ownership, shown as such', () => {
    const src = 'Build a website. We supply photos in phase two.';
    const own = find(decisionsOf(src), 'ownership');
    expect(own.map((d) => [d.finding.topic.phase, valueOf(d)])).toEqual([['phase_two', 'Client supplies photos']]);
    expect(brief(toState(src))).toContain('Client supplies photos (phase two)');
  });

  it('control: separate phase-one and phase-two launch dates keep their phases', () => {
    const src = 'Build a website. Launch on 1 June 2099 in phase one. Launch on 1 June 2100 in phase two.';
    const dates = find(decisionsOf(src), 'date', (d) => d.finding.kind === 'confirmed');
    expect(dates.map((d) => d.finding.topic.phase).sort()).toEqual(['launch', 'phase_two']);
  });

  it('a relative date in phase two is a phase-two question', () => {
    const dates = find(decisionsOf('Build a website. In phase two, deliver in 3 weeks.'), 'date', (d) => d.finding.kind === 'unclear');
    expect(dates.length).toBeGreaterThan(0);
    expect(dates.every((d) => d.finding.topic.phase === 'phase_two')).toBe(true);
  });
});

describe('audit 1.8: owned objects are not features unless inclusion is stated', () => {
  const featuresOf = (src: string) => find(decisionsOf(src), 'feature');

  it('"We have a logo and a menu." does not include the menu as a feature, and asks', () => {
    const src = 'Build a website. We have a logo and a menu.';
    const feats = featuresOf(src);
    expect(feats.map((d) => [d.finding.kind, valueOf(d)])).toEqual([['unclear', 'menu']]);
    const s = toState(src);
    expect(brief(s)).not.toMatch(/^- menu$/m);
    expect(brief(s)).toContain('Client already has menu');
    expect(questions(s)).toContain('You said you already have the menu. Should it appear on the new site?');
  });

  it('control: "We already have the menu. Please display it." is a confirmed feature quoting both sentences', () => {
    const src = 'Build a website. We already have the menu. Please display it.';
    const feats = featuresOf(src);
    expect(feats.map((d) => [d.finding.kind, valueOf(d)])).toEqual([['confirmed', 'menu']]);
    const f = feats[0]!.finding;
    expect(f.kind === 'confirmed' && f.refs.map((r) => src.slice(r.start, r.end))).toEqual(['menu', 'Please display it']);
    expect(brief(toState(src))).toMatch(/^- menu$/m);
  });

  it('control: inclusion wording in the same clause keeps the feature', () => {
    const feats = featuresOf('Build a website. We have the menu and want it displayed.');
    expect(feats.map((d) => [d.finding.kind, valueOf(d)])).toEqual([['confirmed', 'menu']]);
  });

  it('control: a menu that is not owned is still a feature', () => {
    expect(featuresOf('Build a website with a menu.').map((d) => [d.finding.kind, valueOf(d)])).toEqual([['confirmed', 'menu']]);
  });

  it('"Please display it." with nothing owned just before it adds no feature', () => {
    expect(featuresOf('Build a website. Please display it.')).toHaveLength(0);
  });
});

describe('audit 1.6: one number parser for digits and words', () => {
  const pages = (src: string) => find(decisionsOf(src), 'page_count');

  it('"eleven pages" is read like "11 pages" and "twelve pages"', () => {
    for (const [words, digits] of [['eleven', '11'], ['twelve', '12'], ['thirteen', '13'], ['twenty', '20']] as const) {
      const w = pages(`We need ${words} pages.`);
      const d = pages(`We need ${digits} pages.`);
      expect(w).toHaveLength(1);
      expect(d).toHaveLength(1);
      expect(w[0]!.finding.kind).toBe('confirmed');
      expect(valueOf(w[0]!)).toBe(`${words} pages (launch)`);
      expect(w[0]!.finding.topic).toEqual(d[0]!.finding.topic);
    }
    const out = brief(toState('Build a website. We need eleven pages.'));
    expect(out).toContain('eleven pages');
  });

  it('ranges read the same in words and digits, including "to" and dashes', () => {
    for (const [words, digits] of [
      ['ten to twelve pages', '10 to 12 pages'],
      ['eleven to twelve pages', '11 to 12 pages'],
      ['eleven-twelve pages', '11-12 pages'],
      ['up to eleven pages', 'up to 11 pages'],
    ] as const) {
      const w = pages(`We need ${words}.`);
      const d = pages(`We need ${digits}.`);
      expect(w).toHaveLength(1);
      expect(d).toHaveLength(1);
      expect('reasonCode' in w[0]!.finding && w[0]!.finding.reasonCode).toBe('reasonCode' in d[0]!.finding && d[0]!.finding.reasonCode);
      expect(w[0]!.finding.kind).toBe('confirmed');
    }
  });

  it('an unsupported written number stays visible for clarification', () => {
    for (const src of ['We need thirty pages.', 'We need twenty five pages.', 'We need twenty-five pages.']) {
      const p = pages(src);
      expect(p).toHaveLength(1);
      expect(p[0]!.finding.kind).toBe('unclear');
      expect('reasonCode' in p[0]!.finding && p[0]!.finding.reasonCode).toBe('QUANTITY_UNSUPPORTED');
    }
    expect(questions(toState('Build a website. We need thirty pages.'))).toContain('"thirty pages" could not be read as a number');
  });

  it('evidence and hybrid matching use the same words and digits', () => {
    expect(parseNumberText('eleven')).toBe(11);
    expect(parseNumberText('11')).toBe(11);
    expect([...extractQuantitiesAndCurrencies('eleven pages').quantities]).toEqual(['11']);
    expect([...extractQuantitiesAndCurrencies('11 pages').quantities]).toEqual(['11']);
    const source = 'We need eleven pages.';
    const refs = [{ revision: 1, start: 8, end: source.length - 1 }];
    expect(isGroundedInRefs('11 pages', source, refs)).toBe(true);
    expect(isGroundedInRefs('12 pages', source, refs)).toBe(false);
  });

  it('relative timing recognizes "eleven days"', () => {
    const dates = find(decisionsOf('Build a website. Deliver in eleven days.'), 'date');
    expect(dates.some((d) => d.finding.kind === 'unclear' && 'reasonCode' in d.finding && d.finding.reasonCode === 'RELATIVE_TIMING_PHRASE')).toBe(true);
  });
});

describe('audit 1.4 cache: compiled profile tables follow the profile object', () => {
  it('a modified clone with the same id and version is not served stale tables', () => {
    const loaded = loadProfile('website');
    if (!loaded.ok) throw new Error('profile');
    const src = 'Build a website with a zebra widget.';
    const before = analyzeRequest({ source: src, revision: 1, profile: loaded.profile, segmenter: seg });
    expect(find(before.decisions, 'feature')).toHaveLength(0);

    const raw = JSON.parse(JSON.stringify(loaded.profile)) as typeof loaded.profile;
    raw.dictionaries.knownFeatures['zebra widget'] = 'zebra widget';
    const clone = validateProfile(raw, 'website');
    if (!clone.ok) throw new Error('clone');
    expect(clone.profile.id).toBe(loaded.profile.id);
    expect(clone.profile.version).toBe(loaded.profile.version);
    const after = analyzeRequest({ source: src, revision: 1, profile: clone.profile, segmenter: seg });
    expect(find(after.decisions, 'feature').map(valueOf)).toEqual(['zebra widget']);

    // The original, frozen profile keeps its own tables.
    const again = analyzeRequest({ source: src, revision: 1, profile: loaded.profile, segmenter: seg });
    expect(find(again.decisions, 'feature')).toHaveLength(0);
    expect(Object.isFrozen(loaded.profile)).toBe(true);
    expect(loadProfile('website')).toBe(loadProfile('website'));
  });
});
