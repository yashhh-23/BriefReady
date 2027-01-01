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
        <div className="modal-header">
          <h2 id="privacy-title" className="modal-title">
            Privacy &amp; data handling
          </h2>
          <button
            type="button"
            className="modal-close-btn"
            aria-label="Close privacy dialog"
            onClick={() => setPrivacyModalOpen(false)}
          >
            ×
          </button>
        </div>
        <div className="modal-body">
          <p>
            <strong>Local only (default):</strong> Your client message stays inside this browser. No network
            requests, accounts, analytics, or cookies are used, and nothing is stored on this device unless you turn on
            saving below. Refreshing clears your draft.
          </p>
          <p>
            <strong>Save drafts on this device (opt-in, off by default):</strong> Only after you tick the box, your
            message, review decisions, edited wording and question order are stored in this browser&rsquo;s IndexedDB,
            about 750 ms after each change. Private notes, AI consent, AI suggestions and undo history are never stored.
            A saved draft is removed 24 hours after the last successful save, when you choose{' '}
            <em>Delete and start fresh</em>, when you untick the box, or when you start a new request. If deleting fails,
            BriefReady says so and the draft may still be on this device. Anyone who can open this browser profile can
            read a saved draft, so leave this off on a shared or public computer. Restoring always opens a local review
            and never sends anything to AI.
          </p>
          <p>
            <strong>AI-assisted (opt-in per review):</strong> Only after you click <em>Send for this review</em>, the
            frozen message text and project type are sent to BriefReady’s same-origin <code>/api/analyze</code> endpoint.
            Private notes, edits, approval history, and clipboard contents are never sent.
          </p>
          <p>
            The server tries <strong>Groq → Gemini → OpenRouter</strong> in order. Third-party providers handle data
            under their own retention policies. Remove passwords, personal IDs, or confidential details before sending.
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
