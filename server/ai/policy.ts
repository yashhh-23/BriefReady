import type { ProviderName } from '../../shared/analysis';

export const ORDERED_PROVIDERS: readonly ProviderName[] = ['groq', 'gemini', 'openrouter'];

export const PROVIDER_BUDGETS_MS: Record<ProviderName, number> = {
  groq: 4_000,
  gemini: 4_000,
  openrouter: 3_000,
};

export const HARD_SERVER_DEADLINE_MS = 12_000;
export const MIN_ATTEMPT_REMAINING_MS = 400;
export const MAX_PROVIDER_RESPONSE_BYTES = 128 * 1024;
export const MAX_OUTPUT_TOKENS = 1_200;

export type FailureKind =
  | 'recoverable'     // timeout, network, 408, vendor 429, 5xx, truncated/unparsable JSON
  | 'config'          // missing/bad key, retired model, adapter schema mismatch
  | 'terminal_policy' // refusal, moderation, blocked region, ambiguous permission denial
  | 'invalid_request';

export interface ProviderAttemptResult {
  ok: boolean;
  provider: ProviderName;
  rawText?: string;
  failureKind?: FailureKind;
  reasonCode?: string;
  retryAfterMs?: number;
  partial?: boolean;
  latencyMs: number;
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
 * Per-instance in-memory policy helper (optimization / defense-in-depth alongside edge WAF rate limits).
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
      const until = cooldownUntil.get(provider) ?? 0;
      return nowMs < until;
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

export async function readBoundedText(response: Response, maxBytes = MAX_PROVIDER_RESPONSE_BYTES): Promise<string | null> {
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const n = Number.parseInt(contentLength, 10);
    if (Number.isFinite(n) && n > maxBytes) return null;
  }
  const text = await response.text();
  if (text.length > maxBytes) return null;
  return text;
}
