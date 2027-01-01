import type {
  Decision,
  Diagnostic,
  FeaturePhrase,
  OutputMode,
  ProfileId,
  UnclassifiedSentence,
} from '../domain/types';

/**
 * A draft that passed storage validation and is ready to become a fresh local review.
 *
 * This is a separate type from the undo snapshot on purpose: it never carries private notes,
 * staged suggestions, consent or any other state that must not survive a restore.
 */
export interface RestorableDraft {
  draftSource: string;
  profileId: ProfileId;
  profileVersion: string | null;
  /** Null restores only the message text as an unreviewed draft. */
  analysis: null | {
    analyzedSource: string;
    analyzedProfileId: ProfileId;
    analyzedProfileVersion: string;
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
    suggestedProfile: ProfileId | null;
  };
}
