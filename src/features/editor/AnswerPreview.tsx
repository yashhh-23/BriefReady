import { useEffect, useRef, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import { sliceSpan } from '../../domain/evidence';
import { loadProfile } from '../../profiles/schema';
import { buildAnswerPreview, computeChangeCounter, type AnswerPreviewResult } from '../../review/answerPreview';
import type { DerivedQuestion } from '../../outputs/questions';

type PreviewMode = 'hypothetical' | 'actual';

interface AnswerPreviewProps {
  question: DerivedQuestion;
  index: number;
  onClose: () => void;
}

export function AnswerPreview({ question, index, onClose }: AnswerPreviewProps) {
  const { state, dispatch, segmenter, cancelAssistedRun } = useReview();
  const [mode, setMode] = useState<PreviewMode>('hypothetical');
  const [answerText, setAnswerText] = useState('');
  const [actualConfirmed, setActualConfirmed] = useState(false);
  const [preview, setPreview] = useState<AnswerPreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const currentCounter = computeChangeCounter(state);
  const isPreviewStale =
    preview !== null &&
    (preview.baseline.sessionId !== state.sessionId ||
      preview.baseline.revision !== state.revision ||
      preview.baseline.changeCounter !== currentCounter ||
      state.isStale);

  // Collect related evidence quotes for context (rendered strictly as plain text).
  const relatedQuotes = Array.from(
    new Set(
      question.decisionIds.flatMap((id) => {
        const d = state.byId[id];
        if (!d || d.finding.kind === 'missing' || state.analyzedSource === null) return [];
        return d.finding.refs.map((r) => sliceSpan(state.analyzedSource!, r));
      }),
    ),
  );

  const handleModeChange = (nextMode: PreviewMode) => {
    setMode(nextMode);
    setActualConfirmed(false);
    setPreview(null);
    setError(null);
  };

  const handlePreview = () => {
    setError(null);
    const loaded = loadProfile(state.analyzedProfileId ?? state.profileId);
    if (!loaded.ok) {
      setError(loaded.message);
      return;
    }
    const res = buildAnswerPreview(state, loaded.profile, segmenter, question.id, answerText);
    if (!res.ok) {
      setPreview(null);
      setError(res.error);
      return;
    }
    setPreview(res.preview);
    const { diff } = res.preview;
    const summary = `Preview ready: ${diff.added.length} added, ${diff.changed.length} changed, ${diff.resolved.length} resolved, ${diff.stillOpen.length} still open, ${diff.needsReview.length} need review.`;
    dispatch({ type: 'ANNOUNCE', sessionId: state.sessionId, message: summary });
  };

  const handleApply = () => {
    if (!preview || mode !== 'actual' || !actualConfirmed || !preview.canApply || isPreviewStale) {
      if (isPreviewStale) {
        setError('The review changed. Preview this answer again.');
      }
      return;
    }
    cancelAssistedRun();
    dispatch({
      type: 'APPLY_ANSWER_PREVIEW',
      sessionId: state.sessionId,
      preview,
      actualReplyConfirmed: true,
    });
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  };

  const renderSection = (title: string, items: AnswerPreviewResult['diff']['added'], testId: string) => {
    if (items.length === 0) return null;
    return (
      <div className="answer-diff-section" data-testid={testId}>
        <div className="micro-label">
          {title} ({items.length})
        </div>
        {items.map((item) => (
          <details key={`${testId}-${item.key}`} className="answer-diff-item">
            <summary>
              <strong>{item.label}</strong> — <span>{item.detail}</span>
            </summary>
            {item.quotes.length > 0 && (
              <div className="answer-diff-quotes">
                {item.quotes.map((q, qi) => (
                  <code key={qi}>{q}</code>
                ))}
              </div>
            )}
          </details>
        ))}
      </div>
    );
  };

  const canClickApply =
    preview !== null &&
    mode === 'actual' &&
    actualConfirmed &&
    preview.canApply &&
    !isPreviewStale;

  return (
    <div
      className="answer-preview-panel"
      role="region"
      aria-label={`Preview answer for question ${index + 1}`}
      onKeyDown={handleKeyDown}
      data-testid={`answer-preview-panel-${index}`}
    >
      <div className="answer-preview-context">
        <span className="micro-label">Preview answer · Local only (no AI calls)</span>
        <p className="answer-preview-q">{question.text}</p>
        {relatedQuotes.length > 0 && (
          <div className="ref-chips">
            {relatedQuotes.map((q, i) => (
              <span className="ref-chip" key={i}>
                “{q}”
              </span>
            ))}
          </div>
        )}
      </div>

      <fieldset className="answer-mode-fieldset">
        <legend className="sr-only">Answer mode</legend>
        <label className="answer-mode-option">
          <input
            type="radio"
            name={`preview-mode-${question.id}`}
            checked={mode === 'hypothetical'}
            onChange={() => handleModeChange('hypothetical')}
            data-testid={`answer-mode-hypothetical-${index}`}
          />
          <span>Try a hypothetical answer</span>
        </label>
        <label className="answer-mode-option">
          <input
            type="radio"
            name={`preview-mode-${question.id}`}
            checked={mode === 'actual'}
            onChange={() => handleModeChange('actual')}
            data-testid={`answer-mode-actual-${index}`}
          />
          <span>Paste an actual client reply</span>
        </label>
      </fieldset>

      <label htmlFor={`answer-input-${question.id}`} className="micro-label">
        {mode === 'hypothetical' ? 'Hypothetical client answer' : 'Actual client reply'}
      </label>
      <textarea
        ref={textareaRef}
        id={`answer-input-${question.id}`}
        className="inline-input answer-preview-textarea"
        rows={3}
        value={answerText}
        onChange={(e) => {
          setAnswerText(e.target.value);
          setPreview(null);
          setError(null);
        }}
        placeholder="e.g. I’ll send the menu by 10 March 2027."
        data-testid={`answer-preview-input-${index}`}
      />

      {mode === 'actual' && (
        <label className="answer-confirm-check">
          <input
            type="checkbox"
            checked={actualConfirmed}
            onChange={(e) => setActualConfirmed(e.target.checked)}
            data-testid={`answer-confirm-client-${index}`}
          />
          <span>I confirm this text came from the client.</span>
        </label>
      )}

      {error && (
        <div className="field-error" role="alert" data-testid={`answer-preview-error-${index}`}>
          {error}
        </div>
      )}

      {isPreviewStale && (
        <div className="field-error" role="alert" data-testid={`answer-preview-stale-${index}`}>
          The review changed. Preview this answer again.
        </div>
      )}

      {preview && preview.applyBlockReason && mode === 'actual' && (
        <div className="field-error" role="note">
          {preview.applyBlockReason}
        </div>
      )}

      <div className="answer-preview-actions">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={handlePreview}
          data-testid={`answer-preview-run-${index}`}
        >
          Preview changes
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!canClickApply}
          onClick={handleApply}
          data-testid={`answer-preview-apply-${index}`}
        >
          Apply reply
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={onClose}
          data-testid={`answer-preview-discard-${index}`}
        >
          Discard
        </button>
      </div>

      {preview && (
        <div className="answer-diff-results" role="status" aria-live="polite" data-testid={`answer-diff-${index}`}>
          {renderSection('Added', preview.diff.added, 'diff-added')}
          {renderSection('Changed', preview.diff.changed, 'diff-changed')}
          {renderSection('Resolved', preview.diff.resolved, 'diff-resolved')}
          {renderSection('Still open', preview.diff.stillOpen, 'diff-still-open')}
          {renderSection('Needs review', preview.diff.needsReview, 'diff-needs-review')}
          {preview.diff.added.length === 0 &&
            preview.diff.changed.length === 0 &&
            preview.diff.resolved.length === 0 &&
            preview.diff.needsReview.length === 0 && (
              <p className="micro-label">No new facts or changes detected. All listed questions remain open.</p>
            )}
        </div>
      )}
    </div>
  );
}
