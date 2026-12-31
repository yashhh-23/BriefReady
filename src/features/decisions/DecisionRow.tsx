import type { Decision } from '../../domain/types';
import { formatTopicLabel, getDisplayWording } from '../../review/selectors';
import { DecisionInspector } from './DecisionInspector';

export interface DecisionRowProps {
  decision: Decision;
  isExpanded: boolean;
  isPaired: boolean;
  onSelect: (decision: Decision) => void;
  onTogglePair: (id: string) => void;
  onOpenMobileSource?: () => void;
}

function getRowVisual(d: Decision): { tone: string; icon: string; status: string } {
  if (d.review === 'dismissed') return { tone: 'dismissed', icon: '–', status: 'Dismissed' };
  if (d.polarityConflict) return { tone: 'unclear', icon: '!', status: 'Conflict' };
  if (d.disputed) return { tone: 'unclear', icon: '!', status: 'Disputed' };
  if (d.unsupportedEdit) return { tone: 'unclear', icon: '!', status: 'Unverified edit' };
  if (d.finding.kind === 'missing') return { tone: 'missing', icon: '?', status: 'Missing' };
  if (d.finding.kind === 'unclear') return { tone: 'unclear', icon: '?', status: 'Unclear' };
  if (d.finding.scope === 'excluded') return { tone: 'excluded', icon: '✓', status: 'Excluded' };
  return { tone: 'confirmed', icon: '✓', status: d.review === 'accepted' ? 'Confirmed' : 'Pending' };
}

function getRowTitle(d: Decision): string {
  if (d.finding.kind === 'missing') {
    const label = formatTopicLabel(d);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  const wording = getDisplayWording(d);
  return wording.replace(/^Excluded:\s*/i, '');
}

export function DecisionRow({
  decision,
  isExpanded,
  isPaired,
  onSelect,
  onTogglePair,
  onOpenMobileSource,
}: DecisionRowProps) {
  const visual = getRowVisual(decision);
  const title = getRowTitle(decision);

  return (
    <article
      id={`decision-card-${decision.id}`}
      tabIndex={-1}
      className={`decision-row ${isExpanded ? 'expanded' : ''} ${decision.review === 'dismissed' ? 'dismissed' : ''}`}
      data-testid={`decision-card-${decision.id}`}
      data-reason-code={decision.finding.reasonCode}
      data-review={decision.review}
      data-kind={decision.finding.kind}
    >
      <button
        type="button"
        className="decision-row-btn"
        aria-expanded={isExpanded}
        onClick={() => onSelect(decision)}
      >
        <span className={`row-icon ${visual.tone}`} aria-hidden="true">
          {visual.icon}
        </span>
        <span>
          {title}
          {isPaired && <span className="row-pending-dot">· paired</span>}
          {decision.origin !== 'auto' && <span className="row-pending-dot">· {decision.reviewerAdded ? 'reviewer-added' : decision.origin}</span>}
        </span>
        <span className={`row-status ${visual.tone}`}>{visual.status}</span>
      </button>

      {isExpanded && (
        <DecisionInspector
          decision={decision}
          isPaired={isPaired}
          onTogglePair={onTogglePair}
          {...(onOpenMobileSource ? { onOpenMobileSource } : {})}
        />
      )}
    </article>
  );
}
