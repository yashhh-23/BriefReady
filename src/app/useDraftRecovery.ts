import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewAction, ReviewState } from '../review/actions';
import type { RestorableDraft } from '../review/restore';
import type { DraftRepository, LoadResult } from '../storage/draftRepository';
import { projectDraft, type DraftSummary, type PersistedDraft } from '../storage/draftSchema';

/** Quiet period after the last meaningful change before a save starts. */
export const SAVE_DEBOUNCE_MS = 750;

export type SaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'conflict' | 'paused';

export interface SavedDraftOffer {
  kind: 'full' | 'unreviewed';
  summary: DraftSummary;
}

export interface DraftRecovery {
  /** True once the person opted in. Nothing is written before that. */
  enabled: boolean;
  status: SaveStatus;
  /** Set only after a storage transaction completed. */
  savedAt: number | null;
  offer: SavedDraftOffer | null;
  /** A saved draft was unreadable or expired and has been removed. */
  purgedNotice: 'expired' | 'corrupt' | null;
  /** Deleting from this device failed, so the draft may still be there. */
  deleteFailed: boolean;
  enable: () => void;
  /** Turns saving off and deletes the saved draft. */
  disable: () => void;
  retry: () => void;
  restore: () => void;
  /** Deletes the saved draft without restoring it. Saving stays off. */
  startFresh: () => void;
  /** Another tab saved a newer draft: replace it with this tab's review. */
  replaceNewer: () => void;
  /** Another tab saved a newer draft: stop saving from this tab and keep the stored one. */
  pauseSaving: () => void;
  dismissNotice: () => void;
}

interface Options {
  repository: DraftRepository;
  state: ReviewState;
  dispatch: React.Dispatch<ReviewAction>;
  /** Aborts any AI request before a restore replaces the review. */
  cancelRun: () => void;
}

type Found = Extract<LoadResult, { kind: 'found' }>;

export function useDraftRecovery({ repository, state, dispatch, cancelRun }: Options): DraftRecovery {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [offer, setOffer] = useState<SavedDraftOffer | null>(null);
  const [purgedNotice, setPurgedNotice] = useState<'expired' | 'corrupt' | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);

  const enabledRef = useRef(false);
  const statusRef = useRef<SaveStatus>('idle');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PersistedDraft | null>(null);
  /** Serialized form of the newest draft that was scheduled, saved or being saved. Null when nothing is stored or queued. */
  const lastKeyRef = useRef<string | null>(null);
  const foundRef = useRef<Found | null>(null);

  const updateStatus = useCallback((next: SaveStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const runSave = useCallback(
    (force: boolean) => {
      cancelTimer();
      const draft = pendingRef.current;
      if (!draft || !enabledRef.current) return;
      updateStatus('saving');
      repository.save(draft, { force }).then(
        (result) => {
          if (!enabledRef.current) return;
          if (result.kind === 'saved') {
            setSavedAt(result.savedAt);
            updateStatus(timerRef.current !== null ? 'pending' : 'saved');
          } else if (result.kind === 'conflict') {
            updateStatus('conflict');
          }
        },
        () => {
          if (enabledRef.current) updateStatus('error');
        },
      );
    },
    [repository, cancelTimer, updateStatus],
  );

  // Look for a saved draft once when the app opens. This read never creates the database and purges bad records.
  useEffect(() => {
    let live = true;
    repository.load().then(
      (result) => {
        if (!live) return;
        if (result.kind === 'purged') {
          setPurgedNotice(result.reason);
        } else if (result.kind === 'found') {
          foundRef.current = result;
          setOffer({
            kind: result.validation.status === 'valid' ? 'full' : 'unreviewed',
            summary: result.validation.summary,
          });
        }
      },
      () => {
        // Storage is unavailable. Review keeps working in memory and the failure shows up only if the person opts in.
      },
    );
    return () => {
      live = false;
    };
  }, [repository]);

  // Schedule saves for meaningful changes. Does nothing at all before opt-in.
  useEffect(() => {
    if (!enabled) return;
    const draft = projectDraft(state);
    if (draft === null) {
      // The request was cleared or emptied: remove what was saved and cancel anything queued.
      if (lastKeyRef.current !== null) {
        cancelTimer();
        pendingRef.current = null;
        lastKeyRef.current = null;
        updateStatus('idle');
        setSavedAt(null);
        repository.clear().then(
          () => setDeleteFailed(false),
          () => setDeleteFailed(true),
        );
      }
      return;
    }
    const key = JSON.stringify(draft);
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;
    pendingRef.current = draft;
    if (statusRef.current === 'conflict' || statusRef.current === 'paused') return;
    cancelTimer();
    updateStatus('pending');
    timerRef.current = setTimeout(() => runSave(false), SAVE_DEBOUNCE_MS);
  }, [enabled, state, repository, cancelTimer, runSave, updateStatus]);

  // Best-effort flush when the tab is hidden or closing.
  useEffect(() => {
    if (!enabled) return;
    const flush = () => {
      if (timerRef.current !== null) runSave(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [enabled, runSave]);

  useEffect(() => cancelTimer, [cancelTimer]);

  const deleteStored = useCallback((): Promise<boolean> => {
    cancelTimer();
    pendingRef.current = null;
    lastKeyRef.current = null;
    setSavedAt(null);
    return repository.clear().then(
      () => {
        setDeleteFailed(false);
        return true;
      },
      () => {
        setDeleteFailed(true);
        return false;
      },
    );
  }, [repository, cancelTimer]);

  const enable = useCallback(() => {
    enabledRef.current = true;
    lastKeyRef.current = null;
    setDeleteFailed(false);
    updateStatus('idle');
    setEnabled(true);
  }, [updateStatus]);

  const disable = useCallback(() => {
    enabledRef.current = false;
    setEnabled(false);
    updateStatus('idle');
    void deleteStored();
  }, [deleteStored, updateStatus]);

  const retry = useCallback(() => {
    if (statusRef.current === 'error' && pendingRef.current) runSave(false);
  }, [runSave]);

  const restore = useCallback(() => {
    const found = foundRef.current;
    if (!found) return;
    // Abort any AI work first. The restore itself starts a fresh local session and sends nothing.
    cancelRun();
    cancelTimer();
    const restorable: RestorableDraft = found.validation.restorable;
    repository.adopt(found.header);
    foundRef.current = null;
    setOffer(null);
    enabledRef.current = true;
    lastKeyRef.current = null;
    pendingRef.current = null;
    updateStatus('idle');
    setEnabled(true);
    dispatch({ type: 'RESTORE_DRAFT', draft: restorable });
  }, [cancelRun, cancelTimer, dispatch, repository, updateStatus]);

  const startFresh = useCallback(() => {
    enabledRef.current = false;
    setEnabled(false);
    updateStatus('idle');
    void deleteStored().then((ok) => {
      if (ok) {
        foundRef.current = null;
        setOffer(null);
      }
    });
  }, [deleteStored, updateStatus]);

  const replaceNewer = useCallback(() => {
    if (statusRef.current === 'conflict') runSave(true);
  }, [runSave]);

  const pauseSaving = useCallback(() => {
    cancelTimer();
    updateStatus('paused');
  }, [cancelTimer, updateStatus]);

  const dismissNotice = useCallback(() => setPurgedNotice(null), []);

  return useMemo(
    () => ({
      enabled,
      status,
      savedAt,
      offer,
      purgedNotice,
      deleteFailed,
      enable,
      disable,
      retry,
      restore,
      startFresh,
      replaceNewer,
      pauseSaving,
      dismissNotice,
    }),
    [enabled, status, savedAt, offer, purgedNotice, deleteFailed, enable, disable, retry, restore, startFresh, replaceNewer, pauseSaving, dismissNotice],
  );
}
