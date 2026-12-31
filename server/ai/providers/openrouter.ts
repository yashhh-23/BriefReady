import type { AdapterCallArgs } from './groq.js';
import { MAX_OUTPUT_TOKENS, parseRetryAfterMs, readBoundedText, type ProviderAttemptResult } from '../policy.js';
import { SYSTEM_PROMPT } from '../prompt.js';
import { STRICT_JSON_SCHEMA } from '../schema.js';

/**
 * OpenRouter structured JSON adapter with require_parameters: true, allow_fallbacks: false,
 * HTTP-200 error-envelope inspection, full body-read error boundary (A01), and full wall latency (A02).
 */
export async function callOpenRouter(args: AdapterCallArgs): Promise<ProviderAttemptResult> {
  const { config, userPrompt, signal, fetchFn, clock } = args;
  const started = clock();
  let headersMs = 0;

  try {
    const res = await fetchFn('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
        'X-Title': 'BriefReady',
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS,
        stream: false,
        provider: {
          require_parameters: true,
          allow_fallbacks: false,
        },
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
        provider: 'openrouter',
        failureKind: 'recoverable',
        reasonCode: 'OPENROUTER_RATE_LIMIT',
        retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 401 || res.status === 404) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'config',
        reasonCode: res.status === 401 ? 'OPENROUTER_AUTH_CONFIG' : 'OPENROUTER_MODEL_MISSING',
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 403 || res.status === 451) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'terminal_policy',
        reasonCode: 'OPENROUTER_POLICY_BLOCKED',
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (res.status === 408 || res.status >= 500) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'recoverable',
        reasonCode: `OPENROUTER_HTTP_${res.status}`,
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'config',
        reasonCode: `OPENROUTER_HTTP_${res.status}`,
        headersMs,
        latencyMs: Math.max(0, clock() - started),
      };
    }

    const bodyResult = await readBoundedText(res);
    const latencyMs = Math.max(0, clock() - started);
    if (bodyResult === null) {
      return { ok: false, provider: 'openrouter', failureKind: 'recoverable', reasonCode: 'OPENROUTER_RESPONSE_TOO_LARGE', headersMs, latencyMs };
    }

    const envelope = JSON.parse(bodyResult.text) as {
      error?: { code?: number; message?: string };
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string | null; refusal?: string | null };
      }>;
    };
    if (envelope.error) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: envelope.error.code === 403 ? 'terminal_policy' : 'recoverable',
        reasonCode: 'OPENROUTER_ENVELOPE_ERROR',
        headersMs,
        latencyMs,
        bytesRead: bodyResult.bytes,
      };
    }
    const choice = envelope.choices?.[0];
    if (!choice) {
      return { ok: false, provider: 'openrouter', failureKind: 'recoverable', reasonCode: 'OPENROUTER_EMPTY_CHOICES', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    if (choice.message?.refusal || choice.finish_reason === 'content_filter') {
      return { ok: false, provider: 'openrouter', failureKind: 'terminal_policy', reasonCode: 'OPENROUTER_REFUSAL', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    if (choice.finish_reason === 'length') {
      return { ok: false, provider: 'openrouter', failureKind: 'recoverable', reasonCode: 'OPENROUTER_TRUNCATED', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    const content = choice.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      return { ok: false, provider: 'openrouter', failureKind: 'recoverable', reasonCode: 'OPENROUTER_EMPTY_CONTENT', headersMs, latencyMs, bytesRead: bodyResult.bytes };
    }
    return { ok: true, provider: 'openrouter', rawText: content, headersMs, latencyMs, bytesRead: bodyResult.bytes };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'recoverable',
      reasonCode: isAbort ? 'OPENROUTER_TIMEOUT' : err instanceof SyntaxError ? 'OPENROUTER_INVALID_JSON' : 'OPENROUTER_NETWORK_ERROR',
      headersMs,
      latencyMs: Math.max(0, clock() - started),
    };
  }
}
