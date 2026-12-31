import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';

const websiteLoaded = loadProfile('website');
const generalLoaded = loadProfile('general');
if (!websiteLoaded.ok || !generalLoaded.ok) throw new Error('profiles failed');

const websiteProfile = websiteLoaded.profile;
const generalProfile = generalLoaded.profile;
const seg = createIntlSegmenter();

describe('P0 regressions & contextual evidence checks', () => {
  it('P0-1: mid-clause negation ("For launch we absolutely do not want a map.") excludes map', () => {
    const src = 'For launch we absolutely do not want a map.';
    const res = analyzeRequest({ source: src, revision: 1, profile: websiteProfile, segmenter: seg });
    const includedMap = res.decisions.find(
      (d) => d.finding.kind === 'confirmed' && d.finding.scope === 'included' && d.finding.topic.subject === 'map',
    );
    const excludedMap = res.decisions.find(
      (d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded' && d.finding.topic.subject === 'map',
    );
    expect(includedMap).toBeUndefined();
    expect(excludedMap).toBeDefined();
  });

  it('P0-1b: contraction negation ("We don’t need a map.") never creates an included task', () => {
    const src = 'Build a one-page site. We don’t need a map.';
    const res = analyzeRequest({ source: src, revision: 1, profile: websiteProfile, segmenter: seg });
    const includedMap = res.decisions.find(
      (d) => d.finding.kind === 'confirmed' && d.finding.scope === 'included' && d.finding.topic.subject === 'map',
    );
    expect(includedMap).toBeUndefined();
    const excludedMap = res.decisions.find(
      (d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded' && d.finding.topic.subject === 'map',
    );
    expect(excludedMap).toBeDefined();
  });

  it('P0-2: switching profile Website -> General marks analysis stale and blocks copy', () => {
    const source = 'Build a one-page site with a menu and a map.';
    const res = analyzeRequest({ source, revision: 1, profile: websiteProfile, segmenter: seg });
    let state = reviewReducer(createInitialReviewState(1), {
      type: 'ANALYZE_COMMIT',
      sessionId: 1,
      source,
      result: res,
      nextSeq: res.decisions.length,
    });
    for (const id of state.orderedIds) {
      if (state.byId[id]?.finding.kind === 'confirmed') {
        state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: id });
      }
    }
    expect(formatOutput(state, 'brief').canCopy).toBe(true);

    // Switch profile -> MUST immediately invalidate outputs!
    state = reviewReducer(state, { type: 'SET_PROFILE', sessionId: state.sessionId, profileId: 'general' });
    expect(state.isStale).toBe(true);
    expect(formatOutput(state, 'brief').canCopy).toBe(false);

    // Editing draft text back to the original MUST NOT clear profile staleness!
    state = reviewReducer(state, { type: 'SET_DRAFT_SOURCE', sessionId: state.sessionId, value: source });
    expect(state.isStale).toBe(true);

    // Cancel restores source, profileId, and profileVersion together!
    state = reviewReducer(state, { type: 'CANCEL_SOURCE_CHANGE', sessionId: state.sessionId });
    expect(state.isStale).toBe(false);
    expect(state.profileId).toBe('website');
    expect(formatOutput(state, 'brief').canCopy).toBe(true);
  });

  it('P0-3: asset deadline ("The photos are due by 9 May 2027.") still flags missing project objective', () => {
    const src = 'The photos are due by 9 May 2027.';
    const res = analyzeRequest({ source: src, revision: 1, profile: generalProfile, segmenter: seg });
    const photoDate = res.decisions.find((d) => d.finding.topic.field === 'date' && d.finding.topic.subject === 'photos');
    const deliverableGap = res.decisions.find((d) => d.finding.kind === 'missing' && d.finding.topic.field === 'deliverable');
    expect(photoDate).toBeDefined();
    expect(deliverableGap).toBeDefined();
  });

  it('equipment rental demo keeps payments excluded and Razorpay later unclear', () => {
    const src = 'Build an equipment rental site. No payments at launch. Maybe add Razorpay later.';
    const res = analyzeRequest({ source: src, revision: 1, profile: websiteProfile, segmenter: seg });

    const paymentTask = res.decisions.find(
      (d) => d.finding.kind === 'confirmed' && d.finding.scope === 'included' && d.finding.topic.subject.includes('payment'),
    );
    const paymentExclusion = res.decisions.find(
      (d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded' && d.finding.topic.subject.includes('payment'),
    );
    const razorpay = res.decisions.find((d) => d.finding.topic.subject === 'razorpay');

    expect(paymentTask).toBeUndefined();
    expect(paymentExclusion).toBeDefined();
    expect(razorpay?.finding.kind).toBe('unclear');
    expect(razorpay?.finding.topic.phase).toBe('later');
  });
});
