import { describe, expect, it } from 'vitest';
import type { ServerAiConfig } from '../../../server/ai/config';
import { createInMemoryPolicy } from '../../../server/ai/policy';
import { routeHybridAnalysis } from '../../../server/ai/router';
import { HYBRID_SCHEMA_VERSION, type AnalyzeRequestPayload } from '../../../shared/analysis';

const samplePayload: AnalyzeRequestPayload = {
  requestId: 'req_test_1',
  profileId: 'website',
  profileVersion: '1.0.0',
  schemaVersion: HYBRID_SCHEMA_VERSION,
  assist: true,
  source: 'Build an equipment rental site. No payments at launch. Maybe add Razorpay later.',
};

function makeConfig(enabled: { groq?: boolean; gemini?: boolean; openrouter?: boolean } = { groq: true, gemini: true, openrouter: true }): ServerAiConfig {
  return {
    providers: {
      groq: { provider: 'groq', apiKey: enabled.groq ? 'gsk_test_fake' : '', model: 'openai/gpt-oss-20b', enabled: Boolean(enabled.groq) },
      gemini: { provider: 'gemini', apiKey: enabled.gemini ? 'gm_test_fake' : '', model: 'gemini-2.5-flash', enabled: Boolean(enabled.gemini) },
      openrouter: { provider: 'openrouter', apiKey: enabled.openrouter ? 'or_test_fake' : '', model: 'meta-llama/test', enabled: Boolean(enabled.openrouter) },
    },
    allowedOrigins: [],
    dailyRequestCap: 100,
  };
}

const VALID_EXTRACTION = JSON.stringify({
  candidates: [
    {
      field: 'feature',
      subject: 'payments',
      phase: 'launch',
      polarity: 'excluded',
      value: 'payments',
      segmentId: 0,
      quote: 'No payments at launch.',
      question: '',
    },
  ],
  gaps: [],
});

describe('Hybrid AI router (Groq -> Gemini -> OpenRouter)', () => {
  it('succeeds on Groq first with at most 1 call', async () => {
    const called: string[] = [];
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      called.push(url);
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: VALID_EXTRACTION } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn });
    expect(res.status).toBe('ok');
    expect(res.provider).toBe('groq');
    expect(res.candidates.length).toBe(1);
    expect(called.length).toBe(1);
    expect(called[0]).toContain('groq.com');
  });

  it('falls back Groq timeout -> Gemini OK', async () => {
    const called: string[] = [];
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      called.push(url);
      if (url.includes('groq.com')) {
        const err = new Error('Timed out');
        err.name = 'AbortError';
        throw err;
      }
      return new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: VALID_EXTRACTION }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn });
    expect(res.status).toBe('ok');
    expect(res.provider).toBe('gemini');
    expect(called.length).toBe(2);
    expect(called[0]).toContain('groq.com');
    expect(called[1]).toContain('googleapis.com');
  });

  it('falls back Groq 500 -> Gemini 429 -> OpenRouter OK', async () => {
    const called: string[] = [];
    const policy = createInMemoryPolicy(10);
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      called.push(url);
      if (url.includes('groq.com')) return new Response('err', { status: 500 });
      if (url.includes('googleapis.com')) {
        return new Response('rate limit', { status: 429, headers: { 'retry-after': '30' } });
      }
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: VALID_EXTRACTION } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn, policy });
    expect(res.status).toBe('ok');
    expect(res.provider).toBe('openrouter');
    expect(called.length).toBe(3);
    // Gemini should now be cooling down
    expect(policy.isCoolingDown('gemini', Date.now())).toBe(true);
  });

  it('stops immediately on provider refusal / policy block (never bypasses to next vendor)', async () => {
    const called: string[] = [];
    const fetchFn = (async (input: string | URL | Request) => {
      called.push(String(input));
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'content_filter', message: { content: null } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn });
    expect(res.status).toBe('policy_blocked');
    expect(res.provider).toBeNull();
    expect(called.length).toBe(1);
  });

  it('detects OpenRouter HTTP 200 error envelope safely', async () => {
    const fetchFn = (async () => {
      return new Response(JSON.stringify({ error: { code: 502, message: 'upstream failed' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, {
      config: makeConfig({ groq: false, gemini: false, openrouter: true }),
      fetchFn,
    });
    expect(res.status).toBe('unavailable');
    expect(res.diagnostics).toContain('OPENROUTER_ENVELOPE_ERROR');
  });

  it('returns unconfigured without calling network when all keys are missing', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, {
      config: makeConfig({ groq: false, gemini: false, openrouter: false }),
      fetchFn,
    });
    expect(res.status).toBe('unconfigured');
    expect(calls).toBe(0);
  });

  it('enforces app daily cap before making any vendor call', async () => {
    let calls = 0;
    const policy = createInMemoryPolicy(1);
    const fetchFn = (async () => {
      calls++;
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: VALID_EXTRACTION } }] }),
        { status: 200 },
      );
    }) as typeof fetch;

    const first = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn, policy });
    const second = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn, policy });
    expect(first.status).toBe('ok');
    expect(second.status).toBe('rate_limited');
    expect(calls).toBe(1);
  });

  it('A01: catches stalled/aborted response-body read and falls back to Gemini', async () => {
    const called: string[] = [];
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      called.push(url);
      if (url.includes('groq.com')) {
        // Headers arrive immediately, body stream throws AbortError!
        const stream = new ReadableStream({
          start(controller) {
            const err = new Error('Body stalled');
            err.name = 'AbortError';
            controller.error(err);
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: VALID_EXTRACTION }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn });
    expect(res.status).toBe('ok');
    expect(res.provider).toBe('gemini');
    expect(called.length).toBe(2);
    expect(res.diagnostics).toContain('GROQ_TIMEOUT');
  });

  it('A03: rejects malformed top-level envelope missing gaps or with unexpected keys', async () => {
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('groq.com')) {
        return new Response(
          JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } }] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: VALID_EXTRACTION }] } }],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const res = await routeHybridAnalysis(samplePayload, { config: makeConfig(), fetchFn });
    expect(res.status).toBe('ok');
    expect(res.provider).toBe('gemini');
    expect(res.diagnostics).toContain('GROQ_INVALID_ENVELOPE');
  });
});
