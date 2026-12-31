import { useEffect, useRef } from 'react';
import { useReview } from './ReviewProvider';

export function PrivacyModal() {
  const { privacyModalOpen, setPrivacyModalOpen } = useReview();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (privacyModalOpen) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      closeBtnRef.current?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current.focus();
      returnFocusRef.current = null;
    }
  }, [privacyModalOpen]);

  // U02 fix: trap Tab/Shift+Tab inside dialog (even with a single focusable button) and support Escape.
  useEffect(() => {
    if (!privacyModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPrivacyModalOpen(false);
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        );
        if (focusable.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (focusable.length === 1 || (e.shiftKey && document.activeElement === first)) {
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
      <div className="modal-card" ref={dialogRef}>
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
