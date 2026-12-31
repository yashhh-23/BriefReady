import type { Decision } from '../../domain/types';

export interface PairActionsProps {
  count: number;
  onMarkDisputed: () => void;
  onMerge: () => void;
  onCancel: () => void;
}

export function PairActions({ count, onMarkDisputed, onMerge, onCancel }: PairActionsProps) {
  if (count === 0) return null;

  return (
    <div className="pair-bar" data-testid="pair-actions">
      <span>
        {count === 1
          ? 'Select one more item from its “…” menu to mark disputed or merge.'
          : '2 items selected:'}
      </span>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {count === 2 && (
          <>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={onMarkDisputed}
              data-testid="mark-disputed-button"
            >
              Mark disputed
            </button>
            <button type="button" className="btn btn-sm" onClick={onMerge} data-testid="merge-button">
              Merge duplicates
            </button>
          </>
        )}
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export interface EditFindingProps {
  decision: Decision;
  mode: 'value' | 'split' | 'note';
  draft: string;
  onDraftChange: (v: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function EditFinding({ decision, mode, draft, onDraftChange, onSave, onCancel }: EditFindingProps) {
  if (mode === 'value') {
    return (
      <div className="edit-subpanel">
        <label htmlFor={`edit-${decision.id}`} className="micro-label">
          Edit wording (clears approval until re-checked)
        </label>
        <input
          id={`edit-${decision.id}`}
          type="text"
          className="inline-input"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onCancel();
            if (e.key === 'Enter') onSave();
          }}
        />
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-sm btn-primary" onClick={onSave}>
            Save wording
          </button>
          <button type="button" className="btn btn-sm" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (mode === 'split') {
    return (
      <div className="edit-subpanel">
        <label htmlFor={`split-${decision.id}`} className="micro-label">
          Split into separate items (one per line)
        </label>
        <textarea
          id={`split-${decision.id}`}
          className="inline-textarea"
          rows={3}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
        />
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-sm btn-primary" onClick={onSave}>
            Split item
          </button>
          <button type="button" className="btn btn-sm" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="edit-subpanel">
      <label htmlFor={`note-${decision.id}`} className="micro-label">
        Private note (never exported)
      </label>
      <textarea
        id={`note-${decision.id}`}
        className="inline-textarea"
        rows={2}
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        placeholder="Internal note for yourself only…"
      />
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Done
        </button>
      </div>
    </div>
  );
}
