import { describe, expect, it } from 'vitest';
import type { ServerAiConfig } from '../../../server/ai/config';
import { createInMemoryPolicy } from '../../../server/ai/policy';
import { routeHybridAnalysis } from '../../../server/ai/router';
import { HYBRID_SCHEMA_VERSION, type AnalyzeRequestPayload } from '../../../shared/analysis';

/**
 * One test per row of the plan's "simulated outcome" table. Synthetic bodies only.
 */
const SOURCE = 'Build an equipment rental site.\nNo payments at launch. Maybe add Razorpay later.';
const payload: AnalyzeRequestPayload = {
  requestId: 'req_outcome_1',
  profileId: 'website',
  profileVersion: '1.0.0',
  schemaVersion: HYBRID_SCHEMA_VERSION,
  assist: true,
  source: SOURCE,
};

function config(enabled = { groq: true, gemini: true, openrouter: true }): ServerAiConfig {
  const p = (provider: 'groq' | 'gemini' | 'openrouter', on: boolean, model: string) => ({
    provider,
    apiKey: on ? 'test_key_not_real' : '',
    model,
    enabled: on,
  });
  return {
    providers: {
      groq: p('groq', enabled.groq, 'openai/gpt-oss-20b'),
      gemini: p('gemini', enabled.gemini, 'gemini-2.5-flash'),
      openrouter: p('openrouter', enabled.openrouter, 'meta-llama/test'),
    },
    allowedOrigins: [],
    dailyRequestCap: 100,
  };
}

const row = (quote: string, over: Record<string, unknown> = {}) => ({
  field: 'feature',
  subject: 'payments',
  phase: 'launch',
  polarity: 'excluded',
  value: 'payments',
  segmentId: 1,
  quote,
  question: '',
  ...over,
});
const body = (candidates: unknown[], gaps: unknown[] = []) => JSON.stringify({ candidates, gaps });
const GOOD = body([row('No payments at launch.')]);

const groqOk = (content: string) =>
  new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }), { status: 200 });
const geminiOk = (content: string) =>
  new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: content }] } }] }), { status: 200 });
const openrouterOk = groqOk;

type Handler = (input: string, init?: RequestInit) => Response | Promise<Response>;
function mockFetch(handlers: { groq?: Handler; gemini?: Handler; openrouter?: Handler }) {
  const called: string[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const key = url.includes('groq.com') ? 'groq' : url.includes('googleapis.com') ? 'gemini' : 'openrouter';
    called.push(key);
    const h = handlers[key];
    if (!h) throw new Error(`unexpected call to ${key}`);
    return h(url, init);
  }) as typeof fetch;
  return { fetchFn, called };
}

const route = (fetchFn: typeof fetch, over: Partial<Parameters<typeof routeHybridAnalysis>[1]> = {}) =>
  routeHybridAnalysis(payload, { config: config(), fetchFn, ...over });

describe('server outcome table', () => {
  describe('missing key, unavailable model, network failure, timeout, 5xx: try next eligible provider', () => {
    it('missing key: skips the provider without a network call', async () => {
      const m = mockFetch({ gemini: () => geminiOk(GOOD) });
      const res = await route(m.fetchFn, { config: config({ groq: false, gemini: true, openrouter: true }) });
      expect(res.provider).toBe('gemini');
      expect(m.called).toEqual(['gemini']);
      expect(res.diagnostics).toContain('GROQ_UNCONFIGURED');
    });

    it('unavailable model (404): next provider', async () => {
      const m = mockFetch({ groq: () => new Response('no such model', { status: 404 }), gemini: () => geminiOk(GOOD) });
      const res = await route(m.fetchFn);
      expect(res.provider).toBe('gemini');
      expect(m.called).toEqual(['groq', 'gemini']);
    });

    it('network failure: next provider', async () => {
      const m = mockFetch({
        groq: () => {
          throw new TypeError('fetch failed');
        },
        gemini: () => geminiOk(GOOD),
      });
      const res = await route(m.fetchFn);
      expect(res.provider).toBe('gemini');
      expect(m.called).toEqual(['groq', 'gemini']);
    });

    it('timeout of the per-provider budget: next provider, one attempt each', async () => {
      const policy = createInMemoryPolicy(10);
      policy.budgetsMs.groq = 25;
      const m = mockFetch({
        groq: (_u, init) =>
          new Promise<Response>((_res, rej) => {
            init?.signal?.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              rej(e);
            });
          }),
        gemini: () => geminiOk(GOOD),
      });
      const res = await route(m.fetchFn, { policy });
      expect(res.provider).toBe('gemini');
      expect(m.called).toEqual(['groq', 'gemini']);
      expect(res.diagnostics).toContain('GROQ_TIMEOUT');
    });

    it('5xx: next provider; all three failing ends unavailable with one attempt each', async () => {
      const m = mockFetch({
        groq: () => new Response('x', { status: 503 }),
        gemini: () => new Response('x', { status: 500 }),
        openrouter: () => new Response('x', { status: 502 }),
      });
      const res = await route(m.fetchFn);
      expect(res.status).toBe('unavailable');
      expect(res.provider).toBeNull();
      expect(m.called).toEqual(['groq', 'gemini', 'openrouter']);
    });

    it('stops when the remaining deadline is too small for another attempt', async () => {
      let now = 0;
      const m = mockFetch({
        groq: () => {
          now += 11_800;
          return new Response('x', { status: 500 });
        },
      });
      const res = await route(m.fetchFn, { clock: () => now });
      expect(res.status).toBe('unavailable');
      expect(res.diagnostics).toContain('DEADLINE_EXHAUSTED');
      expect(m.called).toEqual(['groq']);
    });
  });

  describe('HTTP 429', () => {
    it('records a bounded cooldown, moves on, and charges the allowance once', async () => {
      const now = 5_000_000;
      const policy = createInMemoryPolicy(2);
      const m = mockFetch({
        groq: () => new Response('slow', { status: 429, headers: { 'retry-after': '9999' } }),
        gemini: () => geminiOk(GOOD),
      });
      const res = await route(m.fetchFn, { policy, clock: () => now });
      expect(res.provider).toBe('gemini');
      expect(policy.isCoolingDown('groq', now + 119_000)).toBe(true);
      expect(policy.isCoolingDown('groq', now + 121_000)).toBe(false);
      expect(policy.consumeBudget(now)).toBe(true);
      expect(policy.consumeBudget(now)).toBe(false);
    });

    it('requests skipped entirely during cooldown never consume allowance or call providers', async () => {
      const now = 9_000_000;
      const policy = createInMemoryPolicy(1);
      for (const p of ['groq', 'gemini', 'openrouter'] as const) policy.recordCooldown(p, now, 60_000);
      const m = mockFetch({});
      for (let i = 0; i < 3; i++) {
        const res = await route(m.fetchFn, { policy, clock: () => now });
        expect(res.status).toBe('rate_limited');
        expect(res.diagnostics).toContain('PROVIDERS_COOLING_DOWN');
      }
      expect(m.called).toEqual([]);
      expect(policy.consumeBudget(now)).toBe(true);
    });
  });

  it('refusal or policy block stops the chain', async () => {
    const m = mockFetch({
      groq: () => new Response(JSON.stringify({ choices: [{ finish_reason: 'content_filter', message: { content: null } }] }), { status: 200 }),
    });
    const res = await route(m.fetchFn);
    expect(res.status).toBe('policy_blocked');
    expect(m.called).toEqual(['groq']);
  });

  describe('malformed output or every quote unsupported with no useful gaps: reject and try fallback', () => {
    it('malformed JSON', async () => {
      const m = mockFetch({ groq: () => groqOk('not json {'), gemini: () => geminiOk(GOOD) });
      const res = await route(m.fetchFn);
      expect(res.provider).toBe('gemini');
      expect(res.diagnostics).toContain('GROQ_MALFORMED_PROVIDER_JSON');
    });

    it('every quote absent from the source', async () => {
      const m = mockFetch({ groq: () => groqOk(body([row('Add live chat now')])), gemini: () => geminiOk(GOOD) });
      const res = await route(m.fetchFn);
      expect(res.provider).toBe('gemini');
      expect(res.diagnostics).toContain('GROQ_UNSUPPORTED_QUOTES');
    });

    it('a quote that exists only in a different segment than declared', async () => {
      const m = mockFetch({
        groq: () => groqOk(body([row('No payments at launch.', { segmentId: 0 })])),
        gemini: () => geminiOk(GOOD),
      });
      const res = await route(m.fetchFn);
      expect(res.provider).toBe('gemini');
    });

    it('an ambiguous quote counts as unsupported, the same as in the browser', async () => {
      const source = 'Add a map. Add a map.';
      const m = mockFetch({
        groq: () => groqOk(body([row('Add a map', { segmentId: 0, subject: 'map', value: 'map', polarity: 'included' })])),
        gemini: () => geminiOk(body([])),
      });
      const res = await routeHybridAnalysis({ ...payload, source }, { config: config(), fetchFn: m.fetchFn });
      expect(res.provider).toBe('gemini');
      expect(res.diagnostics).toContain('GROQ_UNSUPPORTED_QUOTES');
    });

    it('unsupported quotes with a useful gap are kept (gaps are not quote claims)', async () => {
      const gap = { field: 'acceptance', subject: 'acceptance', phase: 'launch', reason: 'No acceptance criteria', question: 'What counts as done?' };
      const m = mockFetch({ groq: () => groqOk(body([row('Add live chat now')], [gap])) });
      const res = await route(m.fetchFn);
      expect(res.provider).toBe('groq');
      expect(m.called).toEqual(['groq']);
    });
  });

  it('a typographic or whitespace-only quote difference still counts as supported (same rule as the browser)', async () => {
    const source = 'We want a \u201cpremium\u201d  feel.';
    const m = mockFetch({
      groq: () =>
        groqOk(body([row('a "premium" feel', { segmentId: 0, subject: 'design', field: 'design_direction', polarity: 'included', value: 'premium feel' })])),
    });
    const res = await routeHybridAnalysis({ ...payload, source }, { config: config(), fetchFn: m.fetchFn });
    expect(res.provider).toBe('groq');
    expect(m.called).toEqual(['groq']);
  });

  it('valid empty response is accepted with no retries', async () => {
    const m = mockFetch({ groq: () => groqOk(body([])) });
    const res = await route(m.fetchFn);
    expect(res.status).toBe('ok');
    expect(res.candidates).toEqual([]);
    expect(m.called).toEqual(['groq']);
  });

  it('some rows verified: returns the rows together, with no fallback request', async () => {
    const m = mockFetch({ groq: () => groqOk(body([row('No payments at launch.'), row('Add live chat now', { subject: 'chat', value: 'chat' })])) });
    const res = await route(m.fetchFn);
    expect(res.status).toBe('ok');
    expect(res.provider).toBe('groq');
    expect(res.candidates).toHaveLength(2);
    expect(m.called).toEqual(['groq']);
  });

  it('rows dropped for schema reasons are reported as partial coverage', async () => {
    const m = mockFetch({ groq: () => groqOk(body([row('No payments at launch.'), { field: 'nope' }])) });
    const res = await route(m.fetchFn);
    expect(res.status).toBe('partial');
    expect(res.partialCoverage).toBe(true);
    expect(res.candidates).toHaveLength(1);
  });

  it('cancelled by the caller: no further provider calls and no result', async () => {
    const ctl = new AbortController();
    const m = mockFetch({
      groq: () => {
        ctl.abort();
        return new Response('x', { status: 500 });
      },
      gemini: () => geminiOk(GOOD),
    });
    const res = await route(m.fetchFn, { externalSignal: ctl.signal });
    expect(res.provider).toBeNull();
    expect(res.diagnostics).toContain('CLIENT_ABORTED');
    expect(m.called).toEqual(['groq']);
  });

  it('openrouter is the last resort and still gets a single attempt', async () => {
    const m = mockFetch({
      groq: () => new Response('x', { status: 500 }),
      gemini: () => new Response('x', { status: 500 }),
      openrouter: () => openrouterOk(GOOD),
    });
    const res = await route(m.fetchFn);
    expect(res.provider).toBe('openrouter');
    expect(m.called).toEqual(['groq', 'gemini', 'openrouter']);
  });
});
