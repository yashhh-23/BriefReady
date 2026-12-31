import type { AdapterCallArgs } from './groq';
import { MAX_OUTPUT_TOKENS, parseRetryAfterMs, readBoundedText, type ProviderAttemptResult } from '../policy';
import { SYSTEM_PROMPT } from '../prompt';
import { STRICT_JSON_SCHEMA } from '../schema';

/**
 * OpenRouter structured JSON adapter with require_parameters: true,
 * allow_fallbacks: false, and HTTP-200 error-envelope inspection.
 */
export async function callOpenRouter(args: AdapterCallArgs): Promise<ProviderAttemptResult> {
  const { config, userPrompt, signal, fetchFn, clock } = args;
  const started = clock();

  let res: Response;
  try {
    res = await fetchFn('https://openrouter.ai/api/v1/chat/completions', {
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
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'recoverable',
      reasonCode: isAbort ? 'OPENROUTER_TIMEOUT' : 'OPENROUTER_NETWORK_ERROR',
      latencyMs: Math.max(0, clock() - started),
    };
  }

  const latencyMs = Math.max(0, clock() - started);

  if (res.status === 429) {
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'recoverable',
      reasonCode: 'OPENROUTER_RATE_LIMIT',
      retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
      latencyMs,
    };
  }
  if (res.status === 401 || res.status === 404) {
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'config',
      reasonCode: res.status === 401 ? 'OPENROUTER_AUTH_CONFIG' : 'OPENROUTER_MODEL_MISSING',
      latencyMs,
    };
  }
  if (res.status === 403 || res.status === 451) {
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'terminal_policy',
      reasonCode: 'OPENROUTER_POLICY_BLOCKED',
      latencyMs,
    };
  }
  if (res.status === 408 || res.status >= 500) {
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'recoverable',
      reasonCode: `OPENROUTER_HTTP_${res.status}`,
      latencyMs,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'config',
      reasonCode: `OPENROUTER_HTTP_${res.status}`,
      latencyMs,
    };
  }

  const bodyText = await readBoundedText(res);
  if (bodyText === null) {
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'recoverable',
      reasonCode: 'OPENROUTER_RESPONSE_TOO_LARGE',
      latencyMs,
    };
  }

  try {
    const envelope = JSON.parse(bodyText) as {
      error?: { code?: number; message?: string };
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string | null; refusal?: string | null };
      }>;
    };
    // OpenRouter may return HTTP 200 with an error envelope!
    if (envelope.error) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: envelope.error.code === 403 ? 'terminal_policy' : 'recoverable',
        reasonCode: 'OPENROUTER_ENVELOPE_ERROR',
        latencyMs,
      };
    }
    const choice = envelope.choices?.[0];
    if (!choice) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'recoverable',
        reasonCode: 'OPENROUTER_EMPTY_CHOICES',
        latencyMs,
      };
    }
    if (choice.message?.refusal || choice.finish_reason === 'content_filter') {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'terminal_policy',
        reasonCode: 'OPENROUTER_REFUSAL',
        latencyMs,
      };
    }
    if (choice.finish_reason === 'length') {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'recoverable',
        reasonCode: 'OPENROUTER_TRUNCATED',
        latencyMs,
      };
    }
    const content = choice.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      return {
        ok: false,
        provider: 'openrouter',
        failureKind: 'recoverable',
        reasonCode: 'OPENROUTER_EMPTY_CONTENT',
        latencyMs,
      };
    }
    return { ok: true, provider: 'openrouter', rawText: content, latencyMs };
  } catch {
    return {
      ok: false,
      provider: 'openrouter',
      failureKind: 'recoverable',
      reasonCode: 'OPENROUTER_INVALID_JSON',
      latencyMs,
    };
  }
}
