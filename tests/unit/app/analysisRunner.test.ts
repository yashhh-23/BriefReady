import { describe, expect, it } from 'vitest';
import type { AnalysisClient } from '../../../src/adapters/analysisClient';
import { createAnalysisRunner, type AssistedRunArgs } from '../../../src/app/analysisRunner';
import type { AssistedRunMetric } from '../../../src/app/assistedMetrics';
import type { AnalyzeResponsePayload } from '../../../shared/analysis';
import type { ReviewAction } from '../../../src/review/actions';

const SOURCE = 'Build a website with a map. No payments at launch.';

function response(over: Partial<AnalyzeResponsePayload> = {}): AnalyzeResponsePayload {
  return {
    requestId: 'x',
    schemaVersion: '1.0',
    status: 'ok',
    provider: 'groq',
    candidates: [],
    gaps: [],
    diagnostics: [],
    partialCoverage: false,
    ...over,
  };
}

interface Pending {
  requestId: string;
  signal: AbortSignal;
  resolve: (r: AnalyzeResponsePayload) => void;
  reject: (e: unknown) => void;
}

function harness() {
  const pending: Pending[] = [];
  const actions: ReviewAction[] = [];
  const metrics: AssistedRunMetric[] = [];
  let calls = 0;
  const client: AnalysisClient = {
    analyzeAssisted(args) {
      calls++;
      return new Promise<AnalyzeResponsePayload>((resolve, reject) => {
        pending.push({
          requestId: args.requestId,
          signal: args.signal,
          resolve: (r) => resolve({ ...r, requestId: args.requestId }),
          reject,
        });
      });
    },
  };
  let t = 1000;
  const runner = createAnalysisRunner({
    client,
    dispatch: (a) => actions.push(a),
    now: () => (t += 10),
    onMetric: (m) => metrics.push(m),
  });
  const args = (over: Partial<AssistedRunArgs> = {}): AssistedRunArgs => ({
    sessionId: 1,
    revision: 1,
    profileId: 'website',
    profileVersion: '1.0.0',
    consented: true,
    source: SOURCE,
    localDecisions: [],
    ...over,
  });
  const staged = () => actions.filter((a) => a.type === 'AI_STAGED');
  const failed = () => actions.filter((a) => a.type === 'AI_FAILED');
  return { runner, pending, actions, metrics, args, staged, failed, calls: () => calls };
}

describe('in-flight guard', () => {
  it('sends one request for repeated starts with the same key, synchronously', async () => {
    const h = harness();
    const a = h.runner.start(h.args());
    const b = h.runner.start(h.args());
    const c = h.runner.start(h.args());
    expect([a.started, b.started, c.started]).toEqual([true, false, false]);
    expect(h.calls()).toBe(1);
    expect(h.actions.filter((x) => x.type === 'AI_REQUESTED')).toHaveLength(1);
    h.pending[0]!.resolve(response());
    await a.done;
    expect(h.staged()).toHaveLength(1);
  });

  it.each([
    ['session', { sessionId: 2 }],
    ['revision', { revision: 2 }],
    ['profile id', { profileId: 'general' as const }],
    ['profile version', { profileVersion: '1.0.1' }],
  ])('treats a different %s as a new request that supersedes the old one', async (_name, over) => {
    const h = harness();
    const first = h.runner.start(h.args());
    const second = h.runner.start(h.args(over));
    expect(second.started).toBe(true);
    expect(h.calls()).toBe(2);
    expect(h.pending[0]!.signal.aborted).toBe(true);
    expect(h.pending[1]!.signal.aborted).toBe(false);
    h.pending[1]!.resolve(response());
    await second.done;
    // The superseded request answers late and must be ignored.
    h.pending[0]!.resolve(response());
    await first.done;
    expect(h.staged()).toHaveLength(1);
  });

  it('only accepts consented runs', () => {
    const h = harness();
    // @ts-expect-error consent must be the literal true
    const r = h.runner.start(h.args({ consented: false }));
    expect(r.started).toBe(false);
    expect(h.calls()).toBe(0);
  });

  it('clears the guard in finally only when the finishing request still owns it', async () => {
    const h = harness();
    const a = h.runner.start(h.args());
    const b = h.runner.start(h.args({ revision: 2 }));
    // A was superseded. Its late completion must not release B's guard.
    h.pending[0]!.resolve(response());
    await a.done;
    expect(h.runner.isRunning()).toBe(true);
    const dup = h.runner.start(h.args({ revision: 2 }));
    expect(dup.started).toBe(false);
    expect(h.calls()).toBe(2);

    h.pending[1]!.resolve(response());
    await b.done;
    expect(h.runner.isRunning()).toBe(false);
    expect(h.runner.start(h.args({ revision: 2 })).started).toBe(true);
  });

  it('releases the guard when the client throws, and reports a local fallback', async () => {
    const h = harness();
    const a = h.runner.start(h.args());
    h.pending[0]!.reject(new Error('boom'));
    await a.done;
    expect(h.runner.isRunning()).toBe(false);
    expect(h.failed()).toHaveLength(1);
    expect(h.runner.start(h.args()).started).toBe(true);
  });
});

describe('cancellation', () => {
  it.each(['cancel', 'unmount'] as const)('drops a late response after %s even when the client ignores abort', async (how) => {
    const h = harness();
    const run = h.runner.start(h.args());
    if (how === 'cancel') h.runner.cancel();
    else h.runner.dispose();
    expect(h.pending[0]!.signal.aborted).toBe(true);
    // The client ignores the abort and resolves anyway.
    h.pending[0]!.resolve(response({ candidates: [], status: 'ok' }));
    await run.done;
    expect(h.staged()).toHaveLength(0);
    expect(h.failed()).toHaveLength(0);
    expect(h.metrics).toHaveLength(0);
    expect(h.calls()).toBe(1);
    expect(h.runner.isRunning()).toBe(false);
  });

  it('drops a failure that arrives after cancel', async () => {
    const h = harness();
    const run = h.runner.start(h.args());
    h.runner.cancel();
    h.pending[0]!.resolve(response({ status: 'unavailable', provider: null }));
    await run.done;
    expect(h.failed()).toHaveLength(0);
  });

  it.each([
    ['source change', { revision: 2 }],
    ['profile change', { profileId: 'general' as const }],
    ['profile version change', { profileVersion: '2.0.0' }],
    ['session reset (clear, undo or restore)', { sessionId: 7 }],
  ])('cancelUnlessCurrent cancels on %s', async (_n, over) => {
    const h = harness();
    const run = h.runner.start(h.args());
    h.runner.cancelUnlessCurrent({ sessionId: 1, revision: 1, profileId: 'website', profileVersion: '1.0.0', ...over });
    expect(h.pending[0]!.signal.aborted).toBe(true);
    h.pending[0]!.resolve(response());
    await run.done;
    expect(h.staged()).toHaveLength(0);
  });

  it('cancelUnlessCurrent keeps a run whose identity still matches', async () => {
    const h = harness();
    const run = h.runner.start(h.args());
    h.runner.cancelUnlessCurrent({ sessionId: 1, revision: 1, profileId: 'website', profileVersion: '1.0.0' });
    expect(h.pending[0]!.signal.aborted).toBe(false);
    h.pending[0]!.resolve(response());
    await run.done;
    expect(h.staged()).toHaveLength(1);
  });

  it('a superseding run wins and the old run never stages or falls back', async () => {
    const h = harness();
    const a = h.runner.start(h.args());
    const b = h.runner.start(h.args({ revision: 2 }));
    h.pending[1]!.resolve(response());
    await b.done;
    h.pending[0]!.resolve(response({ status: 'unavailable', provider: null }));
    await a.done;
    expect(h.staged()).toHaveLength(1);
    expect(h.failed()).toHaveLength(0);
    expect(h.calls()).toBe(2);
  });
});

describe('assisted run metrics', () => {
  it('records timing, status, validation, counts and fallback without text', async () => {
    const h = harness();
    const run = h.runner.start(h.args());
    h.pending[0]!.resolve(
      response({
        provider: 'gemini',
        diagnostics: ['GROQ_ATTEMPTED', 'GROQ_TIMEOUT', 'GEMINI_ATTEMPTED'],
        candidates: [
          { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 0, quote: 'a map', question: '' },
          { field: 'feature', subject: 'chat', phase: 'launch', polarity: 'included', value: 'chat', segmentId: 0, quote: 'live chat', question: '' },
        ],
      }),
    );
    await run.done;
    expect(h.metrics).toHaveLength(1);
    const m = h.metrics[0]!;
    expect(Object.keys(m).sort()).toEqual([
      'acceptedCount',
      'durationMs',
      'fallbackUsed',
      'provider',
      'rejectedCount',
      'status',
      'validationMs',
    ]);
    expect(m).toMatchObject({ status: 'ok', provider: 'gemini', acceptedCount: 1, rejectedCount: 1, fallbackUsed: true });
    expect(m.durationMs).toBeGreaterThan(0);
    expect(m.validationMs).toBeGreaterThanOrEqual(0);
    const text = JSON.stringify(m);
    expect(text).not.toContain('map');
    expect(text).not.toContain(SOURCE);
  });

  it('records failed runs with their status and no counts', async () => {
    const h = harness();
    const run = h.runner.start(h.args());
    h.pending[0]!.resolve(response({ status: 'unavailable', provider: null, diagnostics: ['GROQ_TIMEOUT'] }));
    await run.done;
    expect(h.metrics[0]).toMatchObject({ status: 'unavailable', provider: null, acceptedCount: 0, rejectedCount: 0, fallbackUsed: false });
  });
});
