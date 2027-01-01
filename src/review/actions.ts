import type {
  AiRunBanner,
  AnalysisMode,
  AnalysisResult,
  Decision,
  Diagnostic,
  FeaturePhrase,
  OutputMode,
  ProfileId,
  QuestionCategory,
  ScopePolarity,
  Span,
  StagedSuggestion,
  UnclassifiedSentence,
} from '../domain/types';
import type { RestorableDraft } from './restore';
import type { UndoRecord } from './snapshot';
import type { AnswerPreviewResult } from './answerPreview';

type WorkspaceView = 'request' | 'review' | 'output';

export interface ReviewState {
  sessionId: number;
  view: WorkspaceView;
  analysisMode: AnalysisMode;
  /** The draft text currently inside the intake textarea. */
  draftSource: string;
  /** The immutable snapshot of the source text that the current decisions refer to. */
  analyzedSource: string | null;
  /** Immutable profile metadata captured at analysis time (P0 fix #2). */
  analyzedProfileId: ProfileId | null;
  analyzedProfileVersion: string | null;
  revision: number;
  /** Derived staleness: true if source, profileId, or profileVersion differs from analyzed snapshot. */
  isStale: boolean;
  /** Selected profile ID (can be overridden manually before or after analysis). */
  profileId: ProfileId;
  profileVersion: string | null;
  suggestedProfile: ProfileId | null;
  /** Session-local monotonically increasing ID counter for decisions. */
  nextDecisionSeq: number;
  orderedIds: string[];
  byId: Record<string, Decision>;
  /** Custom user order for open questions (array of decision IDs). */
  questionOrder: string[];
  /** Currently selected decision ID for source highlight & inspector. */
  selectedDecisionId: string | null;
  /** Currently selected evidence range in source view. */
  activeSpan: Span | null;
  unclassified: UnclassifiedSentence[];
  /** Possible requirements from the analysed revision that no review item covered at analysis time. */
  coveragePhrases: FeaturePhrase[];
  /** Coverage item IDs the reviewer set aside. Per revision, recoverable, never part of any output. */
  ignoredCoverageIds: string[];
  diagnostics: Diagnostic[];
  truncatedMatches: boolean;
  segmenterKind: 'intl' | 'fallback' | null;
  lastDurationMs: number | null;
  /** Async hybrid AI run state & non-destructive staged proposals. */
  activeRunId: string | null;
  aiBanner: AiRunBanner;
  stagedSuggestions: StagedSuggestion[];
  /** Validation or runtime error message displayed cleanly in intake. */
  error: string | null;
  /** Live announcement string for screen readers. */
  announcement: string;
  /** Output view mode (brief / checklist / questions / combined). */
  outputMode: OutputMode;
  /** Whether the user has unsaved edits/review work worth guarding on clear or unload. */
  hasWork: boolean;
  /** Last analysis error code (never logs raw text). */
  lastErrorCode: string | null;
  /** The one previous review kept after a changed rerun. In memory only, never persisted, never chained. */
  undo: UndoRecord | null;
}

export type ReviewAction =
  | { type: 'SET_VIEW'; sessionId: number; view: WorkspaceView }
  | { type: 'SET_ANALYSIS_MODE'; sessionId: number; mode: AnalysisMode }
  | { type: 'SET_DRAFT_SOURCE'; sessionId: number; value: string }
  | { type: 'SET_PROFILE'; sessionId: number; profileId: ProfileId; profileVersion?: string }
  | { type: 'SET_ERROR'; sessionId: number; message: string | null; code?: string }
  | {
      type: 'ANALYZE_COMMIT';
      sessionId: number;
      source: string;
      result: AnalysisResult;
      nextSeq: number;
      navigateToReview?: boolean;
    }
  | { type: 'CANCEL_SOURCE_CHANGE'; sessionId: number }
  | { type: 'UNDO_REANALYSIS'; sessionId: number }
  | {
      type: 'APPLY_ANSWER_PREVIEW';
      sessionId: number;
      preview: AnswerPreviewResult;
      actualReplyConfirmed: boolean;
    }
  | { type: 'AI_REQUESTED'; sessionId: number; runId: string }
  | {
      type: 'AI_STAGED';
      sessionId: number;
      runId: string;
      revision: number;
      profileId: ProfileId;
      profileVersion: string;
      banner: AiRunBanner;
      suggestions: StagedSuggestion[];
    }
  | {
      type: 'AI_FAILED';
      sessionId: number;
      runId: string;
      banner: AiRunBanner;
    }
  | { type: 'APPLY_SUGGESTION'; sessionId: number; suggestionId: string }
  | { type: 'DISMISS_SUGGESTION'; sessionId: number; suggestionId: string }
  | { type: 'KEEP_LOCAL'; sessionId: number }
  | { type: 'SELECT_DECISION'; sessionId: number; decisionId: string | null; span?: Span | null }
  | { type: 'SELECT_EVIDENCE'; sessionId: number; span: Span }
  | {
      type: 'ADD_MANUAL_DECISION';
      sessionId: number;
      span: Span;
      field: string;
      subject: string;
      /** Reviewer phase. Ignored unless `phaseOverride` is true; otherwise the phase is inherited from the selected clause. */
      phase?: string;
      phaseOverride?: boolean;
      status: 'included' | 'excluded' | 'unclear';
      value: string;
      category: QuestionCategory;
      reason?: string;
      /** When an equivalent row exists: 'attach' (default) adds the quote to it, 'separate' adds a new row anyway. */
      duplicate?: 'attach' | 'separate';
    }
  | {
      type: 'ADD_COVERAGE_ITEM';
      sessionId: number;
      itemId: string;
      /** Defaults to the phrase's own stance, so a question or exclusion is never added as an inclusion. */
      status?: 'included' | 'excluded' | 'unclear';
      duplicate?: 'attach' | 'separate';
    }
  | { type: 'IGNORE_COVERAGE'; sessionId: number; itemId: string }
  | { type: 'RESTORE_COVERAGE'; sessionId: number; itemId: string }
  | { type: 'ACCEPT'; sessionId: number; decisionId: string }
  | { type: 'ACCEPT_ALL_CONFIRMED'; sessionId: number }
  | { type: 'MARK_UNCLEAR'; sessionId: number; decisionId: string; reason?: string }
  | { type: 'CHANGE_SCOPE'; sessionId: number; decisionId: string; scope: ScopePolarity }
  | { type: 'DISMISS'; sessionId: number; decisionId: string }
  | { type: 'REOPEN'; sessionId: number; decisionId: string }
  | { type: 'EDIT_VALUE'; sessionId: number; decisionId: string; value: string }
  | { type: 'SET_NOTE'; sessionId: number; decisionId: string; note: string }
  | { type: 'EDIT_QUESTION'; sessionId: number; decisionId: string; text: string }
  | { type: 'HIDE_QUESTION'; sessionId: number; decisionId: string; hidden: boolean }
  | { type: 'MOVE_QUESTION'; sessionId: number; decisionId: string; direction: 'up' | 'down' }
  | { type: 'MARK_DISPUTED'; sessionId: number; firstId: string; secondId: string; questionText?: string }
  | { type: 'SPLIT_DECISION'; sessionId: number; decisionId: string; parts: string[] }
  | { type: 'MERGE_DECISIONS'; sessionId: number; primaryId: string; secondaryId: string }
  | { type: 'SET_OUTPUT_MODE'; sessionId: number; mode: OutputMode }
  | { type: 'ANNOUNCE'; sessionId: number; message: string }
  | { type: 'RESTORE_DRAFT'; draft: RestorableDraft }
  | { type: 'CLEAR' };
