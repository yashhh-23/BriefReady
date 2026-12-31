import { useEffect, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import { countResetByReanalysis, hasEditsSinceReanalysis } from '../../review/snapshot';

/** Sentence for the stale banner naming exactly what a rerun will discard. Empty when nothing is at stake. */
function describeReset(approvals: number, editedQuestions: number): string {
  const parts: string[] = [];
  if (approvals > 0) parts.push(`${approvals} ${approvals === 1 ? 'approval' : 'approvals'}`);
  if (editedQuestions > 0) parts.push(`${editedQuestions} edited or hidden ${editedQuestions === 1 ? 'question' : 'questions'}`);
  if (parts.length === 0) return '';
  return `Re-running resets ${parts.join(' and ')}. You can undo the new review afterwards.`;
}

export function ResetImpact() {
  const { state } = useReview();
  const { approvals, editedQuestions } = countResetByReanalysis(state);
  const text = describeReset(approvals, editedQuestions);
  if (!text) return null;
  return (
    <span data-testid="reset-impact" style={{ display: 'block', marginTop: 4 }}>
      {text}
    </span>
  );
}

/** One level of whole-review undo after a changed rerun. Asks first when the undo would discard newer edits. */
export function UndoReviewBar() {
  const { state, undoReanalysis } = useReview();
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setConfirming(false);
  }, [state.sessionId, state.undo]);

  if (!state.undo) return null;

  const discards = hasEditsSinceReanalysis(state);

  return (
    <>
      <div className="banner banner-info" role="status" data-testid="undo-review-bar">
        <span>The previous review was replaced by this re-run.</span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => (discards ? setConfirming(true) : undoReanalysis())}
          data-testid="undo-review-button"
        >
          Undo last review
        </button>
      </div>
      {confirming && (
        <div className="confirm-bar" role="alertdialog" aria-label="Confirm undo" data-testid="undo-review-confirm">
          <span>Undo restores the previous review and discards the changes you made since re-running. Continue?</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm btn-danger" onClick={undoReanalysis} data-testid="undo-review-yes">
              Yes, restore previous review
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setConfirming(false)} data-testid="undo-review-keep">
              Keep current review
            </button>
          </div>
        </div>
      )}
    </>
  );
}
