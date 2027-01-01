/**
 * Reusable performance benchmark helper for the local engine and question grouping.
 * Inputs follow the "Performance" section of the Round 2 audit. Not part of the app build.
 * Run: npm run perf   (set PERF_RUNS to change the sample count, default 15)
 */
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import type { Decision, ReviewProfile } from '../../src/domain/types';
import { analyzeRequest } from '../../src/engine/analyze';
import { loadProfile } from '../../src/profiles/schema';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import { selectQuestionGroups } from '../../src/review/questionGroups';
import type { ReviewState } from '../../src/review/actions';
import { selectCoverage } from '../../src/review/selectors';
import { formatOutput } from '../../src/outputs/format';
import { deriveQuestions } from '../../src/outputs/questions';
import { CAFE, RESTAURANT } from '../fixtures/scenarios';

export interface WorkCounts {
  /** Array.prototype.slice calls whose result holds Token-shaped objects. */
  tokenSlices: number;
  /** Total elements copied by those slices. */
  tokenRefsCopied: number;
  /** Array.prototype.includes/indexOf calls and total elements they may scan. */
  arrayScans: number;
  arrayScanElements: number;
}

export interface BenchResult {
  name: string;
  size: number;
  runs: number;
  medianMs: number;
  p95Ms: number;
  counts: WorkCounts;
  outputs: Record<string, number>;
}

export interface AnalysisBenchCase {
  name: string;
  source: string;
  profile?: 'website' | 'general';
}

export function repeatToLength(unit: string, length: number): string {
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

const REPEATED_PHRASE = repeatToLength('A site with a table reservation widget. ', 10000);
const COMPETING_DATES = Array.from({ length: 400 }, (_, i) => `Launch on ${(i % 28) + 1} May ${2027 + Math.floor(i / 28)}.`).join(' ');
const FEATURE_LIST = repeatToLength('We need dark mode, a booking widget, live chat and a photo gallery. ', 10000);

export const ANALYSIS_CASES: AnalysisBenchCase[] = [
  ...[2500, 5000, 10000].map((n) => ({ name: `money "₹1 to ₹2, " x${n}`, source: repeatToLength('₹1 to ₹2, ', n) })),
  { name: 'site+map "Build a site with a map. " 10000', source: repeatToLength('Build a site with a map. ', 10000) },
  { name: '"map " 10000', source: repeatToLength('map ', 10000) },
  { name: 'single letter 10000', source: 'a'.repeat(10000) },
  { name: 'cafe example', source: CAFE },
  { name: 'restaurant case', source: RESTAURANT },
  { name: 'restaurant case (general)', source: RESTAURANT, profile: 'general' },
  { name: 'repeated phrase 10000', source: REPEATED_PHRASE },
  { name: 'dense currency ranges 10000', source: repeatToLength('Budget ₹10,000 to ₹20,000 or Rs. 30000 to 40000 rupees. ', 10000) },
  { name: '400 competing dates', source: COMPETING_DATES },
  { name: 'feature list 10000', source: FEATURE_LIST },
  { name: 'with-cue phrases 10000', source: repeatToLength('A site with gift cards, loyalty points, and a blog. ', 10000) },
];

export function loadBenchProfile(id: 'website' | 'general' = 'website'): ReviewProfile {
  const loaded = loadProfile(id);
  if (!loaded.ok) throw new Error(`Profile ${id} failed to load`);
  return loaded.profile;
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

function isTokenArray(a: unknown): boolean {
  if (!Array.isArray(a) || a.length === 0) return false;
  const t = a[0] as Record<string, unknown> | null;
  return typeof t === 'object' && t !== null && 'norm' in t && 'raw' in t && 'sentenceIndex' in t;
}

/** Runs fn once while counting token slices and array scans. Counters are removed afterwards. */
export function measureWork(fn: () => void): WorkCounts {
  const counts: WorkCounts = { tokenSlices: 0, tokenRefsCopied: 0, arrayScans: 0, arrayScanElements: 0 };
  const proto = Array.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const origSlice = proto.slice!;
  const origIncludes = proto.includes!;
  const origIndexOf = proto.indexOf!;
  proto.slice = function (this: unknown[], ...args: unknown[]) {
    const out = origSlice.apply(this, args) as unknown[];
    if (isTokenArray(out)) {
      counts.tokenSlices += 1;
      counts.tokenRefsCopied += out.length;
    }
    return out;
  };
  proto.includes = function (this: unknown[], ...args: unknown[]) {
    counts.arrayScans += 1;
    counts.arrayScanElements += this.length;
    return origIncludes.apply(this, args);
  };
  proto.indexOf = function (this: unknown[], ...args: unknown[]) {
    counts.arrayScans += 1;
    counts.arrayScanElements += this.length;
    return origIndexOf.apply(this, args);
  };
  try {
    fn();
  } finally {
    proto.slice = origSlice;
    proto.includes = origIncludes;
    proto.indexOf = origIndexOf;
  }
  return counts;
}

export function timeRuns(fn: () => void, runs: number): { medianMs: number; p95Ms: number } {
  fn(); // warm-up (JIT, profile caches)
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    fn();
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  return { medianMs: percentile(samples, 0.5), p95Ms: percentile(samples, 0.95) };
}

export function benchAnalysis(c: AnalysisBenchCase, runs: number): BenchResult {
  const profile = loadBenchProfile(c.profile);
  const segmenter = createIntlSegmenter();
  let last = analyzeRequest({ source: c.source, revision: 1, profile, segmenter });
  const run = () => {
    last = analyzeRequest({ source: c.source, revision: 1, profile, segmenter });
  };
  const timing = timeRuns(run, runs);
  const counts = measureWork(run);
  return {
    name: c.name,
    size: c.source.length,
    runs,
    ...timing,
    counts,
    outputs: { decisions: last.decisions.length, truncated: last.truncatedMatches ? 1 : 0 },
  };
}

/** Builds a review state with n open, competing unclear date decisions (worst case for date grouping). */
export function buildGroupingState(n: number, distinctMilestones = 5): ReviewState {
  const decisions: Decision[] = [];
  for (let i = 0; i < n; i++) {
    const subject = `milestone_${i % distinctMilestones}`;
    decisions.push({
      id: `d-1-${i + 1}`,
      review: 'pending',
      sourceOrder: i,
      category: 'timing',
      origin: 'auto',
      finding: {
        kind: 'unclear',
        topic: { field: 'date', subject, phase: 'launch' },
        refs: [{ revision: 1, start: i, end: i + 1 }],
        reason: 'Competing dates',
        reasonCode: 'date.competing',
        value: `${subject}: ${i + 1} May`,
      },
    });
  }
  const source = 'x'.repeat(n + 1);
  return reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: {
      revision: 1,
      profileId: 'website',
      profileVersion: '1.0.0',
      suggestedProfile: 'website',
      sourceLengthCodePoints: source.length,
      sourceLengthUtf16: source.length,
      segmenterKind: 'fallback',
      decisions,
      unclassified: [],
      diagnostics: [],
      truncatedMatches: false,
      durationMs: 0,
    },
    nextSeq: decisions.length,
  });
}

export function benchGrouping(n: number, runs: number): BenchResult {
  const state = buildGroupingState(n);
  let groups = 0;
  // A fresh decision map per run is a cold derivation: the selector memoizes per state, so reusing one state would measure the cache.
  const run = () => {
    groups = selectQuestionGroups({ ...state, byId: { ...state.byId } }).length;
  };
  const timing = timeRuns(run, runs);
  const counts = measureWork(run);
  return { name: `grouping ${n} decisions`, size: n, runs, ...timing, counts, outputs: { groups } };
}

/**
 * Interactive review: commit an analysis, derive every question, coverage item and the questions output, as the UI does
 * after a click. Target is under 500 ms.
 */
export function benchReview(name: string, source: string, runs: number): BenchResult {
  const profile = loadBenchProfile('website');
  const segmenter = createIntlSegmenter();
  const result = analyzeRequest({ source, revision: 1, profile, segmenter });
  let questions = 0;
  let coverage = 0;
  const run = () => {
    const state = reviewReducer(createInitialReviewState(1), {
      type: 'ANALYZE_COMMIT',
      sessionId: 1,
      source,
      result,
      nextSeq: result.decisions.length,
    });
    questions = deriveQuestions(state).length;
    coverage = selectCoverage(state).length;
    formatOutput(state, 'questions');
    formatOutput(state, 'brief');
  };
  const timing = timeRuns(run, runs);
  const counts = measureWork(run);
  return { name, size: source.length, runs, ...timing, counts, outputs: { questions, coverage } };
}

export const GROUPING_SIZES = [51, 101, 201, 401];

/** Timing and work counts are two tables: elapsed time is noisy, counts are exact. */
export function formatTable(results: BenchResult[]): string {
  const outputs = (r: BenchResult) => Object.entries(r.outputs).map(([k, v]) => `${k}=${v}`).join(' ');
  return [
    '| case | size | median ms | p95 ms | outputs |',
    '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.name} | ${r.size} | ${r.medianMs.toFixed(2)} | ${r.p95Ms.toFixed(2)} | ${outputs(r)} |`),
    '',
    '| case | token slices | token refs copied | array scans | scanned elements |',
    '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.name} | ${r.counts.tokenSlices} | ${r.counts.tokenRefsCopied} | ${r.counts.arrayScans} | ${r.counts.arrayScanElements} |`),
  ].join('\n');
}

export function runAll(runs = Number(process.env.PERF_RUNS ?? 15)): BenchResult[] {
  return [
    ...ANALYSIS_CASES.map((c) => benchAnalysis(c, runs)),
    ...GROUPING_SIZES.map((n) => benchGrouping(n, runs)),
    benchReview('review restaurant', RESTAURANT, runs),
    benchReview('review phrases 10000', REPEATED_PHRASE, runs),
    benchReview('review features 10000', FEATURE_LIST, runs),
    benchReview('review 400 competing dates', COMPETING_DATES, runs),
  ];
}
