import type { AdapterCallArgs } from './groq.js';
import { MAX_OUTPUT_TOKENS, parseRetryAfterMs, readBoundedText, type ProviderAttemptResult } from '../policy.js';
import { SYSTEM_PROMPT } from '../prompt.js';
import { GEMINI_RESPONSE_SCHEMA } from '../schema.js';

const POLICY_FINISH_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);

/**
 * Native Gemini structured JSON adapter using direct fetch.
 * A01 & A02 fix: wraps headers + body read + parse in error boundary and records full wall latency.
 */
export async function callGemini(args: AdapterCallArgs): Promise<ProviderAttemptResult> {
  const { config, userPrompt, signal, fetchFn, clock } = args;
  const started = clock();
  let headersMs = 0;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;

  try {
    const res = await fetchFn(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          responseMimeType: 'application/json',
          responseSchema: GEMINI_RESPONSE_SCHEMA,
        },
      }),
    });

    headersMs = Math.max(0, clock() - started);

    if (res.status === 429) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'recoverable',
        reasonCode: 'GEMINI_RATE_LIMIT',
        retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 401 || res.status === 404) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'config',
        reasonCode: res.status === 401 ? 'GEMINI_AUTH_CONFIG' : 'GEMINI_MODEL_MISSING',
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 403 || res.status === 451) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'terminal_policy',
        reasonCode: 'GEMINI_POLICY_BLOCKED',
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 408 || res.status >= 500) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'recoverable',
        reasonCode: `GEMINI_HTTP_${res.status}`,
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'config',
        reasonCode: `GEMINI_HTTP_${res.status}`,
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }

    const bodyResult = await readBoundedText(res);
    const latencyMs = Math.max(0, clock() - started);
    if (bodyResult === null) {
      return { ok: false, provider: 'gemini', failureKind: 'recoverable', reasonCode: 'GEMINI_RESPONSE_TOO_LARGE', headersMs, latencyMs };
    }

    const envelope = JSON.parse(bodyResult.text) as {
      error?: { status?: string };
      promptFeedback?: { blockReason?: string };
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    if (envelope.error) {
      return { ok: false, provider: 'gemini', failureKind: 'recoverable', reasonCode: 'GEMINI_ENVELOPE_ERROR', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    if (envelope.promptFeedback?.blockReason) {
      return { ok: false, provider: 'gemini', failureKind: 'terminal_policy', reasonCode: 'GEMINI_PROMPT_BLOCKED', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    const candidate = envelope.candidates?.[0];
    if (!candidate) {
      return { ok: false, provider: 'gemini', failureKind: 'recoverable', reasonCode: 'GEMINI_EMPTY_CANDIDATES', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    if (candidate.finishReason && POLICY_FINISH_REASONS.has(candidate.finishReason)) {
      return { ok: false, provider: 'gemini', failureKind: 'terminal_policy', reasonCode: `GEMINI_${candidate.finishReason}`, headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    if (candidate.finishReason === 'MAX_TOKENS') {
      return { ok: false, provider: 'gemini', failureKind: 'recoverable', reasonCode: 'GEMINI_TRUNCATED', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    const text = candidate.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (text.trim().length === 0) {
      return { ok: false, provider: 'gemini', failureKind: 'recoverable', reasonCode: 'GEMINI_EMPTY_CONTENT', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    return { ok: true, provider: 'gemini', rawText: text, headersMs, latencyMs, bytesRead: bodyResult.bytes };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'recoverable',
      reasonCode: isAbort ? 'GEMINI_TIMEOUT' : err instanceof SyntaxError ? 'GEMINI_INVALID_JSON' : 'GEMINI_NETWORK_ERROR',
      headersMs,
      latencyMs: Math.max(0, clock() - started),
    };
  }
}
