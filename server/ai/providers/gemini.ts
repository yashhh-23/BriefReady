import type { AdapterCallArgs } from './groq';
import { MAX_OUTPUT_TOKENS, parseRetryAfterMs, readBoundedText, type ProviderAttemptResult } from '../policy';
import { SYSTEM_PROMPT } from '../prompt';
import { GEMINI_RESPONSE_SCHEMA } from '../schema';

const POLICY_FINISH_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);

/**
 * Native Gemini structured JSON adapter using direct fetch (no hidden SDK retries).
 */
export async function callGemini(args: AdapterCallArgs): Promise<ProviderAttemptResult> {
  const { config, userPrompt, signal, fetchFn, clock } = args;
  const started = clock();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
      },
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
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'recoverable',
      reasonCode: isAbort ? 'GEMINI_TIMEOUT' : 'GEMINI_NETWORK_ERROR',
      latencyMs: Math.max(0, clock() - started),
    };
  }

  const latencyMs = Math.max(0, clock() - started);

  if (res.status === 429) {
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'recoverable',
      reasonCode: 'GEMINI_RATE_LIMIT',
      retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
      latencyMs,
    };
  }
  if (res.status === 401 || res.status === 404) {
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'config',
      reasonCode: res.status === 401 ? 'GEMINI_AUTH_CONFIG' : 'GEMINI_MODEL_MISSING',
      latencyMs,
    };
  }
  if (res.status === 403 || res.status === 451) {
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'terminal_policy',
      reasonCode: 'GEMINI_POLICY_BLOCKED',
      latencyMs,
    };
  }
  if (res.status === 408 || res.status >= 500) {
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'recoverable',
      reasonCode: `GEMINI_HTTP_${res.status}`,
      latencyMs,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'config',
      reasonCode: `GEMINI_HTTP_${res.status}`,
      latencyMs,
    };
  }

  const bodyText = await readBoundedText(res);
  if (bodyText === null) {
    return {
      ok: false,
      provider: 'gemini',
      failureKind: 'recoverable',
      reasonCode: 'GEMINI_RESPONSE_TOO_LARGE',
      latencyMs,
    };
  }

  try {
    const envelope = JSON.parse(bodyText) as {
      error?: { status?: string };
      promptFeedback?: { blockReason?: string };
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    if (envelope.error) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'recoverable',
        reasonCode: 'GEMINI_ENVELOPE_ERROR',
        latencyMs,
      };
    }
    if (envelope.promptFeedback?.blockReason) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'terminal_policy',
        reasonCode: 'GEMINI_PROMPT_BLOCKED',
        latencyMs,
      };
    }
    const candidate = envelope.candidates?.[0];
    if (!candidate) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'recoverable',
        reasonCode: 'GEMINI_EMPTY_CANDIDATES',
        latencyMs,
      };
    }
    if (candidate.finishReason && POLICY_FINISH_REASONS.has(candidate.finishReason)) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'terminal_policy',
        reasonCode: `GEMINI_${candidate.finishReason}`,
        latencyMs,
      };
    }
    if (candidate.finishReason === 'MAX_TOKENS') {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'recoverable',
        reasonCode: 'GEMINI_TRUNCATED',
        latencyMs,
      };
    }
    const text = candidate.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (text.trim().length === 0) {
      return {
        ok: false,
        provider: 'gemini',
        failureKind: 'recoverable',
        reasonCode: 'GEMINI_EMPTY_CONTENT',
        latencyMs,
      };
    }
    return { ok: true, provider: 'gemini', rawText: text, latencyMs };
  } catch {
    return { ok: false, provider: 'gemini', failureKind: 'recoverable', reasonCode: 'GEMINI_INVALID_JSON', latencyMs };
  }
}
