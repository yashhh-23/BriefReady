import {
  AnalyzeResponseSchema,
  HYBRID_SCHEMA_VERSION,
  type AnalyzeRequestPayload,
  type AnalyzeResponsePayload,
} from '../../shared/analysis';
import type { ProfileId } from '../domain/types';

export const CLIENT_AI_DEADLINE_MS = 14_000;

export interface AnalysisClient {
  analyzeAssisted(args: {
    requestId: string;
    profileId: ProfileId;
    profileVersion: string;
    source: string;
    signal: AbortSignal;
  }): Promise<AnalyzeResponsePayload>;
}

/**
 * Same-origin browser client for POST /api/analyze.
 * Sends ONLY the immutable source text, profile ID/version, opaque requestId, and explicit assist: true.
 * Never sends private notes, edits, approval history, clipboard data, or secrets.
 */
export function createAnalysisClient(): AnalysisClient {
  return {
    async analyzeAssisted({ requestId, profileId, profileVersion, source, signal }) {
      const payload: AnalyzeRequestPayload = {
        requestId,
        profileId,
        profileVersion,
        schemaVersion: HYBRID_SCHEMA_VERSION,
        assist: true,
        source,
      };

      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), CLIENT_AI_DEADLINE_MS);
      const onOuterAbort = () => timeoutController.abort();
      signal.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: timeoutController.signal,
          credentials: 'same-origin',
        });

        const text = await res.text();
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          return {
            requestId,
            schemaVersion: HYBRID_SCHEMA_VERSION,
            status: 'unavailable',
            provider: null,
            candidates: [],
            gaps: [],
            diagnostics: ['INVALID_SERVER_RESPONSE'],
            partialCoverage: false,
          };
        }

        const parsed = AnalyzeResponseSchema.safeParse(json);
        if (!parsed.success) {
          return {
            requestId,
            schemaVersion: HYBRID_SCHEMA_VERSION,
            status: 'unavailable',
            provider: null,
            candidates: [],
            gaps: [],
            diagnostics: ['RESPONSE_SCHEMA_MISMATCH'],
            partialCoverage: false,
          };
        }

        // H01 fix: reject mismatched requestId before any result can be staged.
        if (parsed.data.requestId !== requestId) {
          return {
            requestId,
            schemaVersion: HYBRID_SCHEMA_VERSION,
            status: 'unavailable',
            provider: null,
            candidates: [],
            gaps: [],
            diagnostics: ['REQUEST_ID_MISMATCH'],
            partialCoverage: false,
          };
        }

        return parsed.data;
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        return {
          requestId,
          schemaVersion: HYBRID_SCHEMA_VERSION,
          status: 'unavailable',
          provider: null,
          candidates: [],
          gaps: [],
          diagnostics: [isAbort ? 'CLIENT_TIMEOUT_OR_ABORT' : 'NETWORK_UNAVAILABLE'],
          partialCoverage: false,
        };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onOuterAbort);
      }
    },
  };
}
