import { useEffect, useState } from 'react';
import { useReview } from '../../app/ReviewProvider';
import type { Decision } from '../../domain/types';
import { selectDecisionCounts, selectDecisionsInOrder } from '../../review/selectors';
import { DecisionRow } from './DecisionRow';
import { PairActions } from './PairActions';
import { StagedSuggestionsBar } from './StagedSuggestionsBar';

type FilterMode = 'all' | 'open' | 'reviewed' | 'dismissed';

export interface DecisionsPaneProps {
  onOpenMobileSource?: () => void;
}

export function DecisionsPane({ onOpenMobileSource }: DecisionsPaneProps) {
  const { state, dispatch, lastFocusedDecisionRef } = useReview();
  const [filter, setFilter] = useState<FilterMode>('all');
  const [pairIds, setPairIds] = useState<string[]>([]);

  useEffect(() => {
    setFilter('all');
    setPairIds([]);
  }, [state.sessionId, state.revision]);

  const decisions = selectDecisionsInOrder(state);
  const counts = selectDecisionCounts(state);
  const reviewedCount = counts.accepted;
  const openCount = decisions.filter(
    (d) => d.review !== 'dismissed' && (d.finding.kind === 'missing' || d.finding.kind === 'unclear' || d.review === 'pending'),
  ).length;

  const filtered = decisions.filter((d) => {
    if (filter === 'dismissed') return d.review === 'dismissed';
    if (filter === 'reviewed') return d.review === 'accepted';
    if (filter === 'open') {
      return d.review !== 'dismissed' && (d.finding.kind === 'missing' || d.finding.kind === 'unclear' || d.review === 'pending');
    }
    return true;
  });

  const handleTogglePair = (id: string) => {
    setPairIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1]!, id];
      return [...prev, id];
    });
  };

  const handleMarkDisputed = () => {
    if (pairIds.length !== 2) return;
    dispatch({
      type: 'MARK_DISPUTED',
      sessionId: state.sessionId,
      firstId: pairIds[0]!,
      secondId: pairIds[1]!,
    });
    setPairIds([]);
  };

  const handleMerge = () => {
    if (pairIds.length !== 2) return;
    dispatch({
      type: 'MERGE_DECISIONS',
      sessionId: state.sessionId,
      primaryId: pairIds[0]!,
      secondaryId: pairIds[1]!,
    });
    setPairIds([]);
  };

  const handleSelectRow = (d: Decision) => {
    lastFocusedDecisionRef.current = d.id;
    dispatch({
      type: 'SELECT_DECISION',
      sessionId: state.sessionId,
      decisionId: d.id,
      span: d.finding.kind !== 'missing' ? d.finding.refs[0] : null,
    });
  };

  const handleAcceptAllConfirmed = () => {
    let acceptedCount = 0;
    for (const d of decisions) {
      if (d.review === 'pending' && d.finding.kind === 'confirmed') {
        dispatch({ type: 'ACCEPT', sessionId: state.sessionId, decisionId: d.id });
        acceptedCount++;
      }
    }
    if (acceptedCount > 0) {
      dispatch({
        type: 'ANNOUNCE',
        sessionId: state.sessionId,
        message: `Accepted ${acceptedCount} evidence-backed ${acceptedCount === 1 ? 'item' : 'items'}.`,
      });
    }
  };

  return (
    <section className="decisions-col" aria-labelledby="decisions-heading" id="decisions-pane">
      <StagedSuggestionsBar />

      <div className="decisions-head">
        <h2 id="decisions-heading" className="decisions-heading">
          Review decisions
        </h2>
        <span className="decisions-summary" data-testid="counts-bar">
          {reviewedCount} reviewed / {openCount} open
        </span>
      </div>

      <div className="filter-tabs" role="tablist" aria-label="Filter decisions">
        {(
          [
            ['all', 'All', counts.total],
            ['open', 'Open', openCount],
            ['reviewed', 'Reviewed', reviewedCount],
            ['dismissed', 'Dismissed', counts.dismissed],
          ] as Array<[FilterMode, string, number]>
        ).map(([mode, label, count]) => (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={filter === mode}
            className={`filter-tab ${filter === mode ? 'active' : ''}`}
            onClick={() => setFilter(mode)}
            data-testid={`filter-${mode}`}
          >
            {label}
            <span className="filter-count">{count}</span>
          </button>
        ))}
      </div>

      {decisions.some((d) => d.review === 'pending' && d.finding.kind === 'confirmed') && (
        <div style={{ margin: '10px 0 4px', display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={state.isStale}
            onClick={handleAcceptAllConfirmed}
            data-testid="accept-all-confirmed"
          >
            Confirm all evidence-backed items
          </button>
        </div>
      )}

      <PairActions
        count={pairIds.length}
        onMarkDisputed={handleMarkDisputed}
        onMerge={handleMerge}
        onCancel={() => setPairIds([])}
      />

      {filtered.length === 0 ? (
        <div className="empty-state" style={{ marginTop: 14 }}>
          No review decisions match this filter.
        </div>
      ) : (
        <div className="decision-rows" data-testid="decision-list">
          {filtered.map((d) => (
            <DecisionRow
              key={d.id}
              decision={d}
              isExpanded={state.selectedDecisionId === d.id}
              isPaired={pairIds.includes(d.id)}
              onSelect={handleSelectRow}
              onTogglePair={handleTogglePair}
              {...(onOpenMobileSource ? { onOpenMobileSource } : {})}
            />
          ))}
        </div>
      )}
    </section>
  );
}
