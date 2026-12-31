import { useCallback, useEffect, useRef } from 'react';
import type { AnalysisClient } from '../adapters/analysisClient';
import type { Decision, ProfileId } from '../domain/types';
import { anchorProviderCandidates } from '../engine/hybrid/anchor';
import { reconcileHybridSuggestions } from '../engine/hybrid/reconcile';
import type { ReviewAction } from '../review/actions';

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
            message: response.diagnostics.includes('PROVIDERS_COOLING_DOWN')
              ? 'AI providers are temporarily rate limited. Try again in a minute. Keep reviewing locally below.'
              : 'AI assistance hit its temporary usage cap. Keep reviewing locally below.',
            reasonCode: response.diagnostics.includes('PROVIDERS_COOLING_DOWN') ? 'PROVIDERS_COOLING_DOWN' : 'RATE_LIMITED',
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

      const { anchored, rejected } = anchorProviderCandidates(args.source, args.revision, response.candidates);
      const suggestions = reconcileHybridSuggestions({
        existingDecisions: args.localDecisions,
        provider: response.provider,
        anchored,
        gaps: response.gaps,
        runId,
      });

      // H05 fix: distinguish empty success, partial results, and unverifiable/rejected-all responses!
      const allRejected = response.candidates.length > 0 && anchored.length === 0 && response.gaps.length === 0;
      const status = allRejected
        ? 'unverifiable'
        : suggestions.length === 0
          ? 'empty_ok'
          : 'ready';

      const parts: string[] = [];
      if (allRejected) {
        parts.push(
          `${response.provider} returned ${rejected.length} claim(s), but none could be verified against the client’s exact words.`,
        );
      } else if (suggestions.length === 0) {
        parts.push(`Checked by ${response.provider} — no extra changes proposed.`);
      } else {
        parts.push(`${suggestions.length} ${suggestions.length === 1 ? 'suggestion' : 'suggestions'} ready from ${response.provider}.`);
      }
      if (rejected.length > 0 && !allRejected) {
        parts.push(`${rejected.length} unverifiable item(s) dropped.`);
      }
      const partialCoverage = response.partialCoverage || response.status === 'partial';
      if (partialCoverage) {
        parts.push('Partial coverage: the AI response was incomplete and some rows were skipped.');
      }

      dispatch({
        type: 'AI_STAGED',
        sessionId: args.sessionId,
        runId,
        revision: args.revision,
        profileId: args.profileId,
        profileVersion: args.profileVersion,
        banner: {
          status,
          provider: response.provider,
          message: parts.join(' '),
          rejectedCount: rejected.length,
          partialCoverage,
        },
        suggestions,
      });
    },
    [cancelRun, client, dispatch],
  );

  return { startAssistedRun, cancelRun };
}
