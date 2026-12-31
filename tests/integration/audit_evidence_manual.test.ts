import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { isGroundedInRefs } from '../../src/domain/invariants';
import { formatOutput } from '../../src/outputs/format';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import type { ReviewAction, ReviewState } from '../../src/review/actions';
import type { Span } from '../../src/domain/types';

const loaded = loadProfile('website');
if (!loaded.ok) throw new Error('website profile failed');
const profile = loaded.profile;
const seg = createIntlSegmenter();

function analyzeToState(source: string): ReviewState {
  const res = analyzeRequest({ source, revision: 1, profile, segmenter: seg });
  return reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
}
const run = (s: ReviewState, a: Omit<ReviewAction, 'sessionId'> & Record<string, unknown>) =>
  reviewReducer(s, { ...a, sessionId: 1 } as ReviewAction);
const spanOf = (source: string, needle: string): Span => {
  const start = source.indexOf(needle);
  if (start < 0) throw new Error(`missing ${needle}`);
  return { revision: 1, start, end: start + needle.length };
};
const out = (s: ReviewState) => formatOutput(s, 'brief').text;
const findByValue = (s: ReviewState, v: string) =>
  s.orderedIds.map((i) => s.byId[i]!).find((d) => d.finding.kind !== 'missing' && (d.editedValue ?? ('value' in d.finding ? d.finding.value : '')) === v)!;

describe('audit 1.1: single evidence validator', () => {
  const SRC = 'Build a website with a map.';

  it('weak-token-only edit is flagged unsupported, skipped by bulk confirm, absent from output', () => {
    let s = analyzeToState(SRC);
    const map = s.orderedIds.map((i) => s.byId[i]!).find((d) => d.finding.kind === 'confirmed' && d.finding.topic.subject.includes('map'))!;
    s = run(s, { type: 'EDIT_VALUE', decisionId: map.id, value: 'custom interactive site' });
    expect(s.byId[map.id]!.unsupportedEdit).toBe(true);
    s = run(s, { type: 'ACCEPT_ALL_CONFIRMED' });
    expect(s.byId[map.id]!.review).toBe('pending');
    expect(out(s)).not.toContain('custom interactive site');
    expect(out(s)).toContain('website');
  });

  it('harmless capitalization edit stays supported and is output', () => {
    let s = analyzeToState(SRC);
    const map = s.orderedIds.map((i) => s.byId[i]!).find((d) => d.finding.kind === 'confirmed' && d.finding.topic.subject.includes('map'))!;
    s = run(s, { type: 'EDIT_VALUE', decisionId: map.id, value: 'Map' });
    expect(s.byId[map.id]!.unsupportedEdit).toBe(false);
    s = run(s, { type: 'ACCEPT_ALL_CONFIRMED' });
    expect(out(s)).toContain('Map');
  });

  it('weak tokens that literally appear in the quote are still accepted', () => {
    const src = 'Build a website with a custom interactive map.';
    const span = spanOf(src, 'custom interactive map');
    expect(isGroundedInRefs('Custom interactive', src, [span])).toBe(true);
    expect(isGroundedInRefs('custom interactive site', 'Build a website with a map.', [spanOf('Build a website with a map.', 'a map')])).toBe(false);
  });

  it('manual "Stripe checkout" is reviewer-added, not bulk-approved, needs separate confirmation', () => {
    let s = analyzeToState(SRC);
    s = run(s, {
      type: 'ADD_MANUAL_DECISION', span: spanOf(SRC, 'map'), field: 'feature', subject: 'stripe_checkout',
      phase: 'launch', status: 'included', value: 'Stripe checkout', category: 'scope',
    });
    const added = s.byId[s.selectedDecisionId!]!;
    expect(added.reviewerAdded).toBe(true);
    expect(added.finding.kind === 'confirmed' && added.finding.refs[0]).toEqual(spanOf(SRC, 'map'));
    expect(added.finding.kind === 'confirmed' && added.finding.explanation).toContain('"map"');
    s = run(s, { type: 'ACCEPT_ALL_CONFIRMED' });
    expect(s.byId[added.id]!.review).toBe('pending');
    expect(out(s)).not.toContain('Stripe checkout');
    s = run(s, { type: 'ACCEPT', decisionId: added.id });
    expect(s.byId[added.id]!.review).toBe('accepted');
    expect(out(s)).toContain('Stripe checkout');
  });

});

describe('audit 1.2: manual tags inherit phase', () => {
  const SRC = 'Build a website. Add a map in phase two.';

  it('manual map in a phase-two clause outputs only "map (phase two)"', () => {
    let s = analyzeToState(SRC);
    s = run(s, {
      type: 'ADD_MANUAL_DECISION', span: spanOf(SRC, 'map'), field: 'feature', subject: 'map',
      status: 'included', value: 'map', category: 'scope',
    });
    s = run(s, { type: 'ACCEPT_ALL_CONFIRMED' });
    for (const d of s.orderedIds.map((i) => s.byId[i]!)) {
      if (d.review !== 'dismissed' && d.finding.kind !== 'missing' && d.finding.topic.subject.includes('map')) {
        expect(d.finding.topic.phase).toBe('phase_two');
      }
    }
    const lines = out(s).split('\n').filter((l) => /map/i.test(l) && !/^Questions|\?/.test(l));
    expect(lines.some((l) => /map \(phase two\)/.test(l))).toBe(true);
    expect(lines.some((l) => /(^|[-\s])map\s*$/.test(l))).toBe(false);
  });

  it('manual item with a different label inherits phase_two from the clause and stays reviewer-added', () => {
    let s = analyzeToState(SRC);
    s = run(s, {
      type: 'ADD_MANUAL_DECISION', span: spanOf(SRC, 'a map'), field: 'feature', subject: 'store locator',
      status: 'included', value: 'store locator', category: 'scope',
    });
    const d = s.byId[s.selectedDecisionId!]!;
    expect(d.finding.topic.phase).toBe('phase_two');
    expect(d.id).toMatch(/-m\d+$/);
    s = run(s, { type: 'ACCEPT', decisionId: d.id });
    expect(out(s)).toContain('store locator (phase two)');
  });

  it('explicit reviewer phase override wins', () => {
    let s = analyzeToState(SRC);
    s = run(s, {
      type: 'ADD_MANUAL_DECISION', span: spanOf(SRC, 'a map'), field: 'feature', subject: 'store locator',
      phase: 'launch', phaseOverride: true, status: 'included', value: 'store locator', category: 'scope',
    });
    expect(s.byId[s.selectedDecisionId!]!.finding.topic.phase).toBe('launch');
  });

  it('manual tag in a clause with no phase cue is a launch item', () => {
    const src = 'Build a website with a map.';
    let s = analyzeToState(src);
    s = run(s, {
      type: 'ADD_MANUAL_DECISION', span: spanOf(src, 'website'), field: 'feature', subject: 'blog',
      status: 'included', value: 'blog', category: 'scope',
    });
    expect(s.byId[s.selectedDecisionId!]!.finding.topic.phase).toBe('launch');
  });

  it('ambiguous phase (clause mentions both phases) keeps the manual item open', () => {
    const src = 'Build a website. Add a map in phase two and a blog at launch.';
    let s = analyzeToState(src);
    s = run(s, {
      type: 'ADD_MANUAL_DECISION', span: spanOf(src, 'a map in phase two and a blog at launch'), field: 'feature', subject: 'search',
      status: 'included', value: 'search', category: 'scope',
    });
    const d = s.byId[s.selectedDecisionId!]!;
    expect(d.finding.kind).toBe('unclear');
    expect(s.questionOrder).toContain(d.id);
    s = run(s, { type: 'ACCEPT_ALL_CONFIRMED' });
    expect(s.byId[d.id]!.review).toBe('pending');
    expect(out(s).split(/\n\n/)[0]).not.toMatch(/search/);
    expect(out(s)).toMatch(/search/); // still visible as open
  });

  it('distinct long labels get distinct full subjects (no 32-char collision)', () => {
    const src = 'Build a website with a map.';
    let s = analyzeToState(src);
    const base = 'integration with the warehouse management system';
    for (const suffix of ['for returns', 'for exports']) {
      s = run(s, {
        type: 'ADD_MANUAL_DECISION', span: spanOf(src, 'map'), field: 'feature',
        subject: `${base} ${suffix}`, status: 'included', value: `${base} ${suffix}`, category: 'scope',
      });
    }
    const subjects = s.orderedIds
      .map((i) => s.byId[i]!)
      .filter((d) => d.origin === 'manual')
      .map((d) => (d.finding.kind === 'missing' ? '' : d.finding.topic.subject));
    expect(subjects).toHaveLength(2);
    expect(new Set(subjects).size).toBe(2);
  });

  it('duplicate manual tag attaches evidence to the existing row instead of adding another', () => {
    let s = analyzeToState(SRC);
    const before = s.orderedIds.length;
    s = run(s, {
      type: 'ADD_MANUAL_DECISION', span: spanOf(SRC, 'map'), field: 'feature', subject: 'map',
      status: 'included', value: 'map', category: 'scope',
    });
    expect(s.orderedIds.length).toBe(before);
    expect(findByValue(s, 'map')).toBeTruthy();
  });
});
