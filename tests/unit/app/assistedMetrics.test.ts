import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAssistedMetrics,
  getAssistedMetrics,
  recordAssistedMetric,
  type AssistedRunMetric,
} from '../../../src/app/assistedMetrics';

const metric = (n: number): AssistedRunMetric => ({
  durationMs: n,
  status: 'ok',
  provider: 'groq',
  validationMs: 1,
  acceptedCount: 1,
  rejectedCount: 0,
  fallbackUsed: false,
});

describe('assisted metrics store', () => {
  beforeEach(() => clearAssistedMetrics());

  it('keeps only the most recent 20 entries, in memory', () => {
    for (let i = 1; i <= 25; i++) recordAssistedMetric(metric(i));
    const all = getAssistedMetrics();
    expect(all).toHaveLength(20);
    expect(all[0]!.durationMs).toBe(6);
    expect(all.at(-1)!.durationMs).toBe(25);
  });

  it('copies on read and on write', () => {
    const m = metric(1);
    recordAssistedMetric(m);
    m.durationMs = 999;
    const read = getAssistedMetrics();
    expect(read[0]!.durationMs).toBe(1);
    read.pop();
    expect(getAssistedMetrics()).toHaveLength(1);
  });

  it('drops any property outside the allowlist', () => {
    recordAssistedMetric({ ...metric(1), message: 'Build a site', quote: 'a map' } as unknown as AssistedRunMetric);
    expect(Object.keys(getAssistedMetrics()[0]!).sort()).toEqual([
      'acceptedCount',
      'durationMs',
      'fallbackUsed',
      'provider',
      'rejectedCount',
      'status',
      'validationMs',
    ]);
  });
});
