import { useEffect, useRef } from 'react';
import { useReview } from './ReviewProvider';

export function ConsentModal() {
  const {
    consentModalOpen,
    setConsentModalOpen,
    requestAssistedRun,
    runAnalysis,
    setPrivacyModalOpen,
    state,
    dispatch,
  } = useReview();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const sendBtnRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (consentModalOpen) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      sendBtnRef.current?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current.focus();
      returnFocusRef.current = null;
    }
  }, [consentModalOpen]);

  // U02 fix: trap Tab/Shift+Tab inside dialog and support Escape.
  useEffect(() => {
    if (!consentModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setConsentModalOpen(false);
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        );
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [consentModalOpen, setConsentModalOpen]);

  if (!consentModalOpen) return null;

  // U04 fix: keep local AND run local review immediately so the user isn't left wondering why nothing happened.
  const handleKeepLocal = () => {
    setConsentModalOpen(false);
    dispatch({ type: 'SET_ANALYSIS_MODE', sessionId: state.sessionId, mode: 'local' });
    runAnalysis(state.draftSource, state.profileId, true);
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
      <div className="modal-card" ref={dialogRef}>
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
            Review locally instead
          </button>
        </div>
      </div>
    </div>
  );
}
