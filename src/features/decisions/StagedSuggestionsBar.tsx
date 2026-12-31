import { useReview } from '../../app/ReviewProvider';
import { describeSuggestionDiff } from '../../review/selectors';

export function StagedSuggestionsBar() {
  const { state, dispatch } = useReview();
  const { aiBanner, stagedSuggestions } = state;

  if (aiBanner.status === 'idle' && stagedSuggestions.length === 0) return null;

  return (
    <div style={{ marginBottom: 18 }}>
      {aiBanner.status === 'pending' && (
        <div className="banner banner-info" role="status" data-testid="ai-pending-banner">
          <span>{aiBanner.message}</span>
        </div>
      )}

      {(aiBanner.status === 'empty_ok' || (aiBanner.status === 'ready' && stagedSuggestions.length === 0)) && (
        <div className="banner banner-success" role="status" data-testid="ai-empty-ok-banner">
          <span>{aiBanner.message}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dispatch({ type: 'KEEP_LOCAL', sessionId: state.sessionId })}
          >
            Dismiss
          </button>
        </div>
      )}

      {aiBanner.status === 'unverifiable' && (
        <div className="banner banner-warning" role="status" data-testid="ai-unverifiable-banner">
          <span>
            <strong>No verified AI items.</strong> {aiBanner.message}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dispatch({ type: 'KEEP_LOCAL', sessionId: state.sessionId })}
          >
            Dismiss
          </button>
        </div>
      )}

      {(aiBanner.status === 'fallback_local' ||
        aiBanner.status === 'unavailable' ||
        aiBanner.status === 'rate_limited' ||
        aiBanner.status === 'policy_blocked') && (
        <div className="banner banner-warning" role="status" data-testid="ai-fallback-banner">
          <div>
            <strong>Local review is ready.</strong> {aiBanner.message}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dispatch({ type: 'KEEP_LOCAL', sessionId: state.sessionId })}
          >
            Dismiss
          </button>
        </div>
      )}

      {stagedSuggestions.length > 0 && (
        <div className="staged-ai-card" data-testid="staged-suggestions-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <div>
              <strong>
                {stagedSuggestions.length} AI {stagedSuggestions.length === 1 ? 'suggestion' : 'suggestions'} ready
              </strong>
              {aiBanner.provider && (
                <span style={{ color: 'var(--ink-muted)', fontSize: '0.84rem', marginLeft: 8 }}>
                  via {aiBanner.provider}
                </span>
              )}
            </div>
            <button
              type="button"
              className="link-btn link-btn-muted"
              onClick={() => dispatch({ type: 'KEEP_LOCAL', sessionId: state.sessionId })}
            >
              Keep local only
            </button>
          </div>

          {(aiBanner.partialCoverage || (aiBanner.rejectedCount ?? 0) > 0) && (
            <div className="banner banner-warning" role="status" data-testid="ai-coverage-warning" style={{ marginBottom: 8 }}>
              <span>
                <strong>Check coverage before applying.</strong>{' '}
                {aiBanner.partialCoverage && 'Partial coverage: the AI response was incomplete and some rows were skipped. '}
                {(aiBanner.rejectedCount ?? 0) > 0 &&
                  `${aiBanner.rejectedCount} unverifiable ${aiBanner.rejectedCount === 1 ? 'item was' : 'items were'} dropped because the quote did not support them. `}
                Items below may not cover the whole request.
              </span>
            </div>
          )}

          {stagedSuggestions.map((sug) => {
            const summary = describeSuggestionDiff(sug, state.byId);
            return (
              <div className="staged-ai-row" key={sug.id} data-testid={`suggestion-${sug.id}`}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div className="micro-label" style={{ color: 'var(--confirmed)', marginBottom: 2 }}>
                    {summary.badge}
                  </div>
                  <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>{summary.title}</div>
                  {sug.quote && (
                    <div style={{ fontFamily: 'var(--font-serif)', fontStyle: 'italic', fontSize: '0.88rem', color: 'var(--ink-soft)' }}>
                      “{sug.quote}”
                    </div>
                  )}
                  <div style={{ fontSize: '0.82rem', color: 'var(--ink-muted)' }}>{summary.detail}</div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      dispatch({ type: 'APPLY_SUGGESTION', sessionId: state.sessionId, suggestionId: sug.id })
                    }
                    data-testid={`apply-suggestion-${sug.id}`}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      dispatch({ type: 'DISMISS_SUGGESTION', sessionId: state.sessionId, suggestionId: sug.id })
                    }
                  >
                    Ignore
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
