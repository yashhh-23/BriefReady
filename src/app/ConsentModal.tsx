import { useEffect, useRef } from 'react';
import { useReview } from './ReviewProvider';

export function ConsentModal() {
  const { consentModalOpen, setConsentModalOpen, requestAssistedRun, setPrivacyModalOpen, state, dispatch } =
    useReview();
  const sendBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (consentModalOpen) {
      sendBtnRef.current?.focus();
    }
  }, [consentModalOpen]);

  useEffect(() => {
    if (!consentModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConsentModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [consentModalOpen, setConsentModalOpen]);

  if (!consentModalOpen) return null;

  const handleKeepLocal = () => {
    setConsentModalOpen(false);
    dispatch({ type: 'SET_ANALYSIS_MODE', sessionId: state.sessionId, mode: 'local' });
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-title"
      data-testid="consent-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) setConsentModalOpen(false);
      }}
    >
      <div className="modal-card">
        <h2 id="consent-title" className="modal-title">
          Use AI assistance?
        </h2>
        <div className="modal-body">
          <p>
            Your message will go to BriefReady’s server, then to <strong>Groq</strong>. If Groq fails, we may try{' '}
            <strong>Gemini</strong>, then <strong>OpenRouter</strong> and its selected model provider.
          </p>
          <p>
            Each service may process the same message. Remove sensitive details before continuing.
          </p>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setConsentModalOpen(false);
              setPrivacyModalOpen(true);
            }}
          >
            Review data handling
          </button>
        </div>

        <div className="modal-actions">
          <button
            ref={sendBtnRef}
            type="button"
            className="btn btn-primary"
            onClick={requestAssistedRun}
            data-testid="consent-send-button"
          >
            Send for this review
          </button>
          <button
            type="button"
            className="btn"
            onClick={handleKeepLocal}
            data-testid="consent-keep-local-button"
          >
            Keep it local
          </button>
        </div>
      </div>
    </div>
  );
}
