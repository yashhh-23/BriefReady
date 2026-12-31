import type { ProviderName } from '../../shared/analysis';

/**
 * Timing and count metadata for assisted runs. Numbers and enums only: never message text, quotes,
 * notes, keys, request IDs or provider output. Kept in memory, newest 20, never persisted or sent.
 */
export interface AssistedRunMetric {
  /** Wall time from request to settled response, in milliseconds. */
  durationMs: number;
  /** Server response status (ok, partial, unavailable, ...). */
  status: string;
  provider: ProviderName | null;
  /** Time spent anchoring and reconciling claims in the browser. */
  validationMs: number;
  acceptedCount: number;
  rejectedCount: number;
  /** True when a provider after the first in the chain answered. */
  fallbackUsed: boolean;
}

const MAX_METRICS = 20;
let store: AssistedRunMetric[] = [];

export function recordAssistedMetric(metric: AssistedRunMetric): void {
  // Copy through an explicit allowlist so nothing else can ride along.
  store.push({
    durationMs: metric.durationMs,
    status: metric.status,
    provider: metric.provider,
    validationMs: metric.validationMs,
    acceptedCount: metric.acceptedCount,
    rejectedCount: metric.rejectedCount,
    fallbackUsed: metric.fallbackUsed,
  });
  if (store.length > MAX_METRICS) store = store.slice(store.length - MAX_METRICS);
}

export function getAssistedMetrics(): AssistedRunMetric[] {
  return store.map((m) => ({ ...m }));
}

export function clearAssistedMetrics(): void {
  store = [];
}
