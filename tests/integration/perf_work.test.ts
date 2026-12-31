import { describe, expect, it, vi } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { IntervalSet } from '../../src/engine/rules/intervals';
import { formatOutput } from '../../src/outputs/format';
import { deriveHiddenQuestions, deriveQuestions, deriveTrimmedQuestions } from '../../src/outputs/questions';
import { loadProfile } from '../../src/profiles/schema';
import { selectQuestionGroups, selectQuestionPartition } from '../../src/review/questionGroups';
import { reviewReducer } from '../../src/review/reducer';
import { buildGroupingState, loadBenchProfile, measureWork, repeatToLength } from '../perf/bench';

/**
 * Work-count regression tests for the Optimized-fixings performance items. They count token copies, array scans
 * and constructed regular expressions, never elapsed time, and use generous linear bounds. Each bound is far below
 * what the earlier quadratic code did (money input at 10,000 characters copied about 6 million token references).
 */

function analyze(source: string, profile = loadBenchProfile('website')) {
  return analyzeRequest({ source, revision: 1, profile, segmenter: createIntlSegmenter(), today: new Date(2026, 0, 1) });
}

describe('clause splitting work', () => {
  it('copies a linear number of token references on dense money input', () => {
    const copied: number[] = [];
    for (const chars of [2500, 5000, 10000]) {
      const source = repeatToLength('₹1 to ₹2, ', chars);
      const counts = measureWork(() => void analyze(source));
      // Old code: 373,251 / 1,496,501 / 5,993,001 copies (about 150 * chars at 2,500, 600 * chars at 10,000).
      expect(counts.tokenRefsCopied).toBeLessThan(20 * chars);
      copied.push(counts.tokenRefsCopied);
    }
    // Quadratic growth would quadruple when the input doubles.
    expect(copied[2]!).toBeLessThan(copied[0]! * 8 + 1000);
  });

  it('does not copy token arrays on repeated plain requests', () => {
    const counts = measureWork(() => void analyze(repeatToLength('Build a site with a map. ', 10000)));
    expect(counts.tokenRefsCopied).toBeLessThan(20 * 10000);
  });

  it('splits one long comma list into the same pieces however long it is', () => {
    const profile = loadBenchProfile('website');
    for (const n of [50, 400]) {
      const r = analyze(`Website${' with a map, no login'.repeat(n)}.`, profile);
      const excluded = r.decisions.filter((d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded');
      expect(excluded.length).toBeGreaterThan(0);
    }
  });
});

describe('question grouping work', () => {
  it('scans arrays a linear number of elements', () => {
    const scanned: number[] = [];
    for (const n of [101, 201, 401]) {
      const state = buildGroupingState(n);
      const counts = measureWork(() => void selectQuestionGroups(state));
      // Old code: 970 / 3,940 / 15,880 scanned elements (about 40 * n at 401).
      expect(counts.arrayScanElements).toBeLessThan(20 * n);
      scanned.push(counts.arrayScanElements);
    }
    expect(scanned[2]!).toBeLessThan(scanned[0]! * 8 + 100);
  });

  it('derives one partition per state and reuses it for the editor, preview and clipboard', () => {
    const state = buildGroupingState(60);
    const partition = selectQuestionPartition(state);
    expect(selectQuestionPartition(state)).toBe(partition);
    expect(selectQuestionGroups(state)).toBe(partition.all);
    expect(deriveQuestions(state)).toBe(deriveQuestions(state));
    expect(deriveHiddenQuestions(state)).toBe(deriveHiddenQuestions(state));
    expect(deriveTrimmedQuestions(state)).toBe(deriveTrimmedQuestions(state));
    expect(partition.visible.length + partition.hidden.length).toBe(partition.all.length);

    const counts = measureWork(() => {
      for (let i = 0; i < 20; i++) {
        formatOutput(state, 'questions');
        formatOutput(state, 'combined');
        deriveQuestions(state);
        deriveHiddenQuestions(state);
      }
    });
    // The 80 derivations above add no grouping scans beyond the brief itself.
    expect(counts.arrayScanElements).toBeLessThan(20 * 60 * 20);
  });

  it('keeps stable group identity and invalidates when decisions, order or visibility change', () => {
    const state = buildGroupingState(12);
    const before = selectQuestionPartition(state);
    const lead = before.visible[0]!;

    const edited = reviewReducer(state, { type: 'EDIT_QUESTION', sessionId: state.sessionId, decisionId: lead.id, text: 'Reworded?' });
    const afterEdit = selectQuestionPartition(edited);
    expect(afterEdit).not.toBe(before);
    expect(afterEdit.all.map((g) => g.id)).toEqual(before.all.map((g) => g.id));
    expect(afterEdit.all[0]!.text).toBe('Reworded?');
    // The earlier state still answers from its own memo.
    expect(selectQuestionPartition(state)).toBe(before);

    const hidden = reviewReducer(edited, { type: 'HIDE_QUESTION', sessionId: state.sessionId, decisionId: lead.id, hidden: true });
    const afterHide = selectQuestionPartition(hidden);
    expect(afterHide.hidden.map((g) => g.id)).toContain(lead.id);
    expect(afterHide.visible.map((g) => g.id)).not.toContain(lead.id);

    const second = afterEdit.visible[1]!;
    const moved = reviewReducer(edited, { type: 'MOVE_QUESTION', sessionId: state.sessionId, decisionId: second.id, direction: 'up' });
    expect(selectQuestionPartition(moved).visible[0]!.id).toBe(second.id);
  });
});

describe('compiled pattern reuse', () => {
  it('builds no regular expressions per sentence once the profile is compiled', () => {
    const profile = loadProfile('website');
    if (!profile.ok) throw new Error('profile');
    const sentence = 'No map, no login. Build a site with a map. Budget ₹5,000 by 5 June 2027. We will provide the logo and photos. ';
    analyze(sentence, profile.profile); // compiles the profile tables
    const NativeRegExp = RegExp;
    let built = 0;
    const counting = new Proxy(NativeRegExp, {
      construct(target, args) {
        built++;
        return Reflect.construct(target, args as [string]);
      },
    });
    vi.stubGlobal('RegExp', counting);
    try {
      analyze(sentence.repeat(5), profile.profile);
      const small = built;
      built = 0;
      analyze(sentence.repeat(100), profile.profile);
      expect(built).toBe(small);
      expect(built).toBeLessThan(20);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resets shared global patterns, so repeated analyses give the same result', () => {
    const profile = loadBenchProfile('website');
    const source = 'We will provide the logo and photos. Launch on 5 June 2027, hosting is ₹1,000 per month. We need 3 to 5 pages.';
    const first = JSON.stringify(analyze(source, profile).decisions);
    for (let i = 0; i < 3; i++) expect(JSON.stringify(analyze(source, profile).decisions)).toBe(first);
  });
});

describe('bounded extraction', () => {
  const unit = 'Add a map. ';

  it('keeps exactly 400 matches whole and flags 401 with the coverage warning', () => {
    const at400 = analyze(unit.repeat(400));
    expect(at400.truncatedMatches).toBe(false);
    expect(at400.diagnostics.some((d) => d.code === 'MATCH_LIMIT_REACHED')).toBe(false);

    const at401 = analyze(unit.repeat(401));
    expect(at401.truncatedMatches).toBe(true);
    expect(at401.diagnostics.some((d) => d.code === 'MATCH_LIMIT_REACHED')).toBe(true);

    // The 400 kept matches are the same ones, in the same order.
    const refs = (r: ReturnType<typeof analyze>) =>
      r.decisions.flatMap((d) => (d.finding.kind === 'missing' ? [] : d.finding.refs.map((x) => `${x.start}-${x.end}`)));
    expect(refs(at401).filter((x) => refs(at400).includes(x)).length).toBe(refs(at400).length);
    expect(refs(at401).length).toBe(refs(at400).length);
  });

  it('keeps the distinction when one sentence is made of many comma-joined matches', () => {
    expect(analyze('Add a map, '.repeat(400)).truncatedMatches).toBe(false);
    expect(analyze('Add a map, '.repeat(401)).truncatedMatches).toBe(true);
  });

  it('stops building candidates after the budget: a huge flood does bounded extraction work', () => {
    const counts = measureWork(() => void analyze('Add a map, '.repeat(900)));
    expect(counts.tokenRefsCopied).toBeLessThan(20 * 900 * 11);
  });

  const excluded = (r: ReturnType<typeof analyze>, subject: string) =>
    r.decisions.some((d) => d.finding.kind === 'confirmed' && d.finding.scope === 'excluded' && d.finding.topic.subject === subject);

  it('does not let a flood of positive matches hide a negation in the same sentence', () => {
    const negationLast = analyze(`${'Add a map, '.repeat(450)}no login.`);
    expect(negationLast.truncatedMatches).toBe(true);
    expect(excluded(negationLast, 'login')).toBe(true);

    const negationFirst = analyze(`No login, ${'add a map, '.repeat(450)}add a map.`);
    expect(negationFirst.truncatedMatches).toBe(true);
    expect(excluded(negationFirst, 'login')).toBe(true);
  });

  it('keeps a negation that arrives exactly at the budget edge', () => {
    // 399 earlier matches leave room for one more: the exclusion is emitted before the sentence's own positives.
    const edge = analyze(`${unit.repeat(399)}Add a map, no login.`);
    expect(edge.truncatedMatches).toBe(true);
    expect(excluded(edge, 'login')).toBe(true);
  });
});

describe('timing metric', () => {
  it('reports collection and total durations, with the total covering finalization', () => {
    const clock = [100, 110, 140];
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => clock.shift() ?? 140);
    try {
      const r = analyze('Build a website with a map. Budget ₹5,000.');
      expect(r.collectionMs).toBe(10);
      expect(r.durationMs).toBe(40);
    } finally {
      spy.mockRestore();
    }
    const real = analyze('Build a website.');
    expect(real.durationMs).toBeGreaterThanOrEqual(real.collectionMs ?? 0);
  });
});

describe('interval set', () => {
  it('answers overlap queries like a linear scan', () => {
    const set = new IntervalSet();
    const raw: Array<[number, number]> = [];
    let seed = 3;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 300; i++) {
      const s = Math.floor(rnd() * 500);
      const e = s + 1 + Math.floor(rnd() * 12);
      const linear = raw.some(([a, b]) => s < b && e > a);
      expect(set.overlaps(s, e)).toBe(linear);
      if (!linear || i % 7 === 0) {
        set.add(s, e);
        raw.push([s, e]);
      }
    }
  });
});
