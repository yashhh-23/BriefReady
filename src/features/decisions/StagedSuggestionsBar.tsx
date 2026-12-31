import { useReview } from '../../app/ReviewProvider';
import { describeRejectionReason } from '../../review/aiReasons';
import { describeSuggestionDiff } from '../../review/selectors';

export function StagedSuggestionsBar() {
  const { state, dispatch, jumpToSource } = useReview();
  const { aiBanner, stagedSuggestions } = state;

  if (aiBanner.status === 'idle' && stagedSuggestions.length === 0) return null;

  const verified = aiBanner.verifiedCount ?? 0;
  const rejected = aiBanner.rejectedCount ?? 0;
  const showEvidenceCounts = aiBanner.provider !== null && (verified > 0 || rejected > 0);
  const evidenceSummary = showEvidenceCounts ? (
    <div className="ai-evidence-summary" data-testid="ai-evidence-summary" style={{ marginTop: 6, fontSize: '0.88rem' }}>
      <div>
        <strong data-testid="ai-verified-count">{verified} verified</strong>
        {' · '}
        <strong data-testid="ai-rejected-count">{rejected} rejected</strong>
        {rejected > 0 && ' and kept out of your brief.'}
      </div>
      {rejected > 0 && (
        <>
          <ul data-testid="ai-rejected-reasons" style={{ margin: '4px 0 4px 18px', padding: 0 }}>
            {(aiBanner.rejectedReasons ?? []).map((r) => (
              <li key={r.code}>
                {r.count} × {describeRejectionReason(r.code)}
              </li>
            ))}
          </ul>
          <div style={{ color: 'var(--ink-muted)' }}>
            Only wording that matches the request can be applied. If something was missed, find it in the request and tag it
            yourself.{' '}
            <button type="button" className="link-btn" onClick={jumpToSource} data-testid="ai-view-source">
              View source
            </button>
          </div>
        </>
      )}
    </div>
  ) : null;

  return (
    <div style={{ marginBottom: 18 }}>
      {aiBanner.status === 'pending' && (
        <div className="banner banner-info" role="status" data-testid="ai-pending-banner">
          <span>{aiBanner.message}</span>
        </div>
      )}

      {(aiBanner.status === 'empty_ok' || (aiBanner.status === 'ready' && stagedSuggestions.length === 0)) && (
        <div className="banner banner-success" role="status" data-testid="ai-empty-ok-banner">
          <div>
            <span>{aiBanner.message}</span>
            {evidenceSummary}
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

      {aiBanner.status === 'unverifiable' && (
        <div className="banner banner-warning" role="status" data-testid="ai-unverifiable-banner">
          <div>
            <strong>No verified AI items.</strong> {aiBanner.message}
            {evidenceSummary}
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

          {(aiBanner.partialCoverage || rejected > 0) && (
            <div className="banner banner-warning" role="status" data-testid="ai-coverage-warning" style={{ marginBottom: 8 }}>
              <div>
                <strong>Check coverage before applying.</strong>{' '}
                {aiBanner.partialCoverage && 'Partial coverage: the AI response was incomplete and some rows were skipped. '}
                Items below may not cover the whole request.
                {evidenceSummary}
              </div>
            </div>
          )}
          {!(aiBanner.partialCoverage || rejected > 0) && evidenceSummary}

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
