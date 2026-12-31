import { useEffect, useRef, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import type { OutputMode } from '../../domain/types';
import { formatOutput } from '../../outputs/format';
import { deriveQuestions } from '../../outputs/questions';
import { selectDecisionCounts, selectPendingFields } from '../../review/selectors';
import { QuestionsEditor } from '../editor/QuestionsEditor';

const OUTPUT_MODES: Array<{ id: OutputMode; label: string; copyLabel: string; heading: string }> = [
  { id: 'questions', label: 'Client questions', copyLabel: 'Copy questions', heading: 'Client questions' },
  { id: 'brief', label: 'Project brief', copyLabel: 'Copy brief', heading: 'Project brief' },
  { id: 'checklist', label: 'Deliverables', copyLabel: 'Copy deliverables', heading: 'Deliverables' },
  { id: 'combined', label: 'Brief + questions', copyLabel: 'Copy brief & questions', heading: 'Brief + questions' },
];

export function PreviewPane() {
  const { state, dispatch, clipboard } = useReview();
  const [copying, setCopying] = useState(false);
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<{ kind: 'success' | 'fallback'; message: string } | null>(null);

  // P0 fix #4: generation ref invalidates any delayed clipboard write on output, mode,
  // session, revision, profile, or staleness change.
  const copyGenerationRef = useRef(0);
  const fallbackRef = useRef<HTMLTextAreaElement | null>(null);

  const formatted = formatOutput(state, state.outputMode);
  const counts = selectDecisionCounts(state);
  const pendingFields = state.analyzedSource !== null ? selectPendingFields(state) : [];
  const seenQ = new Set<string>();
  const questions = deriveQuestions(state)
    .map((q) => ({ ...q, text: q.text.trim() }))
    .filter((q) => {
      if (q.text.length === 0) return false;
      const key = q.text.toLowerCase();
      if (seenQ.has(key)) return false;
      seenQ.add(key);
      return true;
    });
  const activeMeta = OUTPUT_MODES.find((m) => m.id === state.outputMode) ?? OUTPUT_MODES[0]!;

  useEffect(() => {
    copyGenerationRef.current += 1;
    setCopying(false);
    setCopyStatus(null);
  }, [
    formatted.text,
    state.outputMode,
    state.sessionId,
    state.revision,
    state.isStale,
    state.analyzedProfileId,
  ]);

  useEffect(() => {
    if (copyStatus?.kind === 'fallback' && fallbackRef.current) {
      fallbackRef.current.focus();
      fallbackRef.current.select();
    }
  }, [copyStatus]);

  const handleCopy = async () => {
    if (!formatted.canCopy || copying) return;
    const opGen = ++copyGenerationRef.current;
    setCopying(true);
    setCopyStatus(null);

    const res = await clipboard.writeText(formatted.text);

    // Only the still-current generation may clear busy status or announce success.
    if (opGen !== copyGenerationRef.current) {
      return;
    }

    setCopying(false);
    if (res.ok) {
      const msg = 'Copied exact preview text to clipboard.';
      setCopyStatus({ kind: 'success', message: msg });
      dispatch({ type: 'ANNOUNCE', sessionId: state.sessionId, message: msg });
    } else {
      const msg =
        res.message ??
        'Clipboard access was denied. Select and copy the plain text box below (Ctrl+C / Cmd+C).';
      setCopyStatus({ kind: 'fallback', message: msg });
      dispatch({ type: 'ANNOUNCE', sessionId: state.sessionId, message: msg });
    }
  };

  const countSummary =
    state.outputMode === 'questions'
      ? `${questions.length} ${questions.length === 1 ? 'question' : 'questions'}`
      : state.outputMode === 'checklist'
        ? `${counts.checklistCount} ${counts.checklistCount === 1 ? 'task' : 'tasks'}`
        : `${counts.accepted} reviewed / ${counts.openUnresolved} open`;

  return (
    <section aria-labelledby="output-heading" id="preview-pane">
      <h1 id="output-heading" className="page-heading">
        Ready to send
      </h1>
      <p className="page-subtitle">Choose an output and check the wording before you copy.</p>

      <div className="output-grid">
        <nav className="output-sidebar" aria-label="Output format">
          {OUTPUT_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`output-mode-btn ${state.outputMode === m.id ? 'active' : ''}`}
              aria-current={state.outputMode === m.id ? 'true' : undefined}
              onClick={() => dispatch({ type: 'SET_OUTPUT_MODE', sessionId: state.sessionId, mode: m.id })}
              data-testid={`output-mode-${m.id}`}
            >
              {m.label}
            </button>
          ))}

          <div className="output-sidebar-stats">
            <span>{counts.openUnresolved} open decisions</span>
            <span>{counts.accepted} reviewed findings</span>
          </div>

          <button
            type="button"
            className="link-btn"
            style={{ textAlign: 'left', marginTop: 14 }}
            onClick={() => dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'review' })}
            data-testid="back-to-review-btn"
          >
            Back to review
          </button>
        </nav>

        <div className="card output-card">
          <div className="output-card-head">
            <span className="micro-label">{activeMeta.heading}</span>
            {state.outputMode === 'questions' && state.analyzedSource !== null && (
              <button
                type="button"
                className="link-btn"
                onClick={() => setEditDrawerOpen((v) => !v)}
                data-testid="edit-reorder-toggle"
              >
                {editDrawerOpen ? 'Done editing' : 'Edit & reorder'}
              </button>
            )}
          </div>

          {!formatted.canCopy ? (
            <div className="banner banner-warning" role="status" data-testid="copy-blocked-reason" style={{ marginTop: 20 }}>
              <span>{formatted.blockReason}</span>
            </div>
          ) : state.outputMode === 'questions' ? (
            // U01 fix: include the exact "Questions for the client" heading that gets copied to clipboard!
            <div data-testid="output-preview" aria-label="Formatted client questions">
              <div style={{ fontWeight: 700, fontSize: '0.96rem', margin: '18px 0 6px', color: 'var(--ink)' }}>
                Questions for the client
              </div>
              <ol className="output-serif-list" style={{ marginTop: 8 }}>
                {questions.map((q) => (
                  <li key={q.decisionId}>{q.text}</li>
                ))}
              </ol>
            </div>
          ) : (
            <pre className="output-plain-pre" data-testid="output-preview" aria-label="Formatted plain-text preview">
              {formatted.text}
            </pre>
          )}

          {editDrawerOpen && state.outputMode === 'questions' && state.analyzedSource !== null && (
            <QuestionsEditor />
          )}

          {pendingFields.length > 0 && state.analyzedSource !== null && !state.isStale && (
            <p style={{ fontSize: '0.84rem', color: 'var(--ink-muted)', margin: '0 0 14px' }} data-testid="pending-fields-note">
              <strong>Still pending ({counts.pending}):</strong> {pendingFields.slice(0, 6).join(', ')}
              {pendingFields.length > 6 ? ` +${pendingFields.length - 6} more` : ''}
            </p>
          )}

          <div className="output-card-foot">
            <span style={{ fontSize: '0.88rem', color: 'var(--ink-muted)' }}>
              Plain text / {countSummary}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!formatted.canCopy || copying}
              onClick={handleCopy}
              data-testid="copy-button"
            >
              {copying ? 'Copying…' : activeMeta.copyLabel}
            </button>
          </div>

          {copyStatus?.kind === 'success' && (
            <div className="banner banner-success" role="status" data-testid="copy-success">
              {copyStatus.message}
            </div>
          )}

          {copyStatus?.kind === 'fallback' && (
            <div className="banner banner-warning" role="alert" style={{ display: 'block' }} data-testid="copy-fallback">
              <div>
                <strong>Manual copy fallback:</strong> {copyStatus.message}
              </div>
              <label htmlFor="manual-copy-area" className="sr-only">
                Selectable plain-text output for manual copy
              </label>
              <textarea
                id="manual-copy-area"
                ref={fallbackRef}
                className="fallback-textarea"
                readOnly
                value={formatted.text}
                onFocus={(e) => e.currentTarget.select()}
                data-testid="manual-copy-textarea"
              />
              <div style={{ fontSize: '0.8rem', marginTop: 6 }}>
                Press <strong>Ctrl+C</strong> (Windows/Linux) or <strong>Cmd+C</strong> (macOS) to copy.
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
