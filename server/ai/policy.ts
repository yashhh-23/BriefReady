import type { ProviderName } from '../../shared/analysis.js';
import { PROVIDER_NAMES } from '../../shared/contracts.js';

export const ORDERED_PROVIDERS: readonly ProviderName[] = PROVIDER_NAMES;

const PROVIDER_BUDGETS_MS: Record<ProviderName, number> = {
  groq: 4_000,
  gemini: 4_000,
  openrouter: 3_000,
};

const HARD_SERVER_DEADLINE_MS = 12_000;
export const MIN_ATTEMPT_REMAINING_MS = 400;
const MAX_PROVIDER_RESPONSE_BYTES = 128 * 1024;
export const MAX_OUTPUT_TOKENS = 2_400;

type FailureKind =
  | 'recoverable'
  | 'config'
  | 'terminal_policy'
  | 'invalid_request';

export interface ProviderAttemptResult {
  ok: boolean;
  provider: ProviderName;
  rawText?: string;
  failureKind?: FailureKind;
  reasonCode?: string;
  retryAfterMs?: number;
  partial?: boolean;
  /** Time until HTTP response headers arrived (A02). */
  headersMs?: number;
  /** Total wall time including reading the full response body (A02). */
  latencyMs: number;
  bytesRead?: number;
}

export interface RouterPolicy {
  budgetsMs: Record<ProviderName, number>;
  hardDeadlineMs: number;
  dailyCap: number;
  isCoolingDown(provider: ProviderName, nowMs: number): boolean;
  recordCooldown(provider: ProviderName, nowMs: number, retryAfterMs?: number): void;
  consumeBudget(nowMs: number): boolean;
}

/**
 * KNOWN LIMITATION (P2-5): this policy keeps the daily request counter and provider cooldowns in
 * process memory only. On Vercel (or any multi-instance or serverless host) each function instance
 * has its own counters, they reset on cold start, and they are not shared across regions. The
 * effective cap is therefore up to `dailyCap` per warm instance, and a cooldown recorded by one
 * instance is invisible to the others. Treat this as defense in depth, not as a quota guarantee.
 * Enforce real rate limits and spend caps at the edge (Vercel WAF / rate limiting) and with
 * provider-side quotas. A shared store (for example Redis or Vercel KV) would be needed for exact
 * global limits; none is implemented here.
 */
export function createInMemoryPolicy(dailyCap = 200): RouterPolicy {
  const cooldownUntil = new Map<ProviderName, number>();
  let dayKey = '';
  let usedToday = 0;

  const ensureDay = (nowMs: number) => {
    const key = new Date(nowMs).toISOString().slice(0, 10);
    if (key !== dayKey) {
      dayKey = key;
      usedToday = 0;
    }
  };

  return {
    budgetsMs: { ...PROVIDER_BUDGETS_MS },
    hardDeadlineMs: HARD_SERVER_DEADLINE_MS,
    dailyCap,
    isCoolingDown(provider, nowMs) {
      return nowMs < (cooldownUntil.get(provider) ?? 0);
    },
    recordCooldown(provider, nowMs, retryAfterMs = 15_000) {
      const bounded = Math.max(1_000, Math.min(retryAfterMs, 120_000));
      cooldownUntil.set(provider, nowMs + bounded);
    },
    consumeBudget(nowMs) {
      ensureDay(nowMs);
      if (usedToday >= dailyCap) return false;
      usedToday += 1;
      return true;
    },
  };
}

export function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 15_000;
  const secs = Number.parseFloat(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.round(secs * 1_000), 120_000);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.max(1_000, Math.min(dateMs - Date.now(), 120_000));
  }
  return 15_000;
}

/**
 * Stream-read response body counting UTF-8 bytes (A05) and cancelling immediately
 * once maxBytes is exceeded — even when Content-Length is missing.
 */
export async function readBoundedText(
  response: Response,
  maxBytes = MAX_PROVIDER_RESPONSE_BYTES,
): Promise<{ text: string; bytes: number } | null> {
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const n = Number.parseInt(contentLength, 10);
    if (Number.isFinite(n) && n > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel errors
      }
      return null;
    }
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    const bytes = Buffer.byteLength(text, 'utf8');
    return bytes > maxBytes ? null : { text, bytes };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel errors
      }
      return null;
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    text: new TextDecoder('utf-8').decode(combined),
    bytes: total,
  };
}
