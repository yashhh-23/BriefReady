import { describe, expect, it } from 'vitest';
import { buildServerAttemptLog } from '../../../server/ai/metrics';
import { HYBRID_SCHEMA_VERSION } from '../../../shared/analysis';

describe('server attempt log', () => {
  it('contains only codes, counts and durations', () => {
    const log = buildServerAttemptLog(
      {
        requestId: 'req_secret_id',
        schemaVersion: HYBRID_SCHEMA_VERSION,
        status: 'ok',
        provider: 'gemini',
        candidates: [
          { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'secret value', segmentId: 0, quote: 'client words', question: 'q?' },
        ],
        gaps: [],
        diagnostics: ['GROQ_TIMEOUT', 'free text with client words'],
        partialCoverage: false,
      },
      1234.6,
    );
    expect(log).toEqual({
      event: 'ai_analyze',
      status: 'ok',
      provider: 'gemini',
      durationMs: 1235,
      fallbackUsed: true,
      candidateCount: 1,
      gapCount: 0,
      diagnostics: ['GROQ_TIMEOUT'],
    });
    const text = JSON.stringify(log);
    for (const secret of ['req_secret_id', 'secret value', 'client words', 'q?']) expect(text).not.toContain(secret);
  });
});
