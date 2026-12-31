import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { checkDecisionInvariants } from '../../src/domain/invariants';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import fixtures from '../fixtures/requests.json';

const websiteProfile = loadProfile('website');
const generalProfile = loadProfile('general');
if (!websiteProfile.ok || !generalProfile.ok) {
  throw new Error('Profiles must load.');
}

describe('All 30 synthetic fixtures (BriefReady_Cases.json)', () => {
  const segmenter = createIntlSegmenter();

  it('satisfies hard domain invariants and zero unsupported commitments across all 30 cases', () => {
    const generalCases = new Set(['BR-03', 'BR-14', 'BR-15', 'BR-20', 'BR-21', 'BR-28', 'BR-29', 'BR-30']);

    for (const c of fixtures.cases) {
      const profile = generalCases.has(c.id) ? generalProfile.profile : websiteProfile.profile;
      const result = analyzeRequest({ source: c.input, revision: 1, profile, segmenter });

      // 1. Every invariant holds before human review
      const violations = checkDecisionInvariants(result.decisions, c.input, 1);
      expect(violations, `Invariant violation in ${c.id}`).toEqual([]);

      // 2. Every auto suggestion starts pending
      expect(
        result.decisions.every((d) => d.review === 'pending'),
        `${c.id}: auto findings must start pending`,
      ).toBe(true);

      // 3. Before approval, checklist MUST be empty and blocked
      let state = reviewReducer(createInitialReviewState(1), {
        type: 'ANALYZE_COMMIT',
        sessionId: 1,
        source: c.input,
        result,
        nextSeq: result.decisions.length,
      });
      expect(formatOutput(state, 'checklist').canCopy, `${c.id}: checklist must be blocked before approval`).toBe(false);

      // 4. Approve all evidence-backed confirmed items and check NO exclusion/unclear leaks into checklist
      for (const id of state.orderedIds) {
        const d = state.byId[id]!;
        if (d.finding.kind === 'confirmed') {
          state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: id });
        }
      }
      const checklist = formatOutput(state, 'checklist');
      const taskSection = checklist.text.split('Out of scope')[0] ?? '';

      for (const anchor of c.anchors) {
        if (anchor.state === 'excluded') {
          // Ensure excluded subject never appears as a checkbox task!
          const excludedWord = anchor.quote.replace(/^No\s+/i, '').replace(/\s+at launch$/i, '').trim();
          expect(
            taskSection.toLowerCase().includes(`- [ ] ${excludedWord.toLowerCase()}`),
            `${c.id}: excluded "${excludedWord}" leaked into checklist task!`,
          ).toBe(false);
        }
      }
    }
  });

  it('completes the exact BR-01 café baseline and second demonstration reply flow', () => {
    const cafe = fixtures.cases.find((c) => c.id === 'BR-01')!;
    const res1 = analyzeRequest({
      source: cafe.input,
      revision: 1,
      profile: websiteProfile.profile,
      segmenter,
    });

    let state = reviewReducer(createInitialReviewState(1), {
      type: 'ANALYZE_COMMIT',
      sessionId: 1,
      source: cafe.input,
      result: res1,
      nextSeq: res1.decisions.length,
    });

    for (const id of state.orderedIds) {
      if (state.byId[id]?.finding.kind === 'confirmed') {
        state = reviewReducer(state, { type: 'ACCEPT', sessionId: state.sessionId, decisionId: id });
      }
    }

    const brief1 = formatOutput(state, 'combined').text;
    expect(brief1.toLowerCase()).toContain('one-page site');
    expect(brief1.toLowerCase()).toContain('menu');
    expect(brief1.toLowerCase()).toContain('map');
    expect(brief1.toLowerCase()).toContain('photos');
    expect(brief1.toLowerCase()).toContain('online ordering');
    expect(brief1.toLowerCase()).toContain('menu provider: to be confirmed');
    expect(brief1.toLowerCase()).toContain('acceptance criteria: to be confirmed');

    const checklist1 = formatOutput(state, 'checklist').text.split('Out of scope')[0] ?? '';
    expect(checklist1.toLowerCase()).not.toContain('online ordering');

    // Second demonstration: append client reply
    const replyInput = `${cafe.input} I’ll send the menu. Launch on 12 March 2027.`;
    state = reviewReducer(state, { type: 'SET_DRAFT_SOURCE', sessionId: state.sessionId, value: replyInput });
    expect(state.isStale).toBe(true);
    expect(formatOutput(state, 'combined').canCopy).toBe(false);

    const res2 = analyzeRequest({
      source: replyInput,
      revision: 2,
      profile: websiteProfile.profile,
      segmenter,
    });
    state = reviewReducer(state, {
      type: 'ANALYZE_COMMIT',
      sessionId: state.sessionId,
      source: replyInput,
      result: res2,
      nextSeq: res2.decisions.length + 100,
    });

    // No stale confirmation survives revision!
    expect(state.orderedIds.every((id) => state.byId[id]!.review === 'pending')).toBe(true);
    const hasMenuOwner = state.orderedIds.some(
      (id) => state.byId[id]!.finding.topic.field === 'ownership' && state.byId[id]!.finding.topic.subject === 'menu' && state.byId[id]!.finding.kind === 'confirmed',
    );
    const hasLaunchDate = state.orderedIds.some(
      (id) => state.byId[id]!.finding.topic.field === 'date' && state.byId[id]!.finding.kind === 'confirmed' && state.byId[id]!.finding.value.includes('12 March 2027'),
    );
    expect(hasMenuOwner).toBe(true);
    expect(hasLaunchDate).toBe(true);
  });

  it('handles BR-30 closed general request with zero mandatory open questions', () => {
    const c = fixtures.cases.find((x) => x.id === 'BR-30')!;
    const res = analyzeRequest({ source: c.input, revision: 1, profile: generalProfile.profile, segmenter });
    const missing = res.decisions.filter((d) => d.finding.kind === 'missing');
    expect(missing).toEqual([]);
  });

  it('handles BR-29 explicitly flexible date without demanding a fixed date', () => {
    const c = fixtures.cases.find((x) => x.id === 'BR-29')!;
    const res = analyzeRequest({ source: c.input, revision: 1, profile: generalProfile.profile, segmenter });
    const dateGap = res.decisions.find((d) => d.finding.kind === 'missing' && d.finding.topic.field === 'date');
    expect(dateGap).toBeUndefined();
  });

  it('handles BR-02 sparse message without asking website-specific questions', () => {
    const c = fixtures.cases.find((x) => x.id === 'BR-02')!;
    const res = analyzeRequest({ source: c.input, revision: 1, profile: websiteProfile.profile, segmenter });
    const missingTopics = res.decisions.filter((d) => d.finding.kind === 'missing').map((d) => d.finding.topic.field);
    expect(missingTopics).toEqual(['deliverable']);
  });
});
