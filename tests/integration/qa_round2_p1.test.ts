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
import type { Span } from '../../src/domain/types';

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
    runId: 'run_p1',
  });
  state = reviewReducer(state, { type: 'AI_REQUESTED', sessionId: 1, runId: 'run_p1' });
  state = reviewReducer(state, {
    type: 'AI_STAGED',
    sessionId: 1,
    runId: 'run_p1',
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


const CAFE =
  'Build a one-page site for our café with a menu and a map. We’ll send the photos. Make it modern and launch ASAP. No online ordering at launch.';

function cand(partial: Partial<ProviderCandidate> & Pick<ProviderCandidate, 'field' | 'subject' | 'value' | 'quote'>): ProviderCandidate {
  return { phase: 'launch', polarity: 'included', segmentId: 0, question: '', ...partial };
}

describe('P1-1: inquiries, estimates and optional wording are not commitments', () => {
  const SRC = 'Build a website. Is a map necessary? Login is optional. How much would a website cost?';

  it('keeps map, login and the cost question out of confirmed scope and asks about each', () => {
    const r = runBrief(SRC);
    expect(r.sec['Confirmed scope']).toBe('- website\n');
    expect(r.sec['Confirmed details'] ?? '').not.toMatch(/budget/i);
    expect(r.questions).toMatch(/"map"/);
    expect(r.questions).toMatch(/"login"/);
    expect(r.questions).toMatch(/How much would a website cost/);
    expect(r.checklist).not.toMatch(/map|login/i);
    // A cost question never becomes a deliverable or a budget.
    const rows = rows_(r.state);
    expect(rows.some((d) => d.finding.topic.field === 'budget')).toBe(false);
  });

  it('control: "not optional", "with a map" and a real cost statement are still confirmed', () => {
    const a = runBrief('Build a website. Login is not optional.');
    expect(a.sec['Confirmed scope']).toMatch(/login/);
    const b = runBrief('Build a website with a map and login.');
    expect(b.sec['Confirmed scope']).toMatch(/map/);
    expect(b.sec['Confirmed scope']).toMatch(/login/);
    const c = runBrief('Build a website. The website costs INR 50000.');
    expect(c.sec['Confirmed details']).toContain('Budget: INR 50000');
  });

  it('treats "not mandatory" and "nice to have" as optional, not as exclusions', () => {
    for (const src of ['Build a website. Login is not mandatory.', 'Build a website. A map is nice to have.']) {
      const r = runBrief(src);
      expect(r.sec['Confirmed scope'], src).toBe('- website\n');
      expect(r.sec['Out of scope'], src).toBeUndefined();
      expect(r.questions, src).toMatch(/wanted|left out/);
    }
  });

  it('downgrades an AI "included" claim on optional wording to unclear', () => {
    const { anchored } = anchorProviderCandidates('Build a website. Login is optional.', 1, [
      cand({ field: 'feature', subject: 'login', value: 'login', quote: 'Login' }),
    ]);
    expect(anchored[0]!.candidate.polarity).toBe('unclear');
  });
});

function rows_(state: ReviewState) {
  return rows(state);
}

describe('P1-2: existing and client-supplied assets are dependencies, not deliverables', () => {
  it('"We already have a logo." is not a logo deliverable', () => {
    const r = runBrief('Build a website. We already have a logo.');
    expect(r.sec['Confirmed scope']).toBe('- website\n');
    expect(r.sec['Confirmed details']).toContain('Client already has logo');
    expect(r.checklist).not.toMatch(/logo/i);
  });

  it('expands coordinated objects under one ownership verb and drops the overlapping logo deliverable', () => {
    const r = runBrief('We will provide the logo and photos. Build a website.');
    expect(r.sec['Confirmed scope']).toBe('- website\n');
    expect(r.sec['Confirmed details']).toContain('Client supplies logo');
    expect(r.sec['Confirmed details']).toContain('Client supplies photos');
    expect(r.brief.match(/logo/g)?.length).toBe(1);
    expect(r.checklist).not.toMatch(/logo/i);
    expect(r.questions).not.toMatch(/photos provider|Who will supply the photos/);

    const three = runBrief('We will send the logo, photos and copy. Build a website.');
    for (const a of ['logo', 'photos', 'copy']) expect(three.sec['Confirmed details']).toContain(`Client supplies ${a}`);
  });

  it('control: a logo the agency must create is still a deliverable', () => {
    const r = runBrief('Create a logo for us. We will send photos.');
    expect(r.sec['Confirmed scope']).toContain('logo');
    expect(r.sec['Confirmed details']).toContain('Client supplies photos');
    const c = runBrief('Build a website. Design the logo.');
    expect(c.sec['Confirmed scope']).toContain('logo');
  });
});

describe('P1-3: money becomes the project budget only with project-spend evidence', () => {
  it('"We sold 50 tickets at $15 last year." is not the budget', () => {
    const r = runBrief('Build a website. We sold 50 tickets at $15 last year.');
    expect(r.brief).not.toMatch(/Budget: \$15/);
    expect(r.sec['Confirmed details']).toContain('Other amount (not the project budget): $15');
    expect(r.state.orderedIds.some((id) => r.state.byId[id]!.finding.topic.field === 'budget')).toBe(false);
  });

  it('"Our logo costs $30. Create a website." has no project budget', () => {
    const r = runBrief('Our logo costs $30. Create a website.');
    expect(r.brief).not.toMatch(/Budget:/);
    expect(r.sec['Confirmed details']).toContain('Item price: $30');
  });

  it('a bare amount with no spend evidence is asked about, not confirmed', () => {
    const r = runBrief('Build a website. ₹5000.');
    expect(r.brief).not.toMatch(/Budget:/);
    expect(r.questions).toContain('₹5000');
  });

  it('control: budget wording, "for the website", "can pay" and "under" still produce the budget', () => {
    for (const [src, expected] of [
      ['Build a website. Budget is $15.', 'Budget: $15'],
      ['Build a website for ₹50,000.', 'Budget: ₹50,000'],
      ['Build a website. I can pay INR 2 crore.', 'Budget: INR 2 crore'],
      ['Build a website. Budget is under ₹50,000.', 'Budget: under ₹50,000'],
    ] as const) {
      expect(runBrief(src).sec['Confirmed details'], src).toContain(expected);
    }
  });
});

describe('P1-4: a range is one fact with bounds', () => {
  it('"Our budget is ₹50k to ₹75k." and "Between INR 40,000 and INR 60,000" produce one fact and no endpoint questions', () => {
    const a = runBrief('Our budget is ₹50k to ₹75k.');
    expect(a.sec['Confirmed details']).toContain('Budget: ₹50k to ₹75k');
    expect(a.questions).not.toMatch(/₹50k|₹75k/);
    expect(a.brief.match(/Budget:/g)?.length).toBe(1);

    const b = runBrief('Between INR 40,000 and INR 60,000.');
    expect(b.sec['Confirmed details']).toContain('INR 40,000 and INR 60,000');
    expect(b.questions).not.toMatch(/INR 40,000|INR 60,000/);
    expect(b.brief.match(/Budget:/g)?.length).toBe(1);
  });

  it('an accepted AI range corroborates the existing row and leaves no extra or endpoint rows', () => {
    const src = 'Our budget is ₹50k to ₹75k.';
    const r = applyAi(src, [cand({ field: 'budget', subject: 'project', value: '₹50k to ₹75k', quote: '₹50k to ₹75k' })]);
    expect(r.suggestions.map((s) => s.action)).toEqual(['corroborate']);
    expect(r.brief.match(/Budget:/g)?.length).toBe(1);
    expect(formatOutput(r.state, 'questions').text).not.toMatch(/₹50k|₹75k/);
  });

  it('control: genuinely competing budgets are still held back', () => {
    const r = runBrief('Build a website. Budget is ₹50k. Budget is ₹80k.');
    expect(r.sec['Confirmed details'] ?? '').not.toMatch(/Budget:/);
    expect(r.questions).toMatch(/₹50k/);
    expect(r.questions).toMatch(/₹80k/);
  });
});

describe('P1-5: AI suggestions that restate an existing row update it instead of duplicating', () => {
  it('"one-page" on the cafe sample adds provenance to "one-page site"', () => {
    const r = applyAi(CAFE, [cand({ field: 'deliverable', subject: 'one-page', value: 'one-page', quote: 'one-page' })]);
    expect(r.suggestions.map((s) => s.action)).toEqual(['corroborate']);
    expect(r.brief).toContain('- one-page site');
    expect(r.brief).not.toMatch(/^- one-page$/m);
    const site = r.state.orderedIds.map((id) => r.state.byId[id]!).find((d) => d.finding.topic.subject === 'site');
    expect(site?.provenance).toContain('groq');
  });

  it('"No online ordering at launch" as a feature-field exclusion corroborates the local exclusion', () => {
    for (const subject of ['online ordering', 'online_ordering']) {
      const r = applyAi(CAFE, [
        cand({ field: 'feature', subject, polarity: 'excluded', value: 'online ordering at launch', quote: 'No online ordering at launch' }),
      ]);
      expect(r.suggestions.map((s) => s.action), subject).toEqual(['corroborate']);
      expect(r.brief.match(/online ordering/gi)?.length, subject).toBe(1);
      expect(sections(r.brief)['Confirmed scope'], subject).not.toMatch(/online ordering/i);
    }
  });

  it('control: a different claim at the same place is still added or flagged, not swallowed', () => {
    const r = applyAi('Build a website. Customers can book tables.', [
      cand({ field: 'feature', subject: 'booking', value: 'book tables', quote: 'book tables' }),
    ]);
    expect(r.suggestions.map((s) => s.action)).toEqual(['add']);
  });
});

describe('P1-6: exclusion claims need negative evidence and scope cannot hold both', () => {
  it('rejects an AI exclusion of "map" when the source only asks for a map', () => {
    const r = applyAi('Build a website with a map.', [
      cand({ field: 'exclusion', subject: 'map', polarity: 'excluded', value: 'map', quote: 'map' }),
    ]);
    expect(r.rejected.map((x) => x.reasonCode)).toEqual(['NO_NEGATIVE_EVIDENCE']);
    expect(sections(r.brief)['Confirmed scope']).toContain('map');
    expect(r.brief).not.toMatch(/Out of scope/);
  });

  it('control: a real exclusion with negative wording is accepted', () => {
    const r = applyAi('Build a website with a menu, no map.', [
      cand({ field: 'exclusion', subject: 'map', polarity: 'excluded', value: 'map', quote: 'no map' }),
    ]);
    expect(r.rejected).toHaveLength(0);
    expect(sections(r.brief)['Out of scope']).toMatch(/map/);
  });

  it('applying a contradicting confirmed row creates an open conflict, never a second confirmed row', () => {
    const src = 'Build a website with a map.';
    let state = analyzeToState(src);
    const mapDecision = rows(state).find((d) => d.finding.topic.subject === 'map')!;
    const span = (mapDecision.finding as { refs: Span[] }).refs[0]!;
    state = reviewReducer(state, { type: 'SET_ANALYSIS_MODE', sessionId: 1, mode: 'assisted' });
    state = reviewReducer(state, { type: 'AI_REQUESTED', sessionId: 1, runId: 'r' });
    state = reviewReducer(state, {
      type: 'AI_STAGED', sessionId: 1, runId: 'r', revision: 1, profileId: 'website', profileVersion: '1.0.0',
      banner: { status: 'ready', provider: 'groq', message: null },
      suggestions: [{
        id: 'sug-x', provider: 'groq', action: 'add',
        finding: { kind: 'confirmed', topic: { field: 'exclusion', subject: 'map', phase: 'launch' }, refs: [span], scope: 'excluded', value: 'map', reasonCode: 'HYBRID_EXCLUSION' },
        category: 'scope', quote: 'map', reason: 'x', selected: false,
      }],
    });
    state = reviewReducer(state, { type: 'APPLY_SUGGESTION', sessionId: 1, suggestionId: 'sug-x' });
    state = confirmAll(state);
    const out = formatOutput(state, 'brief').text;
    expect(sections(out)['Out of scope']).toBeUndefined();
    expect(sections(out)['Confirmed scope']).toContain('map');
    expect(formatOutput(state, 'questions').text).toMatch(/map/);
  });

  it('export-time check: a reviewer exclusion of an included subject blocks both rows and raises a question', () => {
    const src = 'Build a website with a map.';
    let state = analyzeToState(src);
    const mapDecision = rows(state).find((d) => d.finding.topic.subject === 'map')!;
    const span = (mapDecision.finding as { refs: Span[] }).refs[0]!;
    state = reviewReducer(state, {
      type: 'ADD_MANUAL_DECISION', sessionId: 1, span, field: 'exclusion', subject: 'map', phase: 'launch',
      status: 'excluded', category: 'scope', value: 'map',
    } as never);
    state = confirmAll(state);
    for (const mode of ['brief', 'checklist'] as const) {
      const t = formatOutput(state, mode).text;
      expect(t, mode).not.toMatch(/^- map$/m);
    }
    expect(formatOutput(state, 'brief').text).toMatch(/map \(included and out of scope\)/);
    expect(formatOutput(state, 'questions').text).toMatch(/both included and out of scope/);
  });
});

describe('P1-7: phase is kept in every output format', () => {
  it('"Please add login in phase 2." shows the phase in brief, checklist and combined output', () => {
    const state = confirmAll(analyzeToState('Build a website. Please add login in phase 2.'));
    for (const mode of ['brief', 'checklist', 'combined'] as const) {
      const t = formatOutput(state, mode).text;
      expect(t, mode).toMatch(/login \(phase two\)/);
      expect(t, mode).toMatch(/^- (\[ \] )?website$/m);
    }
  });

  it('control: launch items carry no phase label', () => {
    const t = formatOutput(confirmAll(analyzeToState('Build a website with login.')), 'brief').text;
    expect(t).not.toMatch(/phase/i);
  });

  it('an AI phase-two claim on a launch-only request is rejected, so no duplicate map row appears', () => {
    const r = applyAi('Build a website with a map.', [cand({ field: 'feature', subject: 'map', phase: 'phase_two', value: 'map', quote: 'map' })]);
    expect(r.rejected.map((x) => x.reasonCode)).toEqual(['UNSUPPORTED_QUOTE_VALUE']);
    expect(r.brief.match(/map/g)?.length).toBe(1);
  });

  it('control: a source-supported phase-two claim corroborates the existing row once', () => {
    const r = applyAi('Build a website. Add a map in phase 2.', [cand({ field: 'feature', subject: 'map', phase: 'phase_two', value: 'map', quote: 'map' })]);
    expect(r.suggestions.map((s) => s.action)).toEqual(['corroborate']);
    expect(r.brief.match(/map \(phase two\)/g)?.length).toBe(1);
  });
});

describe('P1-8: dash page ranges equal "to" ranges', () => {
  it('"3-5 pages", "3–5 pages" and "3 to 5 pages" all keep both bounds', () => {
    for (const [src, expected] of [
      ['We need a website with 3-5 pages.', '3-5 pages'],
      ['We need a website with 3–5 pages.', '3–5 pages'],
      ['We need a website with 3 to 5 pages.', '3 to 5 pages'],
    ] as const) {
      const r = runBrief(src);
      expect(r.sec['Confirmed scope'], src).toContain(expected);
      expect(r.questions, src).toMatch(/pages/i);
    }
  });

  it('control: a reversed range is asked about and a date range is not a page range', () => {
    const rev = runBrief('We need a website with 5-3 pages.');
    expect(rev.sec['Confirmed scope']).not.toMatch(/pages/);
    expect(rev.questions).toContain('5-3 pages');
    const date = runBrief('We need a website. Date 3-5 May.');
    expect(date.sec['Confirmed scope'] ?? '').not.toMatch(/pages/);
  });
});

describe('P1-9: relative timing is preserved as evidence in a question', () => {
  it('"Launch by Friday." asks which Friday and does not invent a date', () => {
    const r = runBrief('Build a website. Launch by Friday.');
    expect(r.questions).toMatch(/which exact date do you mean by "by Friday"/i);
    expect(r.questions).not.toMatch(/Which date should the site go live/);
    expect(r.brief).not.toMatch(/20\d\d/);
    expect(r.brief).toContain('launch date (stated: "by Friday"): To be confirmed');
  });

  it('"Website due in two weeks." and "Delivery in 2 weeks" keep the interval and ask for a start point', () => {
    for (const [src, phrase] of [
      ['Website due in two weeks.', 'in two weeks'],
      ['Delivery in 2 weeks', 'in 2 weeks'],
    ] as const) {
      const r = runBrief(src);
      expect(r.questions, src).toContain(`"${phrase}" needs a starting point`);
      expect(r.brief, src).toContain(phrase);
      expect(r.brief, src).not.toMatch(/20\d\d/);
    }
  });

  it('control: absolute dates and "next Friday" keep their existing behaviour', () => {
    const abs = runBrief('Build a website. Launch by 9 May 2027.');
    expect(abs.sec['Confirmed details']).toContain('9 May 2027');
    const none = runBrief('Build a website.');
    expect(none.questions).toContain('Which date should the site go live?');
  });
});
