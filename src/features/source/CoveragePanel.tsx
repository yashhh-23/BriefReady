import { useReview } from '../../app/ReviewProvider';
import type { CoverageItem } from '../../domain/types';
import { findManualDuplicate } from '../../review/reducer';
import { countOpenCoverage, selectCoverage } from '../../review/selectors';

function summary(open: number): string {
  return open === 1 ? '1 possible requirement needs review' : `${open} possible requirements need review`;
}

/**
 * Phrases that look like requests but that no review item points at. Nothing here is a finding: every action either
 * routes through the manual decision path (which needs its own confirmation) or sets the phrase aside.
 */
export function CoveragePanel() {
  const { state, dispatch } = useReview();
  const items = selectCoverage(state);
  if (state.analyzedSource === null || items.length === 0) return null;

  const open = items.filter((c) => !c.ignored);
  const ignored = items.filter((c) => c.ignored);
  const locked = state.isStale;

  const add = (item: CoverageItem, status?: 'included' | 'excluded' | 'unclear') => {
    const effective = status ?? item.stance;
    const subject = item.label.toLowerCase().replace(/\s+/g, '_');
    const existing = findManualDuplicate(state, item.span, 'feature', subject, effective);
    const duplicate =
      existing && !window.confirm(`"${item.label}" already exists in this phase. Attach this quote to the existing row? Choose Cancel to add a separate item.`)
        ? 'separate'
        : 'attach';
    dispatch({
      type: 'ADD_COVERAGE_ITEM',
      sessionId: state.sessionId,
      itemId: item.id,
      ...(status ? { status } : {}),
      duplicate,
    });
  };

  return (
    <section className="coverage-panel" data-testid="coverage-panel" aria-labelledby="coverage-heading">
      <span id="coverage-heading" className="micro-label" data-testid="coverage-summary" role="status">
        {summary(countOpenCoverage(items))}
      </span>
      {locked && <p className="quote-explanation">The source changed. Re-run the analysis before resolving these.</p>}
      {open.map((item) => (
        <div className="coverage-row" key={item.id} data-testid="coverage-item">
          <div>
            <strong data-testid="coverage-label">{item.label}</strong>
            {item.occurrences.length > 0 && <span> (appears {item.occurrences.length + 1} times)</span>}
            <p className="quote-explanation" style={{ margin: '2px 0 0' }}>{item.reason}</p>
          </div>
          <div className="coverage-actions">
            <button type="button" className="btn btn-sm btn-primary" disabled={locked} onClick={() => add(item)} data-testid="coverage-add">
              {item.stance === 'included' ? 'Add requirement' : item.stance === 'excluded' ? 'Add as exclusion' : 'Add as open question'}
            </button>
            {item.stance !== 'unclear' && (
              <button type="button" className="btn btn-sm" disabled={locked} onClick={() => add(item, 'unclear')} data-testid="coverage-unclear">
                Mark unclear
              </button>
            )}
            {item.stance !== 'excluded' && (
              <button type="button" className="btn btn-sm" disabled={locked} onClick={() => add(item, 'excluded')} data-testid="coverage-exclude">
                Exclude
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={locked}
              onClick={() => dispatch({ type: 'IGNORE_COVERAGE', sessionId: state.sessionId, itemId: item.id })}
              data-testid="coverage-ignore"
            >
              Ignore
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => dispatch({ type: 'SELECT_EVIDENCE', sessionId: state.sessionId, span: item.span })}
              data-testid="coverage-view-source"
            >
              View source
            </button>
          </div>
        </div>
      ))}
      {ignored.length > 0 && (
        <div className="coverage-ignored">
          <span className="micro-label">Set aside (not in any output)</span>
          {ignored.map((item) => (
            <div className="unclassified-row" key={item.id} data-testid="coverage-ignored-item">
              <span>{item.label}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => dispatch({ type: 'RESTORE_COVERAGE', sessionId: state.sessionId, itemId: item.id })}
                data-testid="coverage-restore"
              >
                Restore
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
