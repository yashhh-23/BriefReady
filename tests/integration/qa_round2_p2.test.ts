import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { deriveQuestions } from '../../src/outputs/questions';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';

const loaded = loadProfile('website');
if (!loaded.ok) throw new Error('website profile failed');
const profile = loaded.profile;
const seg = createIntlSegmenter();
const TODAY = new Date(2026, 11, 15); // 15 December 2026, fixed for determinism

function run(source: string, today: Date = TODAY) {
  const res = analyzeRequest({ source, revision: 1, profile, segmenter: seg, today });
  const state = reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
  return { res, state, questions: deriveQuestions(state).map((q) => q.text) };
}

describe('P2-1 deferred "it" resolution', () => {
  it('resolves "it" when exactly one preceding feature is plausible', () => {
    const { questions } = run('No online ordering at launch. Maybe add it later.');
    expect(questions.some((q) => q.includes('"online ordering"'))).toBe(true);
    expect(questions.join('\n')).not.toContain('future phase item');
  });

  it('quotes the original phrase when several features precede "it"', () => {
    const { questions } = run('Build a website with a map and a menu. Maybe add it later.');
    const q = questions.find((t) => t.includes('Maybe add it later'));
    expect(q).toBeDefined();
    expect(questions.join('\n')).not.toContain('future phase item');
  });

  it('quotes the original phrase when nothing precedes it', () => {
    const { questions } = run('Maybe add it later.');
    expect(questions.join('\n')).toContain('"Maybe add it later"');
    expect(questions.join('\n')).not.toContain('future phase item');
  });
});

describe('P2-2 competing dates become one question', () => {
  it('asks one question listing both launch dates', () => {
    const { questions } = run('Build a website. Launch on 1 March 2027. Launch on 15 March 2027.');
    const dateQs = questions.filter((q) => q.includes('1 March 2027') || q.includes('15 March 2027'));
    expect(dateQs).toHaveLength(1);
    expect(dateQs[0]).toContain('"1 March 2027"');
    expect(dateQs[0]).toContain('"15 March 2027"');
    expect(dateQs[0]).toContain('different one');
  });

  it('keeps a single unresolved date as its own question', () => {
    const { questions } = run('Build a website. Launch on 12/05.');
    const dateQuestions = questions.filter((q) => q.includes('12/05'));
    expect(dateQuestions).toHaveLength(1);
    expect(dateQuestions[0]).not.toContain(' or ');
  });
});

describe('P2-3 nonblocking past-date warning', () => {
  const past = 'Build a website. Launch on 25 December 2025.';

  it('warns for a launch date before the injected today, without blocking', () => {
    const { res, state } = run(past);
    const warn = res.diagnostics.find((d) => d.code === 'PAST_DATE');
    expect(warn?.severity).toBe('warning');
    expect(warn?.message).toContain('25 December 2025');
    const dateDecision = state.orderedIds.map((id) => state.byId[id]!).find((d) => d.finding.topic.field === 'date');
    expect(dateDecision?.finding.kind).toBe('confirmed');
  });

  it('does not warn for a future date', () => {
    expect(run('Build a website. Launch on 25 December 2027.').res.diagnostics.some((d) => d.code === 'PAST_DATE')).toBe(false);
  });

  it('does not warn when the same date is not yet past', () => {
    const early = run(past, new Date(2025, 11, 1));
    expect(early.res.diagnostics.some((d) => d.code === 'PAST_DATE')).toBe(false);
    const sameDay = run(past, new Date(2025, 11, 25));
    expect(sameDay.res.diagnostics.some((d) => d.code === 'PAST_DATE')).toBe(false);
  });

  it('warns for ISO dates and does not warn for invalid dates', () => {
    expect(run('Build a website. Launch on 2025-12-25.').res.diagnostics.some((d) => d.code === 'PAST_DATE')).toBe(true);
    expect(run('Build a website. Launch on 31 February 2025.').res.diagnostics.some((d) => d.code === 'PAST_DATE')).toBe(false);
  });
});
