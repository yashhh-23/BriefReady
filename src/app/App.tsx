import { useState } from 'react';
import { ConsentModal } from './ConsentModal';
import { PrivacyModal } from './PrivacyModal';
import { ReviewProvider, useReview } from './ReviewProvider';
import { DecisionsPane } from '../features/decisions/DecisionsPane';
import { IntakePane } from '../features/intake/IntakePane';
import { PreviewPane } from '../features/preview/PreviewPane';
import { SourcePane } from '../features/source/SourcePane';

function WorkspaceShell() {
  const { state, dispatch, setPrivacyModalOpen } = useReview();
  const [confirmClear, setConfirmClear] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const hasAnalysis = state.analyzedSource !== null;
  const projectTitle =
    state.analyzedProfileId === 'general'
      ? 'Project request'
      : state.analyzedSource?.toLowerCase().includes('café') || state.analyzedSource?.toLowerCase().includes('cafe')
        ? 'Café website'
        : 'Website request';

  const handleNewRequest = () => {
    if (state.hasWork) {
      setConfirmClear(true);
    } else {
      dispatch({ type: 'CLEAR' });
    }
  };

  const confirmReset = () => {
    dispatch({ type: 'CLEAR' });
    setConfirmClear(false);
    setMobileDetailOpen(false);
  };

  const stripText =
    state.view === 'request'
      ? { tag: '01 / Request', hint: 'Paste a real request or load the café example without signing in.' }
      : state.view === 'review'
        ? { tag: '02 / Evidence Review', hint: 'Select a row to see the exact words. Keep one decision expanded and tuck advanced actions into its menu.' }
        : { tag: '03 / Copy and Share', hint: 'Keep internal reasons, model names and evidence offsets out of the message sent to the client.' };

  return (
    <div className="app-shell">
      <a href="#main-workspace" className="skip-link">
        Skip to workspace
      </a>

      <header className="topbar">
        <div className="topbar-inner">
          <button
            type="button"
            className="brand-btn"
            onClick={() => dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'request' })}
          >
            <span className="brand-strokes" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            BriefReady
          </button>

          <nav className="step-tabs" aria-label="Workflow steps">
            <button
              type="button"
              className={`step-tab ${state.view === 'request' ? 'active' : ''}`}
              aria-current={state.view === 'request' ? 'page' : undefined}
              onClick={() => dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'request' })}
              data-testid="nav-request"
            >
              <span className="step-tab-num">01</span> Request
            </button>
            <button
              type="button"
              className={`step-tab ${state.view === 'review' ? 'active' : ''}`}
              aria-current={state.view === 'review' ? 'page' : undefined}
              disabled={!hasAnalysis}
              onClick={() => {
                setMobileDetailOpen(false);
                dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'review' });
              }}
              data-testid="nav-review"
            >
              <span className="step-tab-num">02</span> Review
            </button>
            <button
              type="button"
              className={`step-tab ${state.view === 'output' ? 'active' : ''}`}
              aria-current={state.view === 'output' ? 'page' : undefined}
              disabled={!hasAnalysis}
              onClick={() => dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'output' })}
              data-testid="nav-output"
            >
              <span className="step-tab-num">03</span> Output
            </button>
          </nav>

          <div className="topbar-right">
            {state.view === 'request' ? (
              <button
                type="button"
                className="link-btn link-btn-muted"
                onClick={() => setPrivacyModalOpen(true)}
                data-testid="privacy-button"
              >
                Privacy &amp; data
              </button>
            ) : (
              <>
                <span className="topbar-meta">Session draft</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleNewRequest}
                  data-testid="clear-button"
                >
                  New request
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="main-content" id="main-workspace">
        {confirmClear && (
          <div className="confirm-bar" role="alertdialog" aria-label="Confirm new request" data-testid="confirm-clear" style={{ marginBottom: 20 }}>
            <span>Start a new request and clear your current draft, notes, and decisions?</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={confirmReset}
                data-testid="confirm-clear-yes"
              >
                Yes, clear draft
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setConfirmClear(false)}
                data-testid="confirm-clear-cancel"
              >
                Keep working
              </button>
            </div>
          </div>
        )}

        {state.view === 'request' && <IntakePane />}

        {state.view === 'review' && (
          <div>
            <div className="review-header">
              <div className="review-title-row">
                <h1 className="page-heading" style={{ margin: 0 }}>
                  {projectTitle}
                </h1>
                <span className="review-meta">
                  {state.analyzedProfileId === 'general' ? 'General' : 'Website'} /{' '}
                  {state.analysisMode === 'assisted' &&
                  state.aiBanner.status !== 'fallback_local' &&
                  state.aiBanner.status !== 'unavailable' &&
                  state.aiBanner.status !== 'rate_limited' &&
                  state.aiBanner.status !== 'policy_blocked'
                    ? 'AI-assisted review'
                    : 'Local review'}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'output' })}
                data-testid="view-output-btn"
              >
                View draft &amp; reply
              </button>
            </div>

            {state.isStale && (
              <div className="banner banner-warning" role="status" data-testid="stale-banner" style={{ marginBottom: 20 }}>
                <span>
                  <strong>Source or project type changed.</strong> Previous outputs are blocked until you re-run review or cancel.
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => dispatch({ type: 'CANCEL_SOURCE_CHANGE', sessionId: state.sessionId })}
                  data-testid="cancel-source-change"
                >
                  Cancel change
                </button>
              </div>
            )}

            <div className={`review-grid ${mobileDetailOpen ? 'mobile-detail-open' : ''}`}>
              <SourcePane onCloseMobileDetail={() => setMobileDetailOpen(false)} />
              <DecisionsPane onOpenMobileSource={() => setMobileDetailOpen(true)} />
            </div>
          </div>
        )}

        {state.view === 'output' && <PreviewPane />}
      </main>

      <div className="bottom-strip">
        <div className="bottom-strip-inner">
          <span className="bottom-strip-tag">{stripText.tag}</span>
          <span>{stripText.hint}</span>
        </div>
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="live-announcer">
        {state.announcement}
      </div>

      <ConsentModal />
      <PrivacyModal />
    </div>
  );
}

export function App() {
  return (
    <ReviewProvider>
      <WorkspaceShell />
    </ReviewProvider>
  );
}
