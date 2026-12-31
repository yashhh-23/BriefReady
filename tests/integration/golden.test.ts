import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { loadProfile } from '../../src/profiles/schema';
import { selectQuestionGroups } from '../../src/review/questionGroups';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import fixtures from '../fixtures/requests.json';

/**
 * Golden snapshot of the engine output (spans, decisions, gaps, question groups) captured before the
 * Optimized-fixings refactors. Later performance work must keep this identical.
 * Regenerate deliberately with: UPDATE_GOLDEN=1 npx vitest run tests/integration/golden.test.ts
 */
const GOLDEN_PATH = new URL('../fixtures/golden-analysis.json', import.meta.url);
const GENERAL_CASES = new Set(['BR-03', 'BR-14', 'BR-15', 'BR-20', 'BR-21', 'BR-28', 'BR-29', 'BR-30']);

const EXTRA_INPUTS: Array<{ id: string; profile: 'website' | 'general'; input: string }> = [
  { id: 'X-map-edit', profile: 'website', input: 'Build a website with a map.' },
  { id: 'X-phase-map', profile: 'website', input: 'Build a website. Add a map in phase two.' },
  { id: 'X-budget-pages', profile: 'website', input: 'Build a website. Budget is ₹50,000 and 5 pages.' },
  { id: 'X-mixed-currency', profile: 'website', input: 'Build a website. Budget USD 500 to INR 600.' },
  { id: 'X-hosting', profile: 'website', input: 'Our budget is ₹50,000 and hosting costs ₹1,000 per month.' },
  { id: 'X-history', profile: 'website', input: 'Budget was ₹5,000 last year, now ₹20,000.' },
  { id: 'X-rs', profile: 'website', input: 'Build a website. Rs. 50,000 or 50000 rupees.' },
  { id: 'X-phased-budget', profile: 'website', input: 'Build a site. Budget ₹10,000 at launch. Budget ₹20,000 in phase 2.' },
  { id: 'X-photos-phase', profile: 'website', input: 'Build a website. We supply photos in phase two.' },
  { id: 'X-owned-menu', profile: 'website', input: 'Build a website. We have a logo and a menu.' },
  { id: 'X-pages', profile: 'website', input: 'We need 3 pages for a website: Home, About and Contact.' },
  { id: 'X-eleven', profile: 'website', input: 'We need eleven pages and twelve products.' },
  { id: 'X-between', profile: 'website', input: 'Build a website. Budget between ₹40,000 and ₹60,000.' },
  { id: 'X-same-phase-budget', profile: 'website', input: 'Build a site. Budget ₹10,000 at launch. Budget ₹20,000 at launch.' },
  { id: 'X-display-it', profile: 'website', input: 'Build a website. We already have the menu. Please display it.' },
  { id: 'X-store', profile: 'website', input: 'Build an online store.' },
  { id: 'X-logo', profile: 'general', input: 'Design a logo.' },
  { id: 'X-report', profile: 'general', input: 'Create an annual report. Design a business card.' },
  { id: 'X-neg-lists', profile: 'website', input: 'No blog, shop or forum, but a map and a menu. We do not need chat or search and login.' },
  { id: 'X-money-small', profile: 'website', input: '₹1 to ₹2, '.repeat(40) },
  { id: 'X-site-map-small', profile: 'website', input: 'Build a site with a map. '.repeat(30) },
  { id: 'X-map-small', profile: 'website', input: 'map '.repeat(60) },
];

function capture(id: string, profileId: 'website' | 'general', input: string) {
  const loaded = loadProfile(profileId);
  if (!loaded.ok) throw new Error(`profile ${profileId}`);
  const result = analyzeRequest({ source: input, revision: 1, profile: loaded.profile, segmenter: createIntlSegmenter() });
  const state = reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source: input,
    result,
    nextSeq: result.decisions.length,
  });
  return {
    id,
    profile: profileId,
    truncatedMatches: result.truncatedMatches,
    suggestedProfile: result.suggestedProfile,
    // spans + decisions (including missing-field gaps) exactly as emitted, minus the wall-clock timing.
    decisions: result.decisions.map((d) => ({
      ...d,
      spanQuotes:
        d.finding.kind === 'missing' ? [] : d.finding.refs.map((r) => input.slice(r.start, r.end)),
    })),
    unclassified: result.unclassified,
    diagnostics: result.diagnostics,
    questionGroups: selectQuestionGroups(state),
  };
}

function captureAll() {
  const cases = [
    ...fixtures.cases.map((c) => capture(c.id, GENERAL_CASES.has(c.id) ? 'general' : 'website', c.input)),
    ...EXTRA_INPUTS.map((e) => capture(e.id, e.profile, e.input)),
  ];
  // JSON round trip drops undefined fields so comparison matches the stored file.
  return JSON.parse(JSON.stringify(cases)) as unknown[];
}

describe('golden engine output', () => {
  it('matches the committed golden analyses', () => {
    const actual = captureAll();
    if (process.env.UPDATE_GOLDEN === '1' || !existsSync(GOLDEN_PATH)) {
      writeFileSync(GOLDEN_PATH, `${JSON.stringify(actual, null, 1)}\n`);
    }
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as unknown[];
    expect(actual).toEqual(golden);
  });

  it('covers every fixture and extra input', () => {
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Array<{ id: string }>;
    expect(golden.length).toBe(fixtures.cases.length + EXTRA_INPUTS.length);
  });
});
