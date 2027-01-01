import { useEffect, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import { getEnclosingClause, sliceSpan } from '../../domain/evidence';
import type { QuestionCategory, Span } from '../../domain/types';
import { findManualDuplicate } from '../../review/reducer';
import { CoveragePanel } from './CoveragePanel';

export interface SourcePaneProps {
  onCloseMobileDetail?: () => void;
}

export function SourcePane({ onCloseMobileDetail }: SourcePaneProps) {
  const { state, dispatch, focusSourceRef } = useReview();
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPhase, setManualPhase] = useState<'auto' | 'launch' | 'phase_two' | 'later'>('auto');
  const [manualField, setManualField] = useState('feature');
  const [manualStatus, setManualStatus] = useState<'included' | 'excluded' | 'unclear'>('included');
  const [manualValue, setManualValue] = useState('');
  const [manualCategory, setManualCategory] = useState<QuestionCategory>('scope');
  const [manualError, setManualError] = useState<string | null>(null);

  useEffect(() => {
    setManualOpen(false);
    setManualValue('');
    setManualError(null);
  }, [state.sessionId, state.revision]);

  const source = state.analyzedSource;
  const selectedDecision = state.selectedDecisionId ? state.byId[state.selectedDecisionId] : null;

  const handleCaptureSelection = () => {
    setManualError(null);
    if (source === null) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      setManualError('Select a phrase in the original message above first.');
      return;
    }

    const container = document.getElementById('verbatim-source-display');
    if (!container || !container.contains(sel.anchorNode) || !container.contains(sel.focusNode)) {
      setManualError('Highlight text inside the original message card.');
      return;
    }

    const range = sel.getRangeAt(0);
    const preRange = range.cloneRange();
    preRange.selectNodeContents(container);
    preRange.setEnd(range.startContainer, range.startOffset);
    const start = preRange.toString().length;
    const end = start + range.toString().length;

    if (end <= start || start < 0 || end > source.length) {
      setManualError('Could not map that selection to a valid range.');
      return;
    }

    const span: Span = { revision: state.revision, start, end };
    dispatch({ type: 'SELECT_EVIDENCE', sessionId: state.sessionId, span });
    setManualValue(source.slice(start, end));
    setManualOpen(true);
  };

  const handleAddManual = () => {
    if (!state.activeSpan || source === null) {
      setManualError('Select a phrase first.');
      return;
    }
    const label = manualValue.trim() || source.slice(state.activeSpan.start, state.activeSpan.end);
    const subject = label.toLowerCase().replace(/\s+/g, '_');
    const phaseOverride = manualPhase === 'auto' ? undefined : manualPhase;
    let duplicate: 'attach' | 'separate' = 'attach';
    const existing = findManualDuplicate(state, state.activeSpan, manualField, subject, manualStatus, phaseOverride);
    if (existing && !window.confirm('This item already exists in the same phase. Attach this quote to the existing row? Choose Cancel to add a separate item.')) {
      duplicate = 'separate';
    }
    dispatch({
      type: 'ADD_MANUAL_DECISION',
      sessionId: state.sessionId,
      span: state.activeSpan,
      field: manualField,
      subject,
      ...(phaseOverride ? { phase: phaseOverride, phaseOverride: true } : {}),
      duplicate,
      status: manualStatus,
      value: label,
      category: manualCategory,
    });
    setManualOpen(false);
    setManualValue('');
    setManualError(null);
  };

  const renderHighlighted = () => {
    if (source === null) return null;
    const span = state.activeSpan;
    if (!span || span.revision !== state.revision || span.start < 0 || span.end > source.length || span.end <= span.start) {
      return source;
    }
    return (
      <>
        {source.slice(0, span.start)}
        <mark className="evidence-hl" data-testid="source-highlight">
          {source.slice(span.start, span.end)}
        </mark>
        {source.slice(span.end)}
      </>
    );
  };

  const activeQuote =
    source !== null && state.activeSpan && state.activeSpan.revision === state.revision
      ? sliceSpan(source, state.activeSpan)
      : null;

  const activeClause =
    source !== null && state.activeSpan && state.activeSpan.revision === state.revision
      ? getEnclosingClause(source, state.activeSpan)
      : null;

  return (
    <aside
      className="card source-card"
      id="source-pane"
      aria-labelledby="source-heading"
      tabIndex={-1}
      ref={focusSourceRef as React.RefObject<HTMLElement>}
    >
      {onCloseMobileDetail && (
        <button
          type="button"
          className="btn btn-sm mobile-detail-back"
          onClick={onCloseMobileDetail}
          data-testid="return-to-item"
        >
          ← Return to all decisions
        </button>
      )}

      <div className="source-card-head">
        <span id="source-heading" className="micro-label">
          Original message
        </span>
        <button
          type="button"
          className="link-btn"
          onClick={() => dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'request' })}
          data-testid="edit-source-link"
        >
          Edit source
        </button>
      </div>

      {source === null ? (
        <div className="empty-state">No client message analysed yet.</div>
      ) : (
        <>
          <div
            id="verbatim-source-display"
            className="source-verbatim"
            data-testid="verbatim-source"
            aria-label="Verbatim client message"
          >
            {renderHighlighted()}
          </div>

          {(activeQuote || selectedDecision) && (
            <div className="source-quote-detail">
              {activeQuote ? (
                <>
                  <p className="quote-callout">“{activeQuote}”</p>
                  {activeClause && activeClause.text !== activeQuote && (
                    <p className="quote-explanation" style={{ marginBottom: 6, fontStyle: 'italic' }}>
                      Context: {activeClause.text}
                    </p>
                  )}
                </>
              ) : null}
              {selectedDecision && (
                <p className="quote-explanation">
                  {selectedDecision.finding.kind === 'missing'
                    ? selectedDecision.finding.reason
                    : selectedDecision.finding.kind === 'unclear'
                      ? selectedDecision.finding.reason
                      : selectedDecision.finding.explanation ?? ''}
                </p>
              )}
            </div>
          )}

          {state.diagnostics.map((diag, idx) => (
            <div
              key={`${diag.code}-${idx}`}
              className={`banner ${diag.severity === 'warning' ? 'banner-warning' : 'banner-info'}`}
              role="status"
              data-testid={`diagnostic-${diag.code}`}
              style={{ marginTop: 14 }}
            >
              <span>
                <strong>{diag.code}:</strong> {diag.message}
              </span>
            </div>
          ))}

          <CoveragePanel />

          {manualError && (
            <div className="banner banner-error" role="alert">
              {manualError}
            </div>
          )}

          <div className="source-manual-hint">
            <span>Select any missed phrase to add a finding.</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleCaptureSelection}
                data-testid="capture-selection-button"
              >
                Add selected phrase
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setManualOpen((v) => !v)}
                data-testid="toggle-manual-tag"
              >
                {manualOpen ? 'Close' : 'Tag manually'}
              </button>
            </div>
          </div>

          {manualOpen && (
            <div className="manual-tag-panel" data-testid="manual-tag-box">
              <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                Tag phrase
                {state.activeSpan && (
                  <span style={{ fontWeight: 400, marginLeft: 6, fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                    [{state.activeSpan.start}, {state.activeSpan.end}): “{source.slice(state.activeSpan.start, state.activeSpan.end)}”
                  </span>
                )}
              </div>
              <div className="manual-tag-grid">
                <div>
                  <label htmlFor="manual-field" className="micro-label">Field</label>
                  <select
                    id="manual-field"
                    className="select-input"
                    value={manualField}
                    onChange={(e) => setManualField(e.target.value)}
                  >
                    <option value="feature">Feature</option>
                    <option value="deliverable">Deliverable</option>
                    <option value="ownership">Ownership</option>
                    <option value="date">Date</option>
                    <option value="budget">Budget</option>
                    <option value="acceptance">Acceptance</option>
                    <option value="design_direction">Design</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="manual-status" className="micro-label">Meaning</label>
                  <select
                    id="manual-status"
                    className="select-input"
                    value={manualStatus}
                    onChange={(e) => setManualStatus(e.target.value as 'included' | 'excluded' | 'unclear')}
                  >
                    <option value="included">Included</option>
                    <option value="excluded">Excluded</option>
                    <option value="unclear">Unclear</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="manual-phase" className="micro-label">Phase</label>
                  <select
                    id="manual-phase"
                    className="select-input"
                    value={manualPhase}
                    onChange={(e) => setManualPhase(e.target.value as 'auto' | 'launch' | 'phase_two' | 'later')}
                  >
                    <option value="auto">From the sentence</option>
                    <option value="launch">Launch</option>
                    <option value="phase_two">Phase two</option>
                    <option value="later">Later</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="manual-category" className="micro-label">Group</label>
                  <select
                    id="manual-category"
                    className="select-input"
                    value={manualCategory}
                    onChange={(e) => setManualCategory(e.target.value as QuestionCategory)}
                  >
                    <option value="scope">Scope</option>
                    <option value="dependencies">Dependencies</option>
                    <option value="timing">Timing</option>
                    <option value="acceptance">Acceptance</option>
                    <option value="preferences">Preferences</option>
                  </select>
                </div>
              </div>
              <input
                id="manual-value"
                type="text"
                className="inline-input"
                value={manualValue}
                onChange={(e) => setManualValue(e.target.value)}
                placeholder="Item wording (reviewer-added, confirm separately)"
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleAddManual}
                  data-testid="manual-tag-submit"
                >
                  Add reviewer item
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setManualOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {state.unclassified.length > 0 && (
            <div className="unclassified-list" data-testid="unclassified-box">
              <span className="micro-label">Unclassified text</span>
              {state.unclassified.map((u, i) => (
                <div className="unclassified-row" key={`${u.span.start}-${u.span.end}-${i}`}>
                  <span>{u.text}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      dispatch({ type: 'SELECT_EVIDENCE', sessionId: state.sessionId, span: u.span });
                      setManualValue(u.text);
                      setManualOpen(true);
                    }}
                  >
                    Tag
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </aside>
  );
}
