import type { ProviderConfig } from '../config.js';
import { MAX_OUTPUT_TOKENS, parseRetryAfterMs, readBoundedText, type ProviderAttemptResult } from '../policy.js';
import { SYSTEM_PROMPT } from '../prompt.js';
import { STRICT_JSON_SCHEMA } from '../schema.js';

export interface AdapterCallArgs {
  config: ProviderConfig;
  userPrompt: string;
  signal: AbortSignal;
  fetchFn: typeof fetch;
  clock: () => number;
}

/**
 * Groq Chat Completions adapter with strict JSON Schema output.
 * A01 & A02 fix: wraps headers + body read + parse in error boundary and records full wall latency.
 */
export async function callGroq(args: AdapterCallArgs): Promise<ProviderAttemptResult> {
  const { config, userPrompt, signal, fetchFn, clock } = args;
  const started = clock();
  let headersMs = 0;

  try {
    const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        // Keep reasoning token usage compact on Groq gpt-oss models so structured JSON
        // completes well inside the 4s provider budget without hitting json_validate_failed.
        ...(/gpt-oss/i.test(config.model) ? { reasoning_effort: 'low' } : {}),
        stream: false,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'briefready_extraction',
            strict: true,
            schema: STRICT_JSON_SCHEMA,
          },
        },
      }),
    });

    headersMs = Math.max(0, clock() - started);

    if (res.status === 429) {
      return {
        ok: false,
        provider: 'groq',
        failureKind: 'recoverable',
        reasonCode: 'GROQ_RATE_LIMIT',
        retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 401 || res.status === 404) {
      return {
        ok: false,
        provider: 'groq',
        failureKind: 'config',
        reasonCode: res.status === 401 ? 'GROQ_AUTH_CONFIG' : 'GROQ_MODEL_MISSING',
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 403 || res.status === 451) {
      return {
        ok: false,
        provider: 'groq',
        failureKind: 'terminal_policy',
        reasonCode: 'GROQ_POLICY_BLOCKED',
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 408 || res.status >= 500) {
      return {
        ok: false,
        provider: 'groq',
        failureKind: 'recoverable',
        reasonCode: `GROQ_HTTP_${res.status}`,
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        provider: 'groq',
        failureKind: 'config',
        reasonCode: `GROQ_HTTP_${res.status}`,
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }

    const bodyResult = await readBoundedText(res);
    const latencyMs = Math.max(0, clock() - started);
    if (bodyResult === null) {
      return {
        ok: false,
        provider: 'groq',
        failureKind: 'recoverable',
        reasonCode: 'GROQ_RESPONSE_TOO_LARGE',
        headersMs,
        latencyMs,
      };
    }

    const envelope = JSON.parse(bodyResult.text) as {
      error?: { message?: string };
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string | null; refusal?: string | null };
      }>;
    };
    if (envelope.error) {
      return { ok: false, provider: 'groq', failureKind: 'recoverable', reasonCode: 'GROQ_ENVELOPE_ERROR', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    const choice = envelope.choices?.[0];
    if (!choice) {
      return { ok: false, provider: 'groq', failureKind: 'recoverable', reasonCode: 'GROQ_EMPTY_CHOICES', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    if (choice.message?.refusal || choice.finish_reason === 'content_filter') {
      return { ok: false, provider: 'groq', failureKind: 'terminal_policy', reasonCode: 'GROQ_REFUSAL', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    if (choice.finish_reason === 'length') {
      return { ok: false, provider: 'groq', failureKind: 'recoverable', reasonCode: 'GROQ_TRUNCATED', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    const content = choice.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      return { ok: false, provider: 'groq', failureKind: 'recoverable', reasonCode: 'GROQ_EMPTY_CONTENT', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    return { ok: true, provider: 'groq', rawText: content, headersMs, latencyMs, bytesRead: bodyResult.bytes };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      provider: 'groq',
      failureKind: 'recoverable',
      reasonCode: isAbort ? 'GROQ_TIMEOUT' : err instanceof SyntaxError ? 'GROQ_INVALID_JSON' : 'GROQ_NETWORK_ERROR',
      headersMs,
      latencyMs: Math.max(0, clock() - started),
    };
  }
}
