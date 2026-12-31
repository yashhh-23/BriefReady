import { useCallback, useEffect, useRef } from 'react';
import type { AnalysisClient } from '../adapters/analysisClient';
import type { Decision, ProfileId } from '../domain/types';
import { anchorProviderCandidates } from '../engine/hybrid/anchor';
import { reconcileHybridSuggestions } from '../engine/hybrid/reconcile';
import type { ReviewAction } from '../review/actions';

/**
 * Manages a single cancellable remote AI analysis run per consent click.
 * Never fires inside render effects; aborts cleanly on cancel, clear, source change, or unmount.
 */
export function useAnalysisRun(
  client: AnalysisClient,
  dispatch: React.Dispatch<ReviewAction>,
) {
  const controllerRef = useRef<AbortController | null>(null);
  const runCounterRef = useRef(0);

  const cancelRun = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelRun();
    };
  }, [cancelRun]);

  const startAssistedRun = useCallback(
    async (args: {
      sessionId: number;
      revision: number;
      profileId: ProfileId;
      profileVersion: string;
      source: string;
      localDecisions: readonly Decision[];
    }) => {
      cancelRun();
      const runId = `run_${args.sessionId}_${args.revision}_${++runCounterRef.current}`;
      const controller = new AbortController();
      controllerRef.current = controller;

      dispatch({
        type: 'AI_REQUESTED',
        sessionId: args.sessionId,
        runId,
      });

      const response = await client.analyzeAssisted({
        requestId: runId,
        profileId: args.profileId,
        profileVersion: args.profileVersion,
        source: args.source,
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        return;
      }
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }

      if (response.status === 'policy_blocked') {
        dispatch({
          type: 'AI_FAILED',
          sessionId: args.sessionId,
          runId,
          banner: {
            status: 'policy_blocked',
            provider: null,
            message: 'AI assistance was blocked by provider policy. Your local review is ready below.',
            reasonCode: response.diagnostics[0] ?? 'POLICY_BLOCKED',
          },
        });
        return;
      }

      if (response.status === 'rate_limited') {
        dispatch({
          type: 'AI_FAILED',
          sessionId: args.sessionId,
          runId,
          banner: {
            status: 'rate_limited',
            provider: null,
            message: 'AI assistance hit its temporary usage cap. Keep reviewing locally below.',
            reasonCode: 'RATE_LIMITED',
          },
        });
        return;
      }

      if (
        response.status === 'unavailable' ||
        response.status === 'unconfigured' ||
        response.status === 'invalid_request' ||
        !response.provider
      ) {
        dispatch({
          type: 'AI_FAILED',
          sessionId: args.sessionId,
          runId,
          banner: {
            status: 'fallback_local',
            provider: null,
            message:
              response.status === 'unconfigured'
                ? 'AI assistance is not configured on this server. You can keep reviewing locally.'
                : 'AI assistance timed out or is unavailable. You can keep reviewing your results here.',
            reasonCode: response.diagnostics[0] ?? response.status.toUpperCase(),
          },
        });
        return;
      }

      const { anchored } = anchorProviderCandidates(args.source, args.revision, response.candidates);
      const suggestions = reconcileHybridSuggestions({
        existingDecisions: args.localDecisions,
        provider: response.provider,
        anchored,
        gaps: response.gaps,
        runId,
      });

      dispatch({
        type: 'AI_STAGED',
        sessionId: args.sessionId,
        runId,
        revision: args.revision,
        profileId: args.profileId,
        profileVersion: args.profileVersion,
        banner: {
          status: 'ready',
          provider: response.provider,
          message:
            suggestions.length > 0
              ? `${suggestions.length} ${suggestions.length === 1 ? 'suggestion' : 'suggestions'} ready from ${response.provider}.`
              : `Reviewed by ${response.provider} — no extra changes proposed.`,
        },
        suggestions,
      });
    },
    [cancelRun, client, dispatch],
  );

  return { startAssistedRun, cancelRun };
}
