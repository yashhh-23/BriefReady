import { useEffect, useRef, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import { deriveHiddenQuestions, deriveQuestions } from '../../outputs/questions';
import { AnswerPreview } from './AnswerPreview';

export function QuestionsEditor() {
  const { state, dispatch } = useReview();
  const [showAll, setShowAll] = useState(false);
  const [previewQuestionId, setPreviewQuestionId] = useState<string | null>(null);
  const previewTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    setShowAll(false);
    setPreviewQuestionId(null);
  }, [state.sessionId, state.revision]);

  // Identical prompts are already merged into one group by selectQuestionGroups.
  const questions = deriveQuestions(state);
  const hiddenQuestions = deriveHiddenQuestions(state);

  const visible = showAll ? questions : questions.slice(0, 5);
  const hasMore = questions.length > 5;

  return (
    <div className="questions-editor-drawer" data-testid="question-list">
      {hasMore && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: '0.82rem', color: 'var(--ink-muted)' }}>
            {showAll
              ? `Showing all ${questions.length} questions`
              : `Showing 5 of ${questions.length} questions (all ${questions.length} will be copied)`}
          </span>
          <button
            type="button"
            className="link-btn"
            onClick={() => setShowAll((v) => !v)}
            data-testid="toggle-all-questions"
          >
            {showAll ? 'Show first 5' : `Show all ${questions.length}`}
          </button>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="empty-state" data-testid="no-questions-state">
          No open questions remain. No filler generated.
        </div>
      ) : (
        visible.map((q, idx) => (
          <div className="question-edit-row" key={q.id} data-testid={`question-row-${idx}`}>
            <div className="question-edit-head">
              <span className="micro-label">
                Q{idx + 1} · {q.category}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={idx === 0}
                  aria-label={`Move question ${idx + 1} up`}
                  onClick={() =>
                    dispatch({
                      type: 'MOVE_QUESTION',
                      sessionId: state.sessionId,
                      decisionId: q.id,
                      direction: 'up',
                    })
                  }
                  data-testid={`question-up-${idx}`}
                >
                  Up
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={idx === questions.length - 1}
                  aria-label={`Move question ${idx + 1} down`}
                  onClick={() =>
                    dispatch({
                      type: 'MOVE_QUESTION',
                      sessionId: state.sessionId,
                      decisionId: q.id,
                      direction: 'down',
                    })
                  }
                  data-testid={`question-down-${idx}`}
                >
                  Down
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`Hide question ${idx + 1} prompt only`}
                  onClick={() =>
                    dispatch({
                      type: 'HIDE_QUESTION',
                      sessionId: state.sessionId,
                      decisionId: q.id,
                      hidden: true,
                    })
                  }
                  data-testid={`question-hide-${idx}`}
                >
                  Hide
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  ref={(el) => {
                    previewTriggerRefs.current[q.id] = el;
                  }}
                  aria-expanded={previewQuestionId === q.id}
                  onClick={() => setPreviewQuestionId((cur) => (cur === q.id ? null : q.id))}
                  data-testid={`question-preview-${idx}`}
                >
                  Preview answer
                </button>
              </div>
            </div>
            <label htmlFor={`q-input-${q.id}`} className="sr-only">
              Question {idx + 1} text
            </label>
            <input
              id={`q-input-${q.id}`}
              type="text"
              className="inline-input"
              value={q.text}
              onChange={(e) =>
                dispatch({
                  type: 'EDIT_QUESTION',
                  sessionId: state.sessionId,
                  decisionId: q.id,
                  text: e.target.value,
                })
              }
            />
            {q.overlap && (
              <div className="micro-label" role="note" data-testid={`question-overlap-${idx}`}>
                Two different questions were written for this topic. Both are kept. Edit the text to merge them.
              </div>
            )}
            {previewQuestionId === q.id && (
              <AnswerPreview
                question={q}
                index={idx}
                onClose={() => {
                  const id = q.id;
                  setPreviewQuestionId(null);
                  previewTriggerRefs.current[id]?.focus();
                }}
              />
            )}
          </div>
        ))
      )}

      {hiddenQuestions.length > 0 && (
        <div className="unclassified-list" data-testid="hidden-questions-box">
          <span className="micro-label">
            Hidden prompts ({hiddenQuestions.length}): fields stay open in brief
          </span>
          {hiddenQuestions.map((d) => (
            <div className="unclassified-row" key={d.id} data-testid="hidden-question-row">
              <span>{d.text}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  dispatch({
                    type: 'HIDE_QUESTION',
                    sessionId: state.sessionId,
                    decisionId: d.id,
                    hidden: false,
                  })
                }
              >
                Restore
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
