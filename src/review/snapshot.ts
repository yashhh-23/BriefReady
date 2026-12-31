import type { Decision, Diagnostic, FeaturePhrase, OutputMode, ProfileId, UnclassifiedSentence } from '../domain/types';
import type { ReviewState } from './actions';
import { selectQuestionPartition } from './questionGroups';

/**
 * Everything needed to bring one analysed review back exactly as it was, and nothing else.
 *
 * The field list is explicit on purpose. Transient UI state (view, selection, errors), AI state
 * (active run, staged suggestions, banner), consent, the draft textarea and any earlier undo
 * record are never included, so an undo chain cannot form and nothing here can leak a request.
 *
 * `byId` still carries private notes. The snapshot only ever lives in memory; whoever persists a
 * draft must project its own allowlist instead of reusing this type.
 *
 * `coveragePhrases` and `ignoredCoverageIds` belong to the snapshot because coverage items point at
 * spans of this exact source revision. Restoring decisions without them would leave a panel that
 * describes a different message. Ignored IDs are only meaningful within this revision.
 */
export interface ReviewSnapshot {
  analyzedSource: string;
  analyzedProfileId: ProfileId | null;
  analyzedProfileVersion: string | null;
  revision: number;
  nextDecisionSeq: number;
  orderedIds: string[];
  byId: Record<string, Decision>;
  questionOrder: string[];
  outputMode: OutputMode;
  diagnostics: Diagnostic[];
  unclassified: UnclassifiedSentence[];
  coveragePhrases: FeaturePhrase[];
  ignoredCoverageIds: string[];
  truncatedMatches: boolean;
  segmenterKind: 'intl' | 'fallback' | null;
  lastDurationMs: number | null;
  suggestedProfile: ProfileId | null;
}

/** The previous review plus references that identify the review that replaced it. */
export interface UndoRecord {
  snapshot: ReviewSnapshot;
  /** Object identities of the replacing review as committed. Any reducer edit swaps them, which marks new work. */
  baseline: {
    byId: ReviewState['byId'];
    orderedIds: string[];
    questionOrder: string[];
    ignoredCoverageIds: string[];
  };
}

export function takeReviewSnapshot(state: ReviewState): ReviewSnapshot | null {
  if (state.analyzedSource === null) return null;
  return {
    analyzedSource: state.analyzedSource,
    analyzedProfileId: state.analyzedProfileId,
    analyzedProfileVersion: state.analyzedProfileVersion,
    revision: state.revision,
    nextDecisionSeq: state.nextDecisionSeq,
    orderedIds: state.orderedIds,
    byId: state.byId,
    questionOrder: state.questionOrder,
    outputMode: state.outputMode,
    diagnostics: state.diagnostics,
    unclassified: state.unclassified,
    coveragePhrases: state.coveragePhrases,
    ignoredCoverageIds: state.ignoredCoverageIds,
    truncatedMatches: state.truncatedMatches,
    segmenterKind: state.segmenterKind,
    lastDurationMs: state.lastDurationMs,
    suggestedProfile: state.suggestedProfile,
  };
}

export function makeUndoRecord(snapshot: ReviewSnapshot, committed: ReviewState): UndoRecord {
  return {
    snapshot,
    baseline: {
      byId: committed.byId,
      orderedIds: committed.orderedIds,
      questionOrder: committed.questionOrder,
      ignoredCoverageIds: committed.ignoredCoverageIds,
    },
  };
}

/** The state fields an undo puts back. The caller adds the fresh session and clears AI and UI state. */
export function restoreFromSnapshot(snapshot: ReviewSnapshot): Pick<
  ReviewState,
  | 'draftSource'
  | 'analyzedSource'
  | 'analyzedProfileId'
  | 'analyzedProfileVersion'
  | 'profileId'
  | 'profileVersion'
  | 'revision'
  | 'nextDecisionSeq'
  | 'orderedIds'
  | 'byId'
  | 'questionOrder'
  | 'outputMode'
  | 'diagnostics'
  | 'unclassified'
  | 'coveragePhrases'
  | 'ignoredCoverageIds'
  | 'truncatedMatches'
  | 'segmenterKind'
  | 'lastDurationMs'
  | 'suggestedProfile'
> {
  return {
    draftSource: snapshot.analyzedSource,
    analyzedSource: snapshot.analyzedSource,
    analyzedProfileId: snapshot.analyzedProfileId,
    analyzedProfileVersion: snapshot.analyzedProfileVersion,
    profileId: snapshot.analyzedProfileId ?? 'website',
    profileVersion: snapshot.analyzedProfileVersion,
    revision: snapshot.revision,
    nextDecisionSeq: snapshot.nextDecisionSeq,
    orderedIds: snapshot.orderedIds,
    byId: snapshot.byId,
    questionOrder: snapshot.questionOrder,
    outputMode: snapshot.outputMode,
    diagnostics: snapshot.diagnostics,
    unclassified: snapshot.unclassified,
    coveragePhrases: snapshot.coveragePhrases,
    ignoredCoverageIds: snapshot.ignoredCoverageIds,
    truncatedMatches: snapshot.truncatedMatches,
    segmenterKind: snapshot.segmenterKind,
    lastDurationMs: snapshot.lastDurationMs,
    suggestedProfile: snapshot.suggestedProfile,
  };
}

export interface ResetCounts {
  approvals: number;
  editedQuestions: number;
}

/** What a changed rerun discards from the current review: approved items and reviewer-edited or hidden questions. */
export function countResetByReanalysis(state: ReviewState): ResetCounts {
  let approvals = 0;
  for (const id of state.orderedIds) {
    if (state.byId[id]?.review === 'accepted') approvals++;
  }
  // Questions are counted as the reviewer sees them: one grouped question is one edit, however many decisions it spans.
  const partition = selectQuestionPartition(state);
  const edited = (ids: string[]) => ids.some((id) => state.byId[id]?.questionOverride !== undefined);
  const editedQuestions =
    partition.hidden.length + partition.visible.filter((g) => edited(g.decisionIds)).length;
  return { approvals, editedQuestions };
}

/** True when the review that replaced the undo snapshot has been edited since, or the draft differs from it. */
export function hasEditsSinceReanalysis(state: ReviewState): boolean {
  const undo = state.undo;
  if (!undo) return false;
  const b = undo.baseline;
  return (
    state.byId !== b.byId ||
    state.orderedIds !== b.orderedIds ||
    state.questionOrder !== b.questionOrder ||
    state.ignoredCoverageIds !== b.ignoredCoverageIds ||
    state.isStale
  );
}

/** An unchanged message, project type and profile version keeps the current review instead of re-running it. */
export function isUnchangedReanalysis(
  state: Pick<ReviewState, 'analyzedSource' | 'isStale' | 'analyzedProfileId' | 'analyzedProfileVersion'>,
  source: string,
  profileId: ProfileId,
  profileVersion: string,
): boolean {
  return (
    state.analyzedSource !== null &&
    !state.isStale &&
    state.analyzedSource === source &&
    state.analyzedProfileId === profileId &&
    state.analyzedProfileVersion === profileVersion
  );
}
