import { MAX_CODE_POINTS } from '../../shared/contracts';

export const MAX_SOURCE_CODE_POINTS = MAX_CODE_POINTS;

export type ProfileId = 'general' | 'website';

export type AnalysisMode = 'local' | 'assisted';

export type ProviderId = 'local' | 'groq' | 'gemini' | 'openrouter';

export type QuestionCategory =
  | 'scope'
  | 'dependencies'
  | 'timing'
  | 'acceptance'
  | 'preferences';

/**
 * Half-open UTF-16 code unit range [start, end) into an immutable source revision.
 */
export interface Span {
  revision: number;
  start: number;
  end: number;
}

export interface Topic {
  field: string;
  subject: string;
  phase: string;
}

export type ScopePolarity = 'included' | 'excluded';

export type Finding =
  | {
      kind: 'missing';
      topic: Topic;
      reason: string;
      reasonCode: string;
      questionTemplate?: string;
    }
  | {
      kind: 'unclear';
      topic: Topic;
      refs: [Span, ...Span[]];
      reason: string;
      reasonCode: string;
      value?: string;
      questionTemplate?: string;
    }
  | {
      kind: 'confirmed';
      topic: Topic;
      refs: [Span, ...Span[]];
      scope: ScopePolarity;
      value: string;
      reasonCode: string;
      explanation?: string;
    };

type ReviewStatus = 'pending' | 'accepted' | 'dismissed';

export interface Decision {
  id: string;
  finding: Finding;
  review: ReviewStatus;
  note?: string;
  /** Optional user override for the wording shown in brief/checklist outputs. */
  editedValue?: string;
  /** Optional user override for the client question prompt. */
  questionOverride?: string;
  /** If true, hide the question prompt only; the unresolved field stays visibly open. */
  questionHidden?: boolean;
  /** Optional manual flag marking competing quotes as disputed. */
  disputed?: boolean;
  /** True when opposite included/excluded claims exist for the same subject & phase (B02). */
  polarityConflict?: boolean;
  /** True when a reviewer edit or split wording is not supported by the attached quote (B05). */
  unsupportedEdit?: boolean;
  /** True for items a reviewer tagged by hand. They never enter bulk evidence approval and need their own confirmation. */
  reviewerAdded?: boolean;
  /** Source order index (first ref start offset or profile order fallback). */
  sourceOrder: number;
  /** Category for Round 2 fixed question ordering. */
  category: QuestionCategory;
  /** Stable identifier for merging/splitting provenance. */
  origin: 'auto' | 'manual' | 'split' | 'merged' | 'disputed';
  /** Which engine/provider(s) proposed or corroborated this finding. */
  provenance?: ProviderId[];
  /** Optional wider clause span providing qualifying context around a narrow focus ref. */
  clauseSpan?: Span;
}

export interface StagedSuggestion {
  id: string;
  provider: Exclude<ProviderId, 'local'>;
  action: 'add' | 'corroborate' | 'flag_unclear' | 'add_gap';
  /** Decision ID this suggestion relates to when corroborating or disagreeing. */
  targetDecisionId?: string;
  /** Version/snapshot wording at staging time so applying never overwrites concurrent human edits. */
  targetValueSnapshot?: string;
  finding: Finding;
  category: QuestionCategory;
  quote: string;
  reason: string;
  questionTemplate?: string;
  clauseSpan?: Span;
  selected: boolean;
}

export interface AiRunBanner {
  status:
    | 'idle'
    | 'pending'
    | 'ready'
    | 'empty_ok'
    | 'unverifiable'
    | 'fallback_local'
    | 'unavailable'
    | 'rate_limited'
    | 'policy_blocked';
  provider: Exclude<ProviderId, 'local'> | null;
  message: string | null;
  reasonCode?: string;
  rejectedCount?: number;
  /** Claims whose quote was found in the source and that passed every evidence check. */
  verifiedCount?: number;
  /** Why claims were rejected, grouped by code. Codes only, never message text. */
  rejectedReasons?: { code: string; count: number }[];
  partialCoverage?: boolean;
}

export interface SentenceSegment {
  text: string;
  start: number;
  end: number;
  lineIndex: number;
}

export interface Token {
  raw: string;
  norm: string;
  start: number;
  end: number;
  sentenceIndex: number;
}

export interface SegmenterAdapter {
  readonly kind: 'intl' | 'fallback';
  segmentSentences(line: string, baseOffset: number, lineIndex: number): SentenceSegment[];
}

export interface Diagnostic {
  code: string;
  severity: 'info' | 'warning';
  message: string;
  span?: Span;
}

export interface UnclassifiedSentence {
  span: Span;
  text: string;
}

interface ProfileField {
  topicKey: string;
  field: string;
  subject: string;
  phase: string;
  label: string;
  category: QuestionCategory;
  question: string;
  missingReason: string;
  requiredWhen:
    | 'always'
    | 'site_request'
    | 'site_needs_scope'
    | 'site_needs_action'
    | 'site_needs_content'
    | 'has_menu'
    | 'has_copy'
    | 'has_photos'
    | 'has_logo'
    | 'has_assets'
    | 'deliverable_known';
  skipIfTopics?: string[];
  skipIfExcluded?: string[];
  skipIfSinglePage?: boolean;
  order: number;
}

interface ProfileDictionaries {
  requestVerbs: string[];
  exclusionTerms: string[];
  contrastTerms: string[];
  conditionalTerms: string[];
  uncertainTerms: string[];
  vagueAdjectives: string[];
  relativeTimeTerms: string[];
  flexibleTimeTerms: string[];
  singlePageTerms: string[];
  siteIndicatorTerms: string[];
  nonSiteIndicatorTerms: string[];
  knownFeatures: Record<string, string>;
  assetTerms: Record<string, string>;
  units: string[];
  /** Named deliverables beyond the built-in patterns ("online store", "annual report"); site=true marks a web deliverable. */
  deliverableAliases: Record<string, { subject: string; site: boolean }>;
  phaseTwoTerms: string[];
  nonEnglishHints: string[];
  promptInjectionHints: string[];
  speakerLabels: string[];
  acceptanceTerms: string[];
}

export interface ReviewProfile {
  id: ProfileId;
  version: string;
  name: string;
  description: string;
  fields: ProfileField[];
  dictionaries: ProfileDictionaries;
}

export interface CandidateFinding {
  topic: Topic;
  kind: 'confirmed' | 'unclear';
  scope?: ScopePolarity;
  value: string;
  reason: string;
  reasonCode: string;
  explanation?: string;
  refs: [Span, ...Span[]];
  clauseSpan?: Span;
  category: QuestionCategory;
  questionTemplate?: string;
  sourceOrder: number;
  provenance?: ProviderId[];
}

/** How a possible requirement should be read if the reviewer adds it: never stronger than the source wording. */
export type PhraseStance = 'included' | 'excluded' | 'unclear';

/**
 * A phrase that looks like a requested item but that no specialized rule matched. It is a review prompt, not a
 * finding: it carries no decision and is never part of bulk approval. The label is always the source slice.
 * Offsets are half-open UTF-16 positions in the analysed revision.
 */
export interface FeaturePhrase {
  start: number;
  end: number;
  /** Request cue that introduced the phrase ("add", "include", "with"), or "list" for a bullet line. */
  cue: string;
  stance: PhraseStance;
  phase: 'launch' | 'phase_two' | 'later';
  /** True when the cue is weak ("with") and only counted because a requested deliverable came first. */
  weak: boolean;
  reason: string;
}

/** An unresolved phrase as shown in the coverage panel. `id` is stable within one revision. */
export interface CoverageItem {
  id: string;
  span: Span;
  /** Source text of `span`, derived at selection time. */
  label: string;
  /** The clause around the phrase. */
  context: string;
  reason: string;
  stance: PhraseStance;
  phase: 'launch' | 'phase_two' | 'later';
  /** Other places the same phrase appears in the same phase and meaning. */
  occurrences: Span[];
  ignored: boolean;
}

export interface AnalysisResult {
  revision: number;
  profileId: ProfileId;
  profileVersion: string;
  suggestedProfile: ProfileId;
  sourceLengthCodePoints: number;
  sourceLengthUtf16: number;
  segmenterKind: 'intl' | 'fallback';
  decisions: Decision[];
  unclassified: UnclassifiedSentence[];
  /** Possible requirements no specialized rule matched; see FeaturePhrase. Optional so older results stay valid. */
  phrases?: FeaturePhrase[];
  diagnostics: Diagnostic[];
  truncatedMatches: boolean;
  /** Wall-clock time of the whole analysis: collection plus grouping, classification and gap detection. */
  durationMs: number;
  /** Time spent collecting candidates (segmentation, rules, extraction), before grouping and finalization. */
  collectionMs?: number;
}

export type OutputMode = 'brief' | 'checklist' | 'questions' | 'combined';

export interface InvariantViolation {
  code: string;
  decisionId?: string;
  message: string;
}

export function topicKey(topic: Topic): string {
  return `${topic.field}|${topic.subject}|${topic.phase}`;
}
