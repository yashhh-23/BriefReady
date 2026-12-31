import { describe, expect, it } from 'vitest';
import type { ProviderCandidate } from '../../shared/analysis';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { anchorProviderCandidates } from '../../src/engine/hybrid/anchor';
import { reconcileHybridSuggestions } from '../../src/engine/hybrid/reconcile';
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

function rows(state: ReviewState) {
  return state.orderedIds.map((id) => state.byId[id]!);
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

function applyAi(source: string, candidates: ProviderCandidate[]) {
  const res = analyzeRequest({ source, revision: 1, profile: websiteProfile, segmenter: seg });
  let state = analyzeToState(source);
  state = reviewReducer(state, { type: 'SET_ANALYSIS_MODE', sessionId: 1, mode: 'assisted' });
  const { anchored, rejected } = anchorProviderCandidates(source, 1, candidates);
  const suggestions = reconcileHybridSuggestions({
    existingDecisions: res.decisions,
    provider: 'groq',
    anchored,
    gaps: [],
    runId: 'run_p0',
  });
  state = reviewReducer(state, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run_p0' });
  state = reviewReducer(state, {
    type: 'AI_STAGED',
    sessionId: 1,
    runId: 'run_p0',
    revision: 1,
    profileId: 'website',
    profileVersion: '1.0.0',
    banner: { status: 'ready', provider: 'groq', message: null },
    suggestions,
  });
  for (const s of suggestions) {
    state = reviewReducer(state, { type: 'APPLY_SUGGESTION', sessionId: 1, suggestionId: s.id });
  }
  state = confirmAll(state);
  return { state, suggestions, rejected, brief: formatOutput(state, 'brief').text };
}

describe('P0-1: whole monetary phrases are never reduced to an atomic number', () => {
  it('keeps "₹1.5 lakh" and the surrounding exports intact', () => {
    const r = runBrief('Build a website with a map but no login. Budget is ₹1.5 lakh. We will send the photos by 9 May 2027.');
    expect(r.sec['Confirmed details']).toContain('Budget: ₹1.5 lakh');
    expect(r.brief).not.toMatch(/Budget: ₹1\.5(?! lakh)/);
    expect(r.sec['Confirmed scope']).toContain('map');
    expect(r.sec['Out of scope']).toContain('login');
  });

  it('keeps scale words (crore, lac, k, m) and Indian grouping', () => {
    for (const [src, expected] of [
      ['Build a website. Budget is INR 2 crore.', 'INR 2 crore'],
      ['Build a website. Budget is ₹3 lac.', '₹3 lac'],
      ['Build a website. Budget is $2.5m.', '$2.5m'],
      ['Build a website. Budget is ₹ 1.5 lakh.', '₹ 1.5 lakh'],
      ['Build a website. Budget is ₹1.5\u2009lakh.', '₹1.5\u2009lakh'],
      ['Build a website. Budget is INR 1,50,000.', 'INR 1,50,000'],
    ] as const) {
      const r = runBrief(src);
      expect(r.sec['Confirmed details'], src).toContain(`Budget: ${expected}`);
    }
  });

  it('keeps both endpoints of ranges across dashes, "to", "between", and thin spaces', () => {
    for (const [src, expected] of [
      ['Build a website. Budget ₹30,000–₹50,000.', '₹30,000–₹50,000'],
      ['Build a website. Budget is ₹20k-₹30k.', '₹20k-₹30k'],
      ['Build a website. Budget is ₹50k to ₹75k.', '₹50k to ₹75k'],
      ['Build a website. Budget is INR 40,000 - 60,000.', 'INR 40,000 - 60,000'],
      ['Build a website. Budget is ₹30,000\u2009–\u2009₹50,000.', '₹30,000\u2009–\u2009₹50,000'],
    ] as const) {
      const r = runBrief(src);
      expect(r.sec['Confirmed details'], src).toContain(`Budget: ${expected}`);
      // The range is one fact, never split into per-endpoint rows.
      expect(r.brief.match(/Budget:/g)?.length, src).toBe(1);
    }
    const between = runBrief('Build a website. Between INR 40,000 and INR 60,000.');
    expect(between.sec['Confirmed details']).toContain('INR 40,000 and INR 60,000');
  });

  it('withholds unreadable amounts as one clarification question, excluded from bulk confirm', () => {
    const r = runBrief('Build a website. Budget is ₹1.5 billion.');
    expect(r.brief).not.toMatch(/Budget: ₹1\.5/);
    expect(r.sec['Confirmed details'] ?? '').not.toContain('₹1.5');
    expect(r.questions).toContain('₹1.5 billion');

    const reversed = runBrief('Build a website. Budget is ₹50k to ₹30k.');
    expect(reversed.sec['Confirmed details'] ?? '').not.toContain('₹50k');
    expect(reversed.questions).toContain('₹50k to ₹30k');
  });
});

describe('P0-2: explicit exclusions are never confirmed work', () => {
  it('confirms only the website; login and online ordering excluded; one map question', () => {
    const r = runBrief(
      'Build a website. Is a map necessary? Login is not required. Online ordering is out of scope. Budget is under ₹50,000.',
    );
    expect(r.sec['Confirmed scope']).toContain('website');
    expect(r.sec['Confirmed scope']).not.toMatch(/map|login|online ordering/i);
    expect(r.sec['Out of scope']).toMatch(/login/i);
    expect(r.sec['Out of scope']).toMatch(/online ordering/i);
    expect(r.sec['Confirmed details']).toContain('Budget: under ₹50,000');
    expect(r.checklist.split('Out of scope')[0]).not.toMatch(/map|login|online ordering/i);
    expect(r.questions.match(/map/gi)?.length).toBe(1);
  });

  it('treats "excluded" and "except" as negative predicates', () => {
    const a = runBrief('Login should be excluded.');
    expect(a.sec['Confirmed scope'] ?? '').not.toMatch(/login/i);
    expect(a.sec['Out of scope']).toMatch(/login/i);

    const b = runBrief('We need a website except login.');
    expect(b.sec['Confirmed scope']).toContain('website');
    expect(b.sec['Confirmed scope']).not.toMatch(/login/i);
    expect(b.sec['Out of scope']).toMatch(/login/i);

    const c = runBrief('Build a website and leave out the map.');
    expect(c.sec['Confirmed scope']).toContain('website');
    expect(c.sec['Confirmed scope']).not.toMatch(/map/i);
    expect(c.sec['Out of scope']).toMatch(/map/i);
  });

  it('control: "not out of scope" and "not excluded" stay included (no double-negative reversal)', () => {
    for (const src of ['Build a website. Login is not out of scope.', 'Build a website. Login is not excluded.']) {
      const r = runBrief(src);
      expect(r.sec['Confirmed scope'], src).toMatch(/login/i);
      expect(r.sec['Out of scope'] ?? '', src).not.toMatch(/login/i);
    }
  });

  it('control: plain statements and an unknown "except" still behave', () => {
    const r = runBrief('Build a website with a map and menu.');
    expect(r.sec['Confirmed scope']).toMatch(/map/);
    expect(r.sec['Confirmed scope']).toMatch(/menu/);
    expect(r.sec['Out of scope']).toBeUndefined();

    // Unknown excepted item: show the whole clause for review instead of guessing an exclusion.
    const q = runBrief('Open every day except Sunday. Build a site.');
    expect(q.questions).toContain('except Sunday');
  });

  it('applies the same classification to AI claims', () => {
    const src = 'Build a website. Login is not required. Online ordering is out of scope. Is a map necessary?';
    const { anchored, rejected } = anchorProviderCandidates(src, 1, [
      { field: 'feature', subject: 'login', phase: 'launch', polarity: 'included', value: 'login', segmentId: 0, quote: 'Login', question: '' },
      { field: 'feature', subject: 'online ordering', phase: 'launch', polarity: 'included', value: 'online ordering', segmentId: 0, quote: 'Online ordering', question: '' },
      { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 0, quote: 'map', question: '' },
    ]);
    expect(rejected.map((x) => x.reasonCode)).toEqual(['POLARITY_CONFLICT_NEGATED', 'POLARITY_CONFLICT_NEGATED']);
    expect(anchored).toHaveLength(1);
    expect(anchored[0]!.candidate.polarity).toBe('unclear');

    // Control: double negative is not rejected.
    const ok = anchorProviderCandidates('Build a website. Login is not out of scope.', 1, [
      { field: 'feature', subject: 'login', phase: 'launch', polarity: 'included', value: 'login', segmentId: 0, quote: 'Login', question: '' },
    ]);
    expect(ok.anchored).toHaveLength(1);
    expect(ok.anchored[0]!.candidate.polarity).toBe('included');
  });
});

describe('P0-3: trailing and embedded exclusions keep the positive portion', () => {
  it('"Website with menu and map, no online ordering." keeps website, menu, map', () => {
    const r = runBrief('Website with menu and map, no online ordering.');
    expect(r.sec['Confirmed scope']).toMatch(/website/i);
    expect(r.sec['Confirmed scope']).toContain('menu');
    expect(r.sec['Confirmed scope']).toContain('map');
    expect(r.sec['Out of scope']).toMatch(/online ordering/i);
    expect(r.sec['Out of scope']).not.toMatch(/menu|map|website/i);
  });

  it('"No map, just a menu." excludes map and includes menu', () => {
    const r = runBrief('We want a website. No map, just a menu.');
    expect(r.sec['Confirmed scope']).toContain('menu');
    expect(r.sec['Confirmed scope']).not.toMatch(/map/);
    expect(r.sec['Out of scope']).toMatch(/map/);
    expect(r.sec['Out of scope']).not.toMatch(/menu/);
  });

  it('"Build a site and exclude the map." keeps the site', () => {
    const r = runBrief('Build a site and exclude the map.');
    expect(r.sec['Confirmed scope']).toContain('site');
    expect(r.sec['Out of scope']).toMatch(/map/);
    expect(r.sec['Confirmed scope']).not.toMatch(/map/);
  });

  it('control: shared negatives and "with a map and menu" are unchanged', () => {
    const shared = runBrief('Build a website. No login, map or menu.');
    for (const f of ['login', 'map', 'menu']) {
      expect(shared.sec['Out of scope'], f).toContain(f);
      expect(shared.sec['Confirmed scope'], f).not.toContain(f);
    }
    const positive = runBrief('Build a website with a map and menu.');
    expect(positive.sec['Confirmed scope']).toContain('map');
    expect(positive.sec['Out of scope']).toBeUndefined();
  });

  it('AI claims on the positive part of a trailing exclusion are not rejected', () => {
    const src = 'Website with menu and map, no online ordering.';
    const { anchored, rejected } = anchorProviderCandidates(src, 1, [
      { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 0, quote: 'map', question: '' },
      { field: 'feature', subject: 'online ordering', phase: 'launch', polarity: 'included', value: 'online ordering', segmentId: 0, quote: 'online ordering', question: '' },
    ]);
    expect(anchored.map((a) => a.candidate.subject)).toEqual(['map']);
    expect(rejected.map((x) => x.reasonCode)).toEqual(['POLARITY_CONFLICT_NEGATED']);
  });
});

describe('P0-4: keeping the original words does not bypass evidence checks', () => {
  const cafe = 'Build a one-page site for our café with a menu and a map.';

  it('edit "one-page site" -> "one-page site with Stripe checkout" is withheld from bulk confirm and export', () => {
    let state = analyzeToState(cafe);
    const site = rows(state).find((d) => d.finding.topic.field === 'deliverable' && d.finding.topic.subject === 'site')!;
    state = reviewReducer(state, {
      type: 'EDIT_VALUE',
      sessionId: state.sessionId,
      decisionId: site.id,
      value: 'one-page site with Stripe checkout',
    });
    expect(state.byId[site.id]?.unsupportedEdit).toBe(true);
    state = confirmAll(state);
    expect(state.byId[site.id]?.review).not.toBe('accepted');
    for (const mode of ['brief', 'checklist'] as const) {
      expect(formatOutput(state, mode).text).not.toMatch(/stripe/i);
    }
  });

  it('control: harmless edits that stay inside the quote remain confirmable', () => {
    let state = analyzeToState(cafe);
    const site = rows(state).find((d) => d.finding.topic.field === 'deliverable' && d.finding.topic.subject === 'site')!;
    state = reviewReducer(state, { type: 'EDIT_VALUE', sessionId: state.sessionId, decisionId: site.id, value: 'one-page site' });
    expect(state.byId[site.id]?.unsupportedEdit).toBe(false);
    state = confirmAll(state);
    expect(state.byId[site.id]?.review).toBe('accepted');
  });

  it('edits with a changed quantity are unsupported', () => {
    let state = analyzeToState('Build a site with 3 pages.');
    const pages = rows(state).find((d) => d.finding.topic.field === 'page_count')!;
    state = reviewReducer(state, { type: 'EDIT_VALUE', sessionId: state.sessionId, decisionId: pages.id, value: '5 pages (launch)' });
    expect(state.byId[pages.id]?.unsupportedEdit).toBe(true);
    state = reviewReducer(state, { type: 'EDIT_VALUE', sessionId: state.sessionId, decisionId: pages.id, value: '3 pages (launch)' });
    expect(state.byId[pages.id]?.unsupportedEdit).toBe(false);
  });

  it('AI value "map and Stripe checkout" on quote "map" is rejected, never exported', () => {
    const src = 'Build a website with a map.';
    const r = applyAi(src, [
      { field: 'deliverable', subject: 'map', phase: 'launch', polarity: 'included', value: 'map and Stripe checkout', segmentId: 0, quote: 'map', question: '' },
    ]);
    expect(r.rejected.map((x) => x.reasonCode)).toEqual(['UNSUPPORTED_QUOTE_VALUE']);
    expect(r.brief).not.toMatch(/stripe/i);
    expect(r.brief).toContain('map');
  });

  it('control: AI value exactly equal to the quote is still staged', () => {
    const src = 'Build a website with a map.';
    const { anchored } = anchorProviderCandidates(src, 1, [
      { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 0, quote: 'map', question: '' },
    ]);
    expect(anchored).toHaveLength(1);
  });

  it('AI budget value "INR 500" on quote "INR 50000" is rejected and never corroborates', () => {
    const src = 'Build a website. Budget is INR 50000.';
    const res = analyzeRequest({ source: src, revision: 1, profile: websiteProfile, segmenter: seg });
    const { anchored, rejected } = anchorProviderCandidates(src, 1, [
      { field: 'budget', subject: 'project', phase: 'launch', polarity: 'included', value: 'INR 500', segmentId: 0, quote: 'INR 50000', question: '' },
    ]);
    expect(anchored).toEqual([]);
    expect(rejected[0]?.reasonCode).toBe('UNSUPPORTED_QUOTE_VALUE');

    // Even if a mismatched value reached reconcile, it must not corroborate (substring match is not agreement).
    const forced = reconcileHybridSuggestions({
      existingDecisions: res.decisions,
      provider: 'groq',
      anchored: [
        {
          candidate: { field: 'budget', subject: 'project', phase: 'launch', polarity: 'included', value: 'INR 500', segmentId: 0, quote: 'INR 50000', question: '' },
          span: { revision: 1, start: src.indexOf('INR 50000'), end: src.indexOf('INR 50000') + 9 },
          clauseSpan: { revision: 1, start: 0, end: src.length },
          enclosingText: src,
        },
      ],
      gaps: [],
      runId: 'run_forced',
    });
    expect(forced.some((s) => s.action === 'corroborate')).toBe(false);

    // Control: the exact value corroborates.
    const exact = reconcileHybridSuggestions({
      existingDecisions: res.decisions,
      provider: 'groq',
      anchored: [
        {
          candidate: { field: 'budget', subject: 'project', phase: 'launch', polarity: 'included', value: 'INR 50000', segmentId: 0, quote: 'INR 50000', question: '' },
          span: { revision: 1, start: src.indexOf('INR 50000'), end: src.indexOf('INR 50000') + 9 },
          clauseSpan: { revision: 1, start: 0, end: src.length },
          enclosingText: src,
        },
      ],
      gaps: [],
      runId: 'run_exact',
    });
    expect(exact.some((s) => s.action === 'corroborate')).toBe(true);
  });

  it('AI phase without source support is rejected; supported phase is kept', () => {
    const bad = anchorProviderCandidates('Build a website with a map.', 1, [
      { field: 'feature', subject: 'map', phase: 'phase_two', polarity: 'included', value: 'map', segmentId: 0, quote: 'map', question: '' },
    ]);
    expect(bad.anchored).toEqual([]);
    expect(bad.rejected[0]?.reasonCode).toBe('UNSUPPORTED_QUOTE_VALUE');

    const good = anchorProviderCandidates('Build a website. Add a map in phase two.', 1, [
      { field: 'feature', subject: 'map', phase: 'phase_two', polarity: 'included', value: 'map', segmentId: 0, quote: 'map', question: '' },
    ]);
    expect(good.anchored).toHaveLength(1);
  });

  it('merge of items with different quantities is blocked', () => {
    let state = analyzeToState('Build a site with 3 pages. Build a site with 5 pages.');
    const counts = rows(state).filter((d) => d.finding.topic.field === 'page_count');
    expect(counts.length).toBeGreaterThanOrEqual(2);
    {
      const before = state.orderedIds.length;
      state = reviewReducer(state, { type: 'MERGE_DECISIONS', sessionId: state.sessionId, primaryId: counts[0]!.id, secondaryId: counts[1]!.id });
      expect(state.orderedIds.length).toBe(before);
    }
  });
});

describe('Review follow-ups: amount net, local budget context, short plurals', () => {
  it('asks about number-first amounts with unsupported scale words instead of dropping them', () => {
    const r = runBrief('Build a website. Budget is 1.5 billion INR.');
    expect(r.sec['Confirmed details'] ?? '').not.toContain('1.5');
    expect(r.questions).toContain('1.5 billion INR');
  });

  it('keeps a past price from competing with the budget in one clause', () => {
    const r = runBrief('Build a website. Budget is ₹30,000 for the website, previous site cost ₹10,000.');
    expect(r.brief.match(/Budget:/g)?.length ?? 0).toBe(1);
    expect(r.brief).toContain('₹30,000');
    expect(r.questions).not.toContain('₹10,000');
  });

  it('control: a plain budget clause is unchanged', () => {
    const r = runBrief('Build a website. Budget is ₹30,000.');
    expect(r.brief).toContain('₹30,000');
  });

  it('accepts short-word plural edits as grounded', () => {
    let state = analyzeToState('We need a map and a site. Launch by 1 March 2099.');
    const map = rows(state).find((d) => /map/i.test(d.finding.topic.subject));
    if (!map) throw new Error('no map row');
    state = reviewReducer(state, { type: 'EDIT_VALUE', sessionId: state.sessionId, decisionId: map.id, value: 'maps' });
    expect(state.byId[map.id]?.unsupportedEdit).toBe(false);
    state = reviewReducer(state, { type: 'EDIT_VALUE', sessionId: state.sessionId, decisionId: map.id, value: 'maps with live traffic' });
    expect(state.byId[map.id]?.unsupportedEdit).toBe(true);
  });
});
