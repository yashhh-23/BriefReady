import { useReview } from '../../app/ReviewProvider';

function describeAge(savedAt: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - savedAt) / 60_000));
  if (minutes < 1) return 'less than a minute ago';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}

/**
 * Opt-in control and status for saving a draft on this device, plus the restore offer.
 * Nothing here shows message text: the offer states only when it was saved and how many items it holds.
 */
export function RecoveryBanner() {
  const { recovery, state } = useReview();
  const { offer, enabled, status } = recovery;

  return (
    <section aria-label="Draft saving on this device" data-testid="recovery-region" style={{ marginBottom: 16 }}>
      {offer && (
        <div className="banner banner-info" role="status" data-testid="recovery-offer" style={{ marginBottom: 12 }}>
          <span>
            <strong>A draft was saved on this device {describeAge(offer.summary.savedAt)}.</strong>{' '}
            {offer.kind === 'full'
              ? `It holds ${offer.summary.decisionCount} review item${offer.summary.decisionCount === 1 ? '' : 's'}. Private notes were not saved and AI assistance stays off.`
              : 'The review rules changed since then, so only the message can come back, as an unreviewed draft.'}
            {state.hasWork && ' Restoring replaces what is open now.'}
          </span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm btn-primary" onClick={recovery.restore} data-testid="recovery-restore">
              {offer.kind === 'full' ? 'Restore' : 'Restore message'}
            </button>
            <button type="button" className="btn btn-sm btn-danger" onClick={recovery.startFresh} data-testid="recovery-delete">
              Delete and start fresh
            </button>
          </span>
        </div>
      )}

      {recovery.purgedNotice && (
        <div className="banner banner-info" role="status" data-testid="recovery-purged">
          <span>
            {recovery.purgedNotice === 'expired'
              ? 'A saved draft on this device expired after 24 hours and was removed.'
              : 'A saved draft on this device could not be read and was removed.'}
          </span>
          <button type="button" className="btn btn-sm" onClick={recovery.dismissNotice}>
            Dismiss
          </button>
        </div>
      )}

      {recovery.deleteFailed && (
        <div className="banner banner-error" role="alert" data-testid="recovery-delete-failed">
          <span>
            Could not delete the saved draft. It may still be on this device. Check that browser storage is available and try again.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={offer ? recovery.startFresh : recovery.disable}
            data-testid="recovery-delete-retry"
          >
            Try deleting again
          </button>
        </div>
      )}

      {status === 'conflict' && (
        <div className="banner banner-warning" role="alert" data-testid="recovery-conflict">
          <span>
            A different draft is already saved on this device, from another tab or an earlier visit. Replacing it discards that version.
          </span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={recovery.replaceNewer} data-testid="recovery-replace">
              Replace saved draft
            </button>
            <button type="button" className="btn btn-sm" onClick={recovery.pauseSaving} data-testid="recovery-pause">
              Stop saving in this tab
            </button>
          </span>
        </div>
      )}

      {status === 'error' && (
        <div className="banner banner-error" role="alert" data-testid="recovery-error">
          <span>Could not save on this device. Your review is still open here, but it is not saved.</span>
          <button type="button" className="btn btn-sm" onClick={recovery.retry} data-testid="recovery-retry">
            Retry saving
          </button>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, fontSize: 13 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => (e.target.checked ? recovery.enable() : recovery.disable())}
            data-testid="draft-save-toggle"
          />
          Save drafts on this device
        </label>
        {!enabled && (
          <span data-testid="draft-save-help">
            Off by default. Saves your message and review in this browser for 24 hours after your last save. Do not turn
            this on for a shared or public computer. Private notes are never saved.
          </span>
        )}
        {enabled && (
          <span role="status" aria-live="polite" data-testid="draft-save-status">
            {status === 'saved' && 'Saved on this device'}
            {(status === 'pending' || status === 'saving') && 'Saving...'}
            {status === 'paused' && 'Saving is paused in this tab'}
            {status === 'idle' && 'Saving is on. Nothing to save yet.'}
          </span>
        )}
      </div>
    </section>
  );
}
