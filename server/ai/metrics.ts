import type { AnalyzeResponsePayload } from '../../shared/analysis.js';

/**
 * Server-side timing record for one assisted request. Codes, counts and durations only: never source text,
 * quotes, request IDs, candidate or gap content, keys or provider bodies.
 */
export interface ServerAttemptLog {
  event: 'ai_analyze';
  status: AnalyzeResponsePayload['status'];
  provider: AnalyzeResponsePayload['provider'];
  durationMs: number;
  fallbackUsed: boolean;
  candidateCount: number;
  gapCount: number;
  diagnostics: string[];
}

const CODE_RE = /^[A-Z0-9_]{1,40}$/;

export function buildServerAttemptLog(result: AnalyzeResponsePayload, durationMs: number): ServerAttemptLog {
  return {
    event: 'ai_analyze',
    status: result.status,
    provider: result.provider,
    durationMs: Math.max(0, Math.round(durationMs)),
    fallbackUsed: result.provider !== null && result.provider !== 'groq',
    candidateCount: result.candidates.length,
    gapCount: result.gaps.length,
    // Only machine codes pass through; anything else is dropped.
    diagnostics: result.diagnostics.filter((d) => CODE_RE.test(d)).slice(0, 16),
  };
}
