import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createAnalysisClient, type AnalysisClient } from '../adapters/analysisClient';
import { createBrowserClipboardAdapter, type ClipboardAdapter } from '../adapters/clipboard';
import { createIntlSegmenter } from '../adapters/segmentation';
import { validateSourceInput } from '../domain/evidence';
import type { AnalysisResult, ProfileId, SegmenterAdapter } from '../domain/types';
import { analyzeRequest } from '../engine/analyze';
import { getProfileVersion } from '../profiles/registry';
import { loadProfile } from '../profiles/schema';
import type { ReviewAction, ReviewState } from '../review/actions';
import { createInitialReviewState, reviewReducer } from '../review/reducer';
import { isUnchangedReanalysis } from '../review/snapshot';
import { createDraftRepository, createIndexedDbBackend, type DraftRepository } from '../storage/draftRepository';
import { useAnalysisRun } from './useAnalysisRun';
import { useDraftRecovery, type DraftRecovery } from './useDraftRecovery';

export interface ReviewContextValue {
  state: ReviewState;
  dispatch: React.Dispatch<ReviewAction>;
  runAnalysis: (sourceOverride?: string, profileOverride?: ProfileId, navigateToReview?: boolean) => AnalysisResult | null;
  requestAssistedRun: () => void;
  cancelAssistedRun: () => void;
  /** Restore the review that the last changed rerun replaced. Aborts any AI work first. */
  undoReanalysis: () => void;
  /** Opt-in saving of the draft on this device, and restoring it. */
  recovery: DraftRecovery;
  consentModalOpen: boolean;
  setConsentModalOpen: (open: boolean) => void;
  privacyModalOpen: boolean;
  setPrivacyModalOpen: (open: boolean) => void;
  clipboard: ClipboardAdapter;
  segmenter: SegmenterAdapter;
  focusSourceRef: React.MutableRefObject<HTMLElement | null>;
  lastFocusedDecisionRef: React.MutableRefObject<string | null>;
  jumpToSource: () => void;
  returnToItem: () => void;
}

const ReviewContext = createContext<ReviewContextValue | null>(null);

export interface ReviewProviderProps {
  children: React.ReactNode;
  segmenter?: SegmenterAdapter;
  clipboard?: ClipboardAdapter;
  analysisClient?: AnalysisClient;
  draftRepository?: DraftRepository;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function ReviewProvider({ children, segmenter, clipboard, analysisClient, draftRepository }: ReviewProviderProps) {
  const [state, dispatch] = useReducer(reviewReducer, undefined, () => createInitialReviewState(1));
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);

  const segmenterAdapter = useMemo(() => segmenter ?? createIntlSegmenter(), [segmenter]);
  const clipboardAdapter = useMemo(() => clipboard ?? createBrowserClipboardAdapter(), [clipboard]);
  const apiClient = useMemo(() => analysisClient ?? createAnalysisClient(), [analysisClient]);

  const { startAssistedRun, cancelRun, cancelUnlessCurrent } = useAnalysisRun(apiClient, dispatch);

  const repository = useMemo(
    () =>
      draftRepository ??
      createDraftRepository(createIndexedDbBackend(), {
        validation: () => ({ now: Date.now(), profileVersion: getProfileVersion }),
      }),
    [draftRepository],
  );
  const recovery = useDraftRecovery({ repository, state, dispatch, cancelRun });

  const focusSourceRef = useRef<HTMLElement | null>(null);
  const lastFocusedDecisionRef = useRef<string | null>(null);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (state.hasWork) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [state.hasWork]);

  // A08 fix: cancel any in-flight AI request whenever session clears, mode switches to local, or source/profile becomes stale.
  useEffect(() => {
    if (state.isStale || state.analyzedSource === null || state.analysisMode === 'local') {
      cancelRun();
    }
  }, [state.isStale, state.analyzedSource, state.sessionId, state.analysisMode, cancelRun]);

  // A run only survives while the review it was started for is still the open one (source, profile, session).
  useEffect(() => {
    cancelUnlessCurrent({
      sessionId: state.sessionId,
      revision: state.revision,
      profileId: state.analyzedProfileId,
      profileVersion: state.analyzedProfileVersion,
    });
  }, [state.sessionId, state.revision, state.analyzedProfileId, state.analyzedProfileVersion, cancelUnlessCurrent]);

  const runAnalysis = useCallback(
    (sourceOverride?: string, profileOverride?: ProfileId, navigateToReview = false): AnalysisResult | null => {
      cancelRun();
      const targetSource = sourceOverride !== undefined ? sourceOverride : state.draftSource;
      const targetProfileId = profileOverride ?? state.profileId;
      const activeSession = state.sessionId;

      const validation = validateSourceInput(targetSource);
      if (!validation.ok) {
        dispatch({
          type: 'SET_ERROR',
          sessionId: activeSession,
          message: validation.message ?? 'Invalid source text.',
          code: validation.errorCode ?? 'VALIDATION_ERROR',
        });
        return null;
      }

      const loadedProfile = loadProfile(targetProfileId);
      if (!loadedProfile.ok) {
        dispatch({
          type: 'SET_ERROR',
          sessionId: activeSession,
          message: loadedProfile.message,
          code: loadedProfile.code,
        });
        return null;
      }

      // H08 fix: reuse identical source/profile/version snapshot instead of wiping existing approvals & notes!
      if (
        isUnchangedReanalysis(
          {
            analyzedSource: state.analyzedSource,
            isStale: state.isStale,
            analyzedProfileId: state.analyzedProfileId,
            analyzedProfileVersion: state.analyzedProfileVersion,
          },
          targetSource,
          loadedProfile.profile.id,
          loadedProfile.profile.version,
        )
      ) {
        if (navigateToReview) {
          dispatch({ type: 'SET_VIEW', sessionId: activeSession, view: 'review' });
        }
        dispatch({
          type: 'ANNOUNCE',
          sessionId: activeSession,
          message: 'Message and project type are unchanged. Kept your existing review decisions.',
        });
        return null;
      }

      try {
        const nextRevision = state.revision + 1;
        let seq = state.nextDecisionSeq;
        const nextId = () => `d-${nextRevision}-${++seq}`;

        const result = analyzeRequest({
          source: targetSource,
          revision: nextRevision,
          profile: loadedProfile.profile,
          segmenter: segmenterAdapter,
          nextId,
        });

        dispatch({
          type: 'ANALYZE_COMMIT',
          sessionId: activeSession,
          source: targetSource,
          result,
          nextSeq: seq,
          navigateToReview,
        });
        return result;
      } catch {
        dispatch({
          type: 'SET_ERROR',
          sessionId: activeSession,
          message:
            'Analysis failed unexpectedly (code: ANALYSIS_ERROR). Your input is preserved. Try again or continue manually.',
          code: 'ANALYSIS_ERROR',
        });
        return null;
      }
    },
    [
      cancelRun,
      state.draftSource,
      state.profileId,
      state.sessionId,
      state.revision,
      state.nextDecisionSeq,
      state.isStale,
      state.analyzedSource,
      state.analyzedProfileId,
      state.analyzedProfileVersion,
      segmenterAdapter,
    ],
  );

  const requestAssistedRun = useCallback(() => {
    setConsentModalOpen(false);
    // H10 fix: ALWAYS navigate to 02 Review in both branches of requestAssistedRun!
    if (state.analyzedSource === null || state.isStale) {
      const localResult = runAnalysis(undefined, undefined, true);
      if (!localResult) return;
      void startAssistedRun({
        sessionId: state.sessionId,
        revision: localResult.revision,
        profileId: localResult.profileId,
        profileVersion: localResult.profileVersion,
        source: state.draftSource,
        consented: true,
        localDecisions: localResult.decisions,
      });
      return;
    }

    dispatch({ type: 'SET_VIEW', sessionId: state.sessionId, view: 'review' });
    const decisions = state.orderedIds.map((id) => state.byId[id]).filter((d): d is NonNullable<typeof d> => Boolean(d));
    void startAssistedRun({
      sessionId: state.sessionId,
      revision: state.revision,
      profileId: state.analyzedProfileId ?? state.profileId,
      profileVersion: state.analyzedProfileVersion ??
        state.profileVersion ??
        getProfileVersion(state.analyzedProfileId ?? state.profileId) ??
        '',
      source: state.analyzedSource,
      consented: true,
      localDecisions: decisions,
    });
  }, [runAnalysis, startAssistedRun, state]);

  const cancelAssistedRun = useCallback(() => {
    cancelRun();
    dispatch({ type: 'KEEP_LOCAL', sessionId: state.sessionId });
  }, [cancelRun, state.sessionId]);

  const undoReanalysis = useCallback(() => {
    // Abort first: the restored review gets a fresh session, so even a late result cannot attach to it.
    cancelRun();
    dispatch({ type: 'UNDO_REANALYSIS', sessionId: state.sessionId });
  }, [cancelRun, state.sessionId]);

  const jumpToSource = useCallback(() => {
    const el = focusSourceRef.current;
    if (el) {
      el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      el.focus();
    }
  }, []);

  const returnToItem = useCallback(() => {
    const id = lastFocusedDecisionRef.current ?? state.selectedDecisionId;
    if (!id) return;
    const el = document.getElementById(`decision-card-${id}`);
    if (el) {
      el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      el.focus();
    }
  }, [state.selectedDecisionId]);

  const value = useMemo<ReviewContextValue>(
    () => ({
      state,
      dispatch,
      runAnalysis,
      requestAssistedRun,
      cancelAssistedRun,
      undoReanalysis,
      recovery,
      consentModalOpen,
      setConsentModalOpen,
      privacyModalOpen,
      setPrivacyModalOpen,
      clipboard: clipboardAdapter,
      segmenter: segmenterAdapter,
      focusSourceRef,
      lastFocusedDecisionRef,
      jumpToSource,
      returnToItem,
    }),
    [
      state,
      runAnalysis,
      requestAssistedRun,
      cancelAssistedRun,
      undoReanalysis,
      recovery,
      consentModalOpen,
      privacyModalOpen,
      clipboardAdapter,
      segmenterAdapter,
      jumpToSource,
      returnToItem,
    ],
  );

  return <ReviewContext.Provider value={value}>{children}</ReviewContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useReview(): ReviewContextValue {
  const ctx = useContext(ReviewContext);
  if (!ctx) {
    throw new Error('useReview must be used within a ReviewProvider.');
  }
  return ctx;
}
