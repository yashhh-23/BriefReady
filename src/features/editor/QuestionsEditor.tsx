import { useEffect, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import { deriveQuestions } from '../../outputs/questions';
import { selectDecisionsInOrder } from '../../review/selectors';

export function QuestionsEditor() {
  const { state, dispatch } = useReview();
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    setShowAll(false);
  }, [state.sessionId, state.revision]);

  const seenQuestionText = new Set<string>();
  const questions = deriveQuestions(state).filter((q) => {
    const key = q.text.trim().toLowerCase();
    // Always keep rows the user just cleared while editing; deduplicate identical non-empty conflict prompts.
    if (key.length === 0) return true;
    if (seenQuestionText.has(key)) return false;
    seenQuestionText.add(key);
    return true;
  });
  const hiddenQuestions = selectDecisionsInOrder(state).filter(
    (d) =>
      d.review !== 'dismissed' &&
      d.questionHidden &&
      (d.finding.kind === 'missing' || d.finding.kind === 'unclear'),
  );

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
          No open questions remain — no filler generated.
        </div>
      ) : (
        visible.map((q, idx) => (
          <div className="question-edit-row" key={q.decisionId} data-testid={`question-row-${idx}`}>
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
                      decisionId: q.decisionId,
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
                      decisionId: q.decisionId,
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
                      decisionId: q.decisionId,
                      hidden: true,
                    })
                  }
                  data-testid={`question-hide-${idx}`}
                >
                  Hide
                </button>
              </div>
            </div>
            <label htmlFor={`q-input-${q.decisionId}`} className="sr-only">
              Question {idx + 1} text
            </label>
            <input
              id={`q-input-${q.decisionId}`}
              type="text"
              className="inline-input"
              value={q.text}
              onChange={(e) =>
                dispatch({
                  type: 'EDIT_QUESTION',
                  sessionId: state.sessionId,
                  decisionId: q.decisionId,
                  text: e.target.value,
                })
              }
            />
          </div>
        ))
      )}

      {hiddenQuestions.length > 0 && (
        <div className="unclassified-list" data-testid="hidden-questions-box">
          <span className="micro-label">
            Hidden prompts ({hiddenQuestions.length}) — fields stay open in brief
          </span>
          {hiddenQuestions.map((d) => (
            <div className="unclassified-row" key={d.id}>
              <span>
                {d.finding.topic.field} · {d.finding.topic.subject}
              </span>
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
