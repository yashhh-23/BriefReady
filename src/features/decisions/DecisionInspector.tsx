import { useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import { sliceSpan } from '../../domain/evidence';
import type { Decision } from '../../domain/types';
import { getQuestionText } from '../../outputs/questions';
import { getDisplayWording } from '../../review/selectors';
import { EditFinding } from './PairActions';

export interface DecisionInspectorProps {
  decision: Decision;
  isPaired: boolean;
  onTogglePair: (id: string) => void;
  onOpenMobileSource?: () => void;
}

export function DecisionInspector({
  decision,
  isPaired,
  onTogglePair,
  onOpenMobileSource,
}: DecisionInspectorProps) {
  const { state, dispatch } = useReview();
  const [menuOpen, setMenuOpen] = useState(false);
  const [editMode, setEditMode] = useState<'value' | 'question' | 'split' | 'note' | null>(null);
  const [draft, setDraft] = useState('');

  const isOpenKind = decision.finding.kind === 'missing' || decision.finding.kind === 'unclear';

  const openEdit = (mode: 'value' | 'question' | 'split' | 'note') => {
    setMenuOpen(false);
    setEditMode(mode);
    if (mode === 'value') setDraft(getDisplayWording(decision));
    else if (mode === 'question') setDraft(getQuestionText(decision));
    else if (mode === 'split') setDraft(getDisplayWording(decision).replace(/\s+and\s+/i, '\n'));
    else setDraft(decision.note ?? '');
  };

  const handleSave = () => {
    if (editMode === 'value') {
      dispatch({ type: 'EDIT_VALUE', sessionId: state.sessionId, decisionId: decision.id, value: draft });
    } else if (editMode === 'question') {
      dispatch({ type: 'EDIT_QUESTION', sessionId: state.sessionId, decisionId: decision.id, text: draft });
    } else if (editMode === 'split') {
      const parts = draft.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        dispatch({ type: 'SPLIT_DECISION', sessionId: state.sessionId, decisionId: decision.id, parts });
      }
    }
    setEditMode(null);
  };

  return (
    <div className="inspector-body" data-testid={`inspector-${decision.id}`}>
      {isOpenKind && decision.review !== 'dismissed' && (
        <p className="inspector-question">{getQuestionText(decision)}</p>
      )}

      {decision.unsupportedEdit && (
        <p className="inspector-reason" style={{ color: 'var(--unclear)' }}>
          Reviewer edit is not directly supported by the attached quote, so it stays outside the confirmed checklist.
        </p>
      )}

      {decision.finding.kind === 'missing' && (
        <p className="inspector-reason">No quote: {decision.finding.reason}</p>
      )}

      {decision.finding.kind !== 'missing' && decision.finding.refs.length > 1 && state.analyzedSource && (
        <div className="ref-chips">
          {decision.finding.refs.map((ref, idx) => (
            <button
              key={`${ref.start}-${ref.end}-${idx}`}
              type="button"
              className="ref-chip"
              onClick={() =>
                dispatch({
                  type: 'SELECT_DECISION',
                  sessionId: state.sessionId,
                  decisionId: decision.id,
                  span: ref,
                })
              }
            >
              Quote {idx + 1}: “{sliceSpan(state.analyzedSource!, ref)}”
            </button>
          ))}
        </div>
      )}

      <div className="inspector-actions">
        {decision.review === 'dismissed' ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dispatch({ type: 'REOPEN', sessionId: state.sessionId, decisionId: decision.id })}
          >
            Undo dismiss
          </button>
        ) : decision.finding.kind === 'missing' ? (
          <>
            {/* U03 fix: Keep question stays consistent on missing & unclear (no unexpected navigation). */}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() =>
                dispatch({
                  type: 'HIDE_QUESTION',
                  sessionId: state.sessionId,
                  decisionId: decision.id,
                  hidden: false,
                })
              }
            >
              Keep question
            </button>
            <button type="button" className="btn btn-sm" onClick={() => openEdit('question')}>
              Edit question
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => dispatch({ type: 'DISMISS', sessionId: state.sessionId, decisionId: decision.id })}
            >
              Dismiss
            </button>
          </>
        ) : decision.finding.kind === 'unclear' ? (
          <>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={state.isStale || Boolean(decision.polarityConflict) || Boolean(decision.disputed)}
              onClick={() => dispatch({ type: 'ACCEPT', sessionId: state.sessionId, decisionId: decision.id })}
            >
              {decision.review === 'accepted' ? 'Question kept' : 'Keep question'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => openEdit('question')}>
              Edit question
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => dispatch({ type: 'DISMISS', sessionId: state.sessionId, decisionId: decision.id })}
            >
              Dismiss
            </button>
          </>
        ) : (
          <>
            {decision.review !== 'accepted' ? (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={state.isStale || Boolean(decision.unsupportedEdit) || Boolean(decision.polarityConflict)}
                onClick={() => dispatch({ type: 'ACCEPT', sessionId: state.sessionId, decisionId: decision.id })}
              >
                Confirm
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => dispatch({ type: 'REOPEN', sessionId: state.sessionId, decisionId: decision.id })}
              >
                Reopen
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => openEdit('value')}>
              Edit label
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => dispatch({ type: 'DISMISS', sessionId: state.sessionId, decisionId: decision.id })}
            >
              Dismiss
            </button>
          </>
        )}

        {onOpenMobileSource && decision.finding.kind !== 'missing' && (
          <button
            type="button"
            className="btn btn-sm mobile-detail-back"
            style={{ marginBottom: 0 }}
            onClick={onOpenMobileSource}
          >
            View quote
          </button>
        )}

        <div className="inspector-menu-wrap">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="More actions"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            data-testid={`more-menu-${decision.id}`}
          >
            •••
          </button>
          {menuOpen && (
            <div className="inspector-menu" role="menu">
              {isOpenKind && (
                <button type="button" role="menuitem" className="menu-item" onClick={() => openEdit('value')}>
                  Edit label
                </button>
              )}
              {decision.finding.kind === 'confirmed' && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      dispatch({
                        type: 'CHANGE_SCOPE',
                        sessionId: state.sessionId,
                        decisionId: decision.id,
                        scope:
                          decision.finding.kind === 'confirmed' && decision.finding.scope === 'included'
                            ? 'excluded'
                            : 'included',
                      });
                    }}
                  >
                    Mark as {decision.finding.scope === 'included' ? 'excluded' : 'included'}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      dispatch({ type: 'MARK_UNCLEAR', sessionId: state.sessionId, decisionId: decision.id });
                    }}
                  >
                    Mark unclear
                  </button>
                </>
              )}
              {decision.finding.kind === 'unclear' && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      dispatch({
                        type: 'CHANGE_SCOPE',
                        sessionId: state.sessionId,
                        decisionId: decision.id,
                        scope: 'included',
                      });
                    }}
                  >
                    Resolve as included
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      dispatch({
                        type: 'CHANGE_SCOPE',
                        sessionId: state.sessionId,
                        decisionId: decision.id,
                        scope: 'excluded',
                      });
                    }}
                  >
                    Resolve as excluded
                  </button>
                </>
              )}
              {decision.finding.kind !== 'missing' && (
                <>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => openEdit('split')}>
                    Split item
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    disabled={decision.review === 'dismissed'}
                    onClick={() => {
                      setMenuOpen(false);
                      onTogglePair(decision.id);
                    }}
                  >
                    {isPaired ? 'Remove from pair' : 'Pair / Mark disputed'}
                  </button>
                </>
              )}
              <button type="button" role="menuitem" className="menu-item" onClick={() => openEdit('note')}>
                {decision.note ? 'Edit private note *' : 'Add private note'}
              </button>
            </div>
          )}
        </div>
      </div>

      {editMode === 'question' && (
        <div className="edit-subpanel">
          <label htmlFor={`eq-${decision.id}`} className="micro-label">
            Edit client question (used directly in Output)
          </label>
          <input
            id={`eq-${decision.id}`}
            type="text"
            className="inline-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditMode(null);
              if (e.key === 'Enter') handleSave();
            }}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm btn-primary" onClick={handleSave}>
              Save question
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setEditMode(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {editMode && editMode !== 'question' && (
        <EditFinding
          decision={decision}
          mode={editMode}
          draft={draft}
          onDraftChange={(val) => {
            setDraft(val);
            if (editMode === 'note') {
              dispatch({ type: 'SET_NOTE', sessionId: state.sessionId, decisionId: decision.id, note: val });
            }
          }}
          onSave={handleSave}
          onCancel={() => setEditMode(null)}
        />
      )}
    </div>
  );
}
