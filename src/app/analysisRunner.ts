import { fallbackWasUsed, type AnalyzeResponsePayload } from '../../shared/analysis';
import type { AnalysisClient } from '../adapters/analysisClient';
import type { Decision, ProfileId } from '../domain/types';
import { anchorProviderCandidates } from '../engine/hybrid/anchor';
import { reconcileHybridSuggestions } from '../engine/hybrid/reconcile';
import type { ReviewAction } from '../review/actions';
import { summarizeRejections } from '../review/aiReasons';
import type { AssistedRunMetric } from './assistedMetrics';

export interface AssistedRunArgs {
  sessionId: number;
  revision: number;
  profileId: ProfileId;
  profileVersion: string;
  /** The reviewer accepted the consent dialog for this send. Nothing is sent without it. */
  consented: true;
  source: string;
  localDecisions: readonly Decision[];
}

export interface RunIdentity {
  sessionId: number;
  revision: number;
  profileId: ProfileId | null;
  profileVersion: string | null;
}

interface ActiveRun extends RunIdentity {
  key: string;
  runId: string;
  controller: AbortController;
}

export interface AnalysisRunner {
  /**
   * Starts one assisted run. The in-flight guard is synchronous: a second call with the same session, revision,
   * profile id and version and consent returns `started: false` without any request. A call with a different
   * identity supersedes (aborts) the current run.
   */
  start(args: AssistedRunArgs): { started: boolean; done: Promise<void> };
  cancel(): void;
  /** Cancels the active run unless it belongs to exactly this review identity. */
  cancelUnlessCurrent(identity: RunIdentity): void;
  isRunning(): boolean;
  /** Same as cancel. Used on unmount. */
  dispose(): void;
}

export function createAnalysisRunner(deps: {
  client: AnalysisClient;
  dispatch: (action: ReviewAction) => void;
  now?: () => number;
  onMetric?: (metric: AssistedRunMetric) => void;
}): AnalysisRunner {
  const { client, dispatch } = deps;
  const now = deps.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  let current: ActiveRun | null = null;
  let counter = 0;

  const cancel = () => {
    if (current) {
      const run = current;
      current = null;
      run.controller.abort();
    }
  };

  /** Request identity check. Holds even when an abort arrives after the response was already read. */
  const owns = (run: ActiveRun) => current === run && !run.controller.signal.aborted;

  const emit = (metric: AssistedRunMetric) => deps.onMetric?.(metric);

  const settle = async (run: ActiveRun, args: AssistedRunArgs, startedAt: number): Promise<void> => {
    let response: AnalyzeResponsePayload;
    try {
      response = await client.analyzeAssisted({
        requestId: run.runId,
        profileId: args.profileId,
        profileVersion: args.profileVersion,
        source: args.source,
        signal: run.controller.signal,
      });
    } catch {
      if (!owns(run)) return;
      emit({
        durationMs: now() - startedAt,
        status: 'client_error',
        provider: null,
        validationMs: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        fallbackUsed: false,
      });
      dispatch({
        type: 'AI_FAILED',
        sessionId: args.sessionId,
        runId: run.runId,
        banner: {
          status: 'fallback_local',
          provider: null,
          message: 'AI assistance timed out or is unavailable. You can keep reviewing your results here.',
          reasonCode: 'CLIENT_ERROR',
        },
      });
      return;
    }

    // Identity check before anything is staged: a cancelled, superseded or replaced run is dropped here.
    if (!owns(run)) return;
    const durationMs = now() - startedAt;

    const failMetric = () =>
      emit({
        durationMs,
        status: response.status,
        provider: null,
        validationMs: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        fallbackUsed: false,
      });

    if (response.status === 'policy_blocked') {
      failMetric();
      dispatch({
        type: 'AI_FAILED',
        sessionId: args.sessionId,
        runId: run.runId,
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
      failMetric();
      const cooling = response.diagnostics.includes('PROVIDERS_COOLING_DOWN');
      dispatch({
        type: 'AI_FAILED',
        sessionId: args.sessionId,
        runId: run.runId,
        banner: {
          status: 'rate_limited',
          provider: null,
          message: cooling
            ? 'AI providers are temporarily rate limited. Try again in a minute. Keep reviewing locally below.'
            : 'AI assistance hit its temporary usage cap. Keep reviewing locally below.',
          reasonCode: cooling ? 'PROVIDERS_COOLING_DOWN' : 'RATE_LIMITED',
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
      failMetric();
      dispatch({
        type: 'AI_FAILED',
        sessionId: args.sessionId,
        runId: run.runId,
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

    const validationStart = now();
    const { anchored, rejected } = anchorProviderCandidates(args.source, args.revision, response.candidates);
    const suggestions = reconcileHybridSuggestions({
      existingDecisions: args.localDecisions,
      provider: response.provider,
      anchored,
      gaps: response.gaps,
      runId: run.runId,
    });
    const validationMs = now() - validationStart;

    emit({
      durationMs,
      status: response.status,
      provider: response.provider,
      validationMs,
      acceptedCount: anchored.length,
      rejectedCount: rejected.length,
      fallbackUsed: fallbackWasUsed(response),
    });

    // H05 fix: distinguish empty success, partial results, and unverifiable/rejected-all responses!
    const allRejected = response.candidates.length > 0 && anchored.length === 0 && response.gaps.length === 0;
    const status = allRejected ? 'unverifiable' : suggestions.length === 0 ? 'empty_ok' : 'ready';

    const parts: string[] = [];
    if (allRejected) {
      parts.push(
        `${response.provider} returned ${rejected.length} claim(s), but none could be verified against the client’s exact words.`,
      );
    } else if (suggestions.length === 0) {
      parts.push(`Checked by ${response.provider}. No extra changes proposed.`);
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
      runId: run.runId,
      revision: args.revision,
      profileId: args.profileId,
      profileVersion: args.profileVersion,
      banner: {
        status,
        provider: response.provider,
        message: parts.join(' '),
        rejectedCount: rejected.length,
        verifiedCount: anchored.length,
        rejectedReasons: summarizeRejections(rejected.map((r) => r.reasonCode)),
        partialCoverage,
      },
      suggestions,
    });
  };

  return {
    start(args) {
      if (!args.consented) return { started: false, done: Promise.resolve() };
      const key = [args.sessionId, args.revision, args.profileId, args.profileVersion, 'consented'].join('|');
      if (current && current.key === key) return { started: false, done: Promise.resolve() };

      cancel();
      const run: ActiveRun = {
        key,
        runId: `run_${args.sessionId}_${args.revision}_${++counter}`,
        sessionId: args.sessionId,
        revision: args.revision,
        profileId: args.profileId,
        profileVersion: args.profileVersion,
        controller: new AbortController(),
      };
      current = run;

      dispatch({ type: 'AI_REQUESTED', sessionId: args.sessionId, runId: run.runId });
      const startedAt = now();
      const done = settle(run, args, startedAt).finally(() => {
        // Release the guard only if this request still owns it.
        if (current === run) current = null;
      });
      return { started: true, done };
    },
    cancel,
    cancelUnlessCurrent(identity) {
      if (!current) return;
      if (
        current.sessionId !== identity.sessionId ||
        current.revision !== identity.revision ||
        current.profileId !== identity.profileId ||
        current.profileVersion !== identity.profileVersion
      ) {
        cancel();
      }
    },
    isRunning: () => current !== null,
    dispose: cancel,
  };
}
