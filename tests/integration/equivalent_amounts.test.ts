import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { amountIdentity } from '../../src/domain/quantities';
import { analyzeRequest } from '../../src/engine/analyze';
import { deriveQuestions } from '../../src/outputs/questions';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';

const loaded = loadProfile('website');
if (!loaded.ok) throw new Error('website profile failed');
const profile = loaded.profile;

function questionsFor(source: string): string[] {
  const result = analyzeRequest({ source, revision: 1, profile, segmenter: createIntlSegmenter() });
  const state = reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result,
    nextSeq: result.decisions.length,
  });
  return deriveQuestions(state).map((q) => q.text);
}

describe('equivalent amounts are not competing budgets', () => {
  it('normalizes spellings of one amount to one identity', () => {
    expect(amountIdentity('Rs. 50,000')).toBe(amountIdentity('50000 rupees'));
    expect(amountIdentity('₹50,000')).toBe(amountIdentity('INR 50000'));
    expect(amountIdentity('₹1.5 lakh')).toBe(amountIdentity('Rs 1,50,000'));
    expect(amountIdentity('no digits here')).toBeNull();
  });

  it('keeps different amounts and different currencies distinct', () => {
    expect(amountIdentity('₹50,000')).not.toBe(amountIdentity('₹60,000'));
    expect(amountIdentity('$500')).not.toBe(amountIdentity('₹500'));
  });

  it('asks no "which budget applies" question for two spellings of the same amount', () => {
    const q = questionsFor('Build a website. Rs. 50,000 or 50000 rupees.');
    expect(q.filter((t) => /which budget applies/i.test(t))).toEqual([]);
    expect(q.filter((t) => /50,000|50000/.test(t))).toHaveLength(1);
  });

  it('merges equivalent confirmed budgets instead of marking them competing', () => {
    const q = questionsFor('Build a website. Our budget is ₹50,000. The budget is Rs. 50000.');
    expect(q.filter((t) => /which budget applies/i.test(t))).toEqual([]);
  });

  it('still asks when the amounts differ', () => {
    const q = questionsFor('Build a website. Our budget is ₹50,000. The budget is ₹60,000.');
    expect(q.filter((t) => /which budget applies/i.test(t))).toHaveLength(1);
  });
});
