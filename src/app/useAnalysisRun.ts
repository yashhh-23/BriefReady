import { useCallback, useEffect, useMemo } from 'react';
import type { AnalysisClient } from '../adapters/analysisClient';
import type { ReviewAction } from '../review/actions';
import { createAnalysisRunner, type AssistedRunArgs, type RunIdentity } from './analysisRunner';
import { recordAssistedMetric } from './assistedMetrics';

/**
 * React wrapper around the framework-free runner. The runner owns the AbortController, the synchronous
 * in-flight guard and the request identity checks; the hook only ties its lifetime to the component.
 */
export function useAnalysisRun(client: AnalysisClient, dispatch: React.Dispatch<ReviewAction>) {
  const runner = useMemo(
    () => createAnalysisRunner({ client, dispatch, onMetric: recordAssistedMetric }),
    [client, dispatch],
  );

  useEffect(() => () => runner.dispose(), [runner]);

  const startAssistedRun = useCallback((args: AssistedRunArgs) => runner.start(args).done, [runner]);
  const cancelRun = useCallback(() => runner.cancel(), [runner]);
  const cancelUnlessCurrent = useCallback((identity: RunIdentity) => runner.cancelUnlessCurrent(identity), [runner]);

  return { startAssistedRun, cancelRun, cancelUnlessCurrent };
}
