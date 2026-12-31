import { useEffect, useRef } from 'react';
import { useReview } from './ReviewProvider';

export function PrivacyModal() {
  const { privacyModalOpen, setPrivacyModalOpen } = useReview();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (privacyModalOpen) closeBtnRef.current?.focus();
  }, [privacyModalOpen]);

  useEffect(() => {
    if (!privacyModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPrivacyModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [privacyModalOpen, setPrivacyModalOpen]);

  if (!privacyModalOpen) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-title"
      data-testid="privacy-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) setPrivacyModalOpen(false);
      }}
    >
      <div className="modal-card">
        <h2 id="privacy-title" className="modal-title">
          Privacy &amp; data handling
        </h2>
        <div className="modal-body">
          <p>
            <strong>Local only (default):</strong> Your client message stays completely inside this browser tab.
            No network requests, accounts, analytics, cookies, or persistent storage are used. Refreshing clears your draft.
          </p>
          <p>
            <strong>AI-assisted (opt-in per review):</strong> Only after you click <em>Send for this review</em>, the
            frozen message text and project type are sent to BriefReady’s same-origin <code>/api/analyze</code> endpoint.
            Private notes, edits, approval history, and clipboard contents are never sent.
          </p>
          <p>
            The server tries <strong>Groq → Gemini → OpenRouter</strong> in order. Third-party providers handle data
            under their own retention policies — remove passwords, personal IDs, or confidential details before sending.
          </p>
          <p>
            <strong>Clipboard:</strong> Text is written to your system clipboard only when you click Copy.
          </p>
        </div>
        <div className="modal-actions">
          <button
            ref={closeBtnRef}
            type="button"
            className="btn btn-primary"
            onClick={() => setPrivacyModalOpen(false)}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
