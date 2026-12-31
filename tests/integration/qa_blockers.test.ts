import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { anchorProviderCandidates } from '../../src/engine/hybrid/anchor';
import { reconcileHybridSuggestions } from '../../src/engine/hybrid/reconcile';
import { formatOutput } from '../../src/outputs/format';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';

const webLoaded = loadProfile('website');
if (!webLoaded.ok) throw new Error('website profile failed');
const websiteProfile = webLoaded.profile;
const seg = createIntlSegmenter();

function analyzeToState(source: string) {
  const res = analyzeRequest({ source, revision: 1, profile: websiteProfile, segmenter: seg });
  return reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
}

describe('Round 2 QA blockers & P1 regressions (B01-B06, H01-H14)', () => {
  it('B01 & H11: preserves full ungrouped, Western, Indian, prefix, and suffix budget amounts', () => {
    for (const [src, expected] of [
      ['Website costs INR 50000.', 'INR 50000'],
      ['Budget is INR 1250.', 'INR 1250'],
      ['Budget INR 12345.', 'INR 12345'],
      ['Build a site. Budget 1,50,000 INR.', '1,50,000 INR'],
      ['Build a site. Budget is $5000.', '$5000'],
      ['Build a site. Budget is ₹50000.', '₹50000'],
    ] as const) {
      let state = analyzeToState(src);
      state = reviewReducer(state, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: state.sessionId });
      const out = formatOutput(state, 'brief').text;
      expect(out, `Source: "${src}"`).toContain(expected);
    }

    // Unspecified currency must quote the FULL amount (never "50" or "1")
    const noCurr = analyzeToState('Build a site. Budget is 50,000.');
    const budgetItem = noCurr.orderedIds
      .map((id) => noCurr.byId[id]!)
      .find((d) => d.finding.topic.field === 'budget');
    expect(budgetItem?.finding.kind).toBe('unclear');
    if (budgetItem?.finding.kind === 'unclear') {
      expect(budgetItem.finding.value).toBe('50,000');
    }
  });

  it('B02: opposite commitments ("No map. Include a map.") stay unclear and never export both', () => {
    let state = analyzeToState('No map. Include a map.');
    const mapItems = state.orderedIds
      .map((id) => state.byId[id]!)
      .filter((d) => d.finding.topic.subject === 'map');
    expect(mapItems.length).toBeGreaterThanOrEqual(2);
    expect(mapItems.every((d) => d.finding.kind === 'unclear' && d.polarityConflict)).toBe(true);

    // Neither bulk confirm nor individual confirm may promote them!
    state = reviewReducer(state, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: state.sessionId });
    for (const d of mapItems) {
      state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: d.id });
    }
    const brief = formatOutput(state, 'brief').text;
    const checklist = formatOutput(state, 'checklist').text;
    expect(brief).not.toMatch(/Confirmed scope[\s\S]*- map/i);
    expect(brief).not.toMatch(/Out of scope[\s\S]*map/i);
    expect(checklist).not.toMatch(/- \[ \] map/i);
  });

  it('B03: rejects invented AI feature ("Stripe checkout") anchored to unrelated quote ("map")', () => {
    const source = 'Build a one-page site for our café with a menu and a map.';
    const { anchored, rejected } = anchorProviderCandidates(source, 1, [
      {
        field: 'feature',
        subject: 'checkout',
        phase: 'launch',
        polarity: 'included',
        value: 'Stripe checkout',
        segmentId: 0,
        quote: 'map',
        question: '',
      },
    ]);
    expect(anchored).toEqual([]);
    expect(rejected[0]?.reasonCode).toBe('UNSUPPORTED_QUOTE_VALUE');
  });

  it('B04: atomically blocks merging Menu with No online ordering at launch', () => {
    let state = analyzeToState('Build a one-page site with a menu. No online ordering at launch.');
    const menu = state.orderedIds
      .map((id) => state.byId[id]!)
      .find((d) => d.finding.topic.field === 'feature' && d.finding.topic.subject === 'menu')!;
    const excl = state.orderedIds
      .map((id) => state.byId[id]!)
      .find((d) => d.finding.topic.field === 'exclusion')!;

    const countBefore = state.orderedIds.length;
    state = reviewReducer(state, {
      type: 'MERGE_DECISIONS',
      sessionId: state.sessionId,
      primaryId: menu.id,
      secondaryId: excl.id,
    });
    expect(state.orderedIds.length).toBe(countBefore);
    expect(state.byId[excl.id]).toBeDefined();
    expect(state.byId[menu.id]).toBeDefined();
  });

  it('B05: flags ungrounded edit ("Payment gateway") and ungrounded split child ("Online payments") as unsupportedEdit', () => {
    let state = analyzeToState('Build a one-page site with a menu.');
    const siteItem = state.orderedIds
      .map((id) => state.byId[id]!)
      .find((d) => d.finding.topic.field === 'deliverable' && d.finding.topic.subject === 'site')!;

    state = reviewReducer(state, {
      type: 'EDIT_VALUE',
      sessionId: state.sessionId,
      decisionId: siteItem.id,
      value: 'Payment gateway',
    });
    expect(state.byId[siteItem.id]?.unsupportedEdit).toBe(true);

    state = reviewReducer(state, { type: 'ACCEPT_ALL_CONFIRMED', sessionId: state.sessionId });
    state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: siteItem.id });
    expect(formatOutput(state, 'checklist').text.toLowerCase()).not.toContain('payment gateway');

    // Split "menu" into "menu" (grounded) and "Online payments" (ungrounded!)
    const menuItem = state.orderedIds
      .map((id) => state.byId[id]!)
      .find((d) => d.finding.topic.subject === 'menu' && d.finding.kind === 'confirmed')!;
    state = reviewReducer(state, {
      type: 'SPLIT_DECISION',
      sessionId: state.sessionId,
      decisionId: menuItem.id,
      parts: ['menu', 'Online payments'],
    });
    const splitChildren = state.orderedIds
      .map((id) => state.byId[id]!)
      .filter((d) => d.origin === 'split');
    const grounded = splitChildren.find((d) => d.finding.kind === 'confirmed' && d.finding.value === 'menu');
    const ungrounded = splitChildren.find((d) => d.finding.kind === 'confirmed' && d.finding.value === 'Online payments');
    expect(grounded?.unsupportedEdit).toBeFalsy();
    expect(ungrounded?.unsupportedEdit).toBe(true);
  });

  it('B06: retains positive deliverable on embedded negations ("with no map or login", "without login")', () => {
    const s1 = analyzeToState('Build a website with no map or login.');
    const site1 = s1.orderedIds.map((id) => s1.byId[id]!).find((d) => d.finding.kind === 'confirmed' && d.finding.scope === 'included' && d.finding.topic.subject === 'site');
    const mapEx1 = s1.orderedIds.map((id) => s1.byId[id]!).find((d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded' && d.finding.topic.subject === 'map');
    const loginEx1 = s1.orderedIds.map((id) => s1.byId[id]!).find((d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded' && d.finding.topic.subject === 'login');
    expect(site1).toBeDefined();
    expect(mapEx1).toBeDefined();
    expect(loginEx1).toBeDefined();

    const s2 = analyzeToState('Make a site without login.');
    const site2 = s2.orderedIds.map((id) => s2.byId[id]!).find((d) => d.finding.kind === 'confirmed' && d.finding.scope === 'included' && d.finding.topic.subject === 'site');
    const loginEx2 = s2.orderedIds.map((id) => s2.byId[id]!).find((d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded' && d.finding.topic.subject === 'login');
    expect(site2).toBeDefined();
    expect(loginEx2).toBeDefined();
  });

  it('H03 & H04: deduplicates identical incoming AI rows and preserves validated gap question templates', () => {
    const source = 'Build a one-page site.';
    const res = analyzeRequest({ source, revision: 1, profile: websiteProfile, segmenter: seg });
    const dup = { field: 'feature' as const, subject: 'site', phase: 'launch' as const, polarity: 'included' as const, value: 'one-page site', segmentId: 0, quote: 'one-page site', question: '' };
    const { anchored } = anchorProviderCandidates(source, 1, [dup, dup]);
    const suggestions = reconcileHybridSuggestions({
      existingDecisions: res.decisions,
      provider: 'groq',
      anchored,
      gaps: [
        {
          field: 'budget',
          subject: 'development',
          phase: 'launch',
          reason: 'No development budget was stated.',
          question: 'What is your budget for development?',
        },
      ],
      runId: 'run_dedup',
    });

    const gapSug = suggestions.find((s) => s.action === 'add_gap')!;
    expect(gapSug).toBeDefined();
    expect(gapSug.finding.kind).toBe('missing');
    if (gapSug.finding.kind === 'missing') {
      expect(gapSug.finding.questionTemplate).toBe('What is your budget for development?');
    }
    // Identical incoming feature rows collapsed to at most 1
    expect(suggestions.filter((s) => s.action !== 'add_gap').length).toBeLessThanOrEqual(1);
  });

  it('H07: accepted manual design_direction item appears in brief output', () => {
    let state = analyzeToState('Build a one-page site.');
    state = reviewReducer(state, {
      type: 'ADD_MANUAL_DECISION',
      sessionId: state.sessionId,
      span: { revision: 1, start: 8, end: 21 },
      field: 'design_direction',
      subject: 'design_test',
      phase: 'launch',
      status: 'included',
      value: 'Design test',
      category: 'preferences',
    });
    const addedId = state.selectedDecisionId!;
    state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: addedId });
    expect(formatOutput(state, 'brief').text).toContain('Design test');
  });

  it('H09: blocks marking unrelated items (menu + online ordering exclusion) as disputed', () => {
    let state = analyzeToState('Build a site with a menu. No online ordering at launch.');
    const menu = state.orderedIds.map((id) => state.byId[id]!).find((d) => d.finding.topic.subject === 'menu')!;
    const excl = state.orderedIds.map((id) => state.byId[id]!).find((d) => d.finding.topic.field === 'exclusion')!;
    state = reviewReducer(state, {
      type: 'MARK_DISPUTED',
      sessionId: state.sessionId,
      firstId: menu.id,
      secondId: excl.id,
    });
    expect(state.byId[menu.id]).toBeDefined();
    expect(state.byId[excl.id]).toBeDefined();
  });

  it('H12: competing date questions never leak internal "pair to dispute" instructions', () => {
    const state = analyzeToState('Launch on 3 May 2027. Launch on 7 May 2027.');
    const out = formatOutput(state, 'questions').text;
    expect(out.toLowerCase()).not.toContain('pair to dispute');
  });
});
