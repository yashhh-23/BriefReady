import { useEffect, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import { countCodePoints, validateSourceInput } from '../../domain/evidence';
import { MAX_SOURCE_CODE_POINTS, type ProfileId } from '../../domain/types';
import { UndoReviewBar, ResetImpact } from './UndoReviewBar';
import { getProfileVersion, PROFILE_REGISTRY, SAMPLE_PROFILE_ID } from '../../profiles/registry';

const SAMPLE_CAFE_REQUEST =
  'Build a one-page site for our café with a menu and a map. We’ll send the photos. Make it modern and launch ASAP. No online ordering at launch.';

export function IntakePane() {
  const { state, dispatch, runAnalysis, setConsentModalOpen } = useReview();
  const [confirmReplace, setConfirmReplace] = useState(false);

  useEffect(() => {
    setConfirmReplace(false);
  }, [state.sessionId]);

  const codePoints = countCodePoints(state.draftSource);
  const isOverLimit = codePoints > MAX_SOURCE_CODE_POINTS;

  const applySample = () => {
    dispatch({ type: 'SET_DRAFT_SOURCE', sessionId: state.sessionId, value: SAMPLE_CAFE_REQUEST });
    const sampleVersion = getProfileVersion(SAMPLE_PROFILE_ID);
    dispatch({
      type: 'SET_PROFILE',
      sessionId: state.sessionId,
      profileId: SAMPLE_PROFILE_ID,
      ...(sampleVersion ? { profileVersion: sampleVersion } : {}),
    });
    setConfirmReplace(false);
  };

  const handleSampleClick = () => {
    if (state.draftSource.trim().length > 0 && state.draftSource !== SAMPLE_CAFE_REQUEST) {
      setConfirmReplace(true);
      return;
    }
    applySample();
  };

  const handleSubmit = () => {
    const validation = validateSourceInput(state.draftSource);
    if (!validation.ok) {
      dispatch({
        type: 'SET_ERROR',
        sessionId: state.sessionId,
        message: validation.message ?? 'Invalid source text.',
        code: validation.errorCode ?? 'VALIDATION_ERROR',
      });
      return;
    }

    if (state.analysisMode === 'assisted') {
      // Explicit consent required for every remote AI submission.
      setConsentModalOpen(true);
      return;
    }

    runAnalysis(state.draftSource, state.profileId, true);
  };

  return (
    <section className="request-shell" aria-labelledby="request-heading" id="intake">
      <h1 id="request-heading" className="page-heading">
        What did the client ask for?
      </h1>
      <p className="page-subtitle">
        Paste one email or chat message. You’ll be able to check every suggestion against the original.
      </p>

      <div className="card request-card">
        <div className="request-card-head">
          <label htmlFor="source-input" className="micro-label">
            Client message
          </label>
          <button
            type="button"
            className="link-btn"
            onClick={handleSampleClick}
            data-testid="sample-button"
          >
            Use café example
          </button>
        </div>

        <textarea
          id="source-input"
          data-testid="source-input"
          className="request-textarea"
          value={state.draftSource}
          onChange={(e) =>
            dispatch({ type: 'SET_DRAFT_SOURCE', sessionId: state.sessionId, value: e.target.value })
          }
          placeholder="Build a one-page site for our café with a menu and a map…"
          aria-describedby="source-counter mode-disclosure"
          aria-invalid={state.error !== null || isOverLimit}
        />

        <div className="request-card-foot">
          <div className="profile-picker">
            <label htmlFor="profile-select">Project type</label>
            <select
              id="profile-select"
              data-testid="profile-select"
              className="profile-select"
              value={state.profileId}
              onChange={(e) =>
                dispatch({
                  type: 'SET_PROFILE',
                  sessionId: state.sessionId,
                  profileId: e.target.value as ProfileId,
                })
              }
            >
              {PROFILE_REGISTRY.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </div>

          <span
            id="source-counter"
            data-testid="source-counter"
            className={`counter-text ${isOverLimit ? 'over-limit' : ''}`}
          >
            {codePoints.toLocaleString('en-US')} / {MAX_SOURCE_CODE_POINTS.toLocaleString('en-US')}
          </span>
        </div>
      </div>

      {confirmReplace && (
        <div className="confirm-bar" role="alertdialog" aria-label="Replace draft with example">
          <span>Replace your current message with the café example?</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm btn-danger" onClick={applySample}>
              Replace
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setConfirmReplace(false)}>
              Keep mine
            </button>
          </div>
        </div>
      )}

      {state.suggestedProfile && state.suggestedProfile !== state.profileId && (
        <div className="banner banner-info" role="status" data-testid="profile-suggestion-banner">
          <span>
            This message looks like a{' '}
            <strong>{state.suggestedProfile === 'general' ? 'General project' : 'Website'}</strong> request.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => runAnalysis(state.draftSource, state.suggestedProfile!, true)}
          >
            Switch &amp; re-review
          </button>
        </div>
      )}

      {state.error && (
        <div className="banner banner-error" role="alert" data-testid="intake-error">
          <span>{state.error}</span>
          {state.lastErrorCode === 'ANALYSIS_ERROR' && (
            <button type="button" className="btn btn-sm" onClick={handleSubmit}>
              Retry
            </button>
          )}
        </div>
      )}

      {state.isStale && (
        <div className="banner banner-warning" role="status" data-testid="stale-banner">
          <span>
            <strong>Source or project type changed.</strong> Previous outputs are blocked until you review again or cancel.
            <ResetImpact />
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => dispatch({ type: 'CANCEL_SOURCE_CHANGE', sessionId: state.sessionId })}
              data-testid="cancel-source-change"
            >
              Cancel change
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={handleSubmit}
              data-testid="rerun-review-banner"
            >
              Re-run review
            </button>
          </div>
        </div>
      )}

      <UndoReviewBar />

      <div className="request-actions">
        <div className="segmented" role="radiogroup" aria-label="Analysis mode">
          <button
            type="button"
            role="radio"
            aria-checked={state.analysisMode === 'local'}
            className={`segmented-btn ${state.analysisMode === 'local' ? 'active' : ''}`}
            onClick={() => dispatch({ type: 'SET_ANALYSIS_MODE', sessionId: state.sessionId, mode: 'local' })}
            data-testid="mode-local"
          >
            Local only
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={state.analysisMode === 'assisted'}
            className={`segmented-btn ${state.analysisMode === 'assisted' ? 'active' : ''}`}
            onClick={() => dispatch({ type: 'SET_ANALYSIS_MODE', sessionId: state.sessionId, mode: 'assisted' })}
            data-testid="mode-assisted"
          >
            AI-assisted
          </button>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={handleSubmit}
          data-testid="analyze-button"
          style={{ minWidth: 170 }}
        >
          {state.analyzedSource !== null && state.isStale ? 'Re-run review' : 'Review request'}
        </button>
      </div>

      <p id="mode-disclosure" className="mode-disclosure" data-testid="mode-disclosure">
        {state.analysisMode === 'local'
          ? 'This review stays in your browser. Refreshing the page clears your draft unless you turned on saving drafts on this device.'
          : 'Your message will go to Groq. If needed, we may also send it to Gemini, then OpenRouter and its selected provider. You will be asked to confirm before sending.'}
      </p>
    </section>
  );
}
