import { normalizeToken, validateSourceInput } from '../domain/evidence';
import type {
  AnalysisResult,
  CandidateFinding,
  Diagnostic,
  FeaturePhrase,
  ProfileId,
  ReviewProfile,
  SegmenterAdapter,
  UnclassifiedSentence,
} from '../domain/types';
import { topicPhaseOf } from '../domain/phase';
import { classifyToDecisions } from './classify';
import { detectMissingGaps } from './gaps';
import { groupCandidates } from './group';
import { reconcileCandidates } from './reconcile';
import { extractOwnershipCandidates } from './rules/ownership';
import { splitIntoClauses, type Clause } from './rules/polarity';
import { getClauseSpans } from './rules/clauseSpans';
import { extractFeaturePhrases } from './rules/featureExtraction';
import { IntervalSet } from './rules/intervals';
import { EXISTING_ASSET_ASK, INCLUDE_PRONOUN_RE, extractScopeCandidates, type PageList } from './rules/scope';
import { detectPastDates, extractTimeAndCostCandidates } from './rules/time';
import { segmentSource } from './segment';
import { tokenizeSentence } from './tokenize';

const MAX_AUTO_CANDIDATES = 400;

export interface AnalyzeOptions {
  source: string;
  revision: number;
  profile: ReviewProfile;
  segmenter: SegmenterAdapter;
  nextId?: () => string;
  /** Reference date for the nonblocking past-date warning. Injectable so tests are deterministic. */
  today?: Date;
}

interface CollectedAnalysis {
  candidates: CandidateFinding[];
  clauses: Clause[];
  phrases: FeaturePhrase[];
  unclassified: UnclassifiedSentence[];
  diagnostics: Diagnostic[];
  truncatedMatches: boolean;
  isSinglePage: boolean;
  isSiteRequest: boolean;
  isNonSiteRequest: boolean;
  hasMenu: boolean;
  hasCopy: boolean;
  hasPhotos: boolean;
  hasLogo: boolean;
  hasFormat: boolean;
  pageList?: PageList;
  hasPromptInjection: boolean;
  totalNonEnglishHits: number;
  hasSpeakerLabels: boolean;
  sourceLengthCodePoints: number;
  sourceLengthUtf16: number;
  segmenterKind: 'intl' | 'fallback';
}

const DEFERRED_PRONOUN_RE = /\b(?:it|this|that|them)\b/i;

function featureSubjectsOf(candidates: CandidateFinding[]): string[] {
  const subjects = new Set<string>();
  for (const c of candidates) {
    if (c.topic.field === 'feature' || c.topic.field === 'exclusion') subjects.add(c.topic.subject);
  }
  return [...subjects];
}

/**
 * P2-1: "Maybe add it later." names no feature. Resolve "it" only when exactly one feature was
 * mentioned in the preceding sentence; otherwise the question keeps quoting the client's own words.
 */
function resolveDeferredPronoun(candidates: CandidateFinding[], previousSubjects: string[]): void {
  if (previousSubjects.length !== 1) return;
  const subject = previousSubjects[0]!;
  for (const c of candidates) {
    if (c.topic.subject !== 'future_phase_item' || c.kind !== 'unclear') continue;
    if (!DEFERRED_PRONOUN_RE.test(c.value ?? '')) continue;
    c.topic = { ...c.topic, subject };
    c.questionTemplate = `Should "${subject}" be planned for phase two or left out of scope? You wrote: "${c.value}"`;
  }
}

const BUILD_ONE_RE = /\b(?:build|make|create|design|get|need|want|develop)\s+(?:us\s+|me\s+)?(?:a\s+new\s+)?one(?=\s*(?:[.,;!?]|$|for\b|please\b|too\b|anyway\b))/i;

/**
 * F3: "We don't have a website. Please build one." Resolve "one" against the single object the client said
 * they lack; with zero or several candidates, ask instead of guessing.
 */
function resolveBuildOne(
  clauseText: string,
  clauseStart: number,
  absentObjects: string[],
  revision: number,
): CandidateFinding | null {
  const m = BUILD_ONE_RE.exec(clauseText);
  if (!m) return null;
  const start = clauseStart + m.index;
  const end = start + m[0].length;
  const refs: CandidateFinding['refs'] = [{ revision, start, end }];
  const objects = [...new Set(absentObjects)];
  if (objects.length === 1) {
    const object = objects[0]!;
    const subject = /(?:site|page)$/.test(object) ? 'site' : object;
    return {
      topic: { field: 'deliverable', subject, phase: 'launch' },
      kind: 'confirmed',
      scope: 'included',
      value: object,
      reason: `"one" refers to the ${object} the client said they do not have.`,
      reasonCode: 'DELIVERABLE_MATCH',
      explanation: `"${m[0]}" asks for the ${object} mentioned just before.`,
      refs,
      category: 'scope',
      sourceOrder: start,
    };
  }
  return {
    topic: { field: 'deliverable', subject: 'unresolved_one', phase: 'launch' },
    kind: 'unclear',
    value: m[0],
    reason: '"one" does not clearly refer to a single item, so the deliverable is not assumed.',
    reasonCode: 'AMBIGUOUS_REFERENCE',
    refs,
    category: 'scope',
    questionTemplate: `What should be built? You wrote: "${m[0]}"`,
    sourceOrder: start,
  };
}

/**
 * "We already have the menu. Please display it." The pronoun asks for the one owned object just mentioned. The earlier
 * question about that object is replaced by a confirmed feature that quotes both sentences; several owned objects
 * stay a question because "it" would be a guess.
 */
function resolveIncludePronoun(
  clause: { text: string; start: number; phase: 'launch' | 'phase_two' | 'later' },
  asks: CandidateFinding[],
  all: CandidateFinding[],
  revision: number,
): CandidateFinding | null {
  const m = INCLUDE_PRONOUN_RE.exec(clause.text);
  if (!m) return null;
  const live = asks.filter((a) => all.includes(a));
  const subjects = new Set(live.map((a) => a.topic.subject));
  if (subjects.size !== 1) return null;
  const ask = live[0]!;
  for (const a of live) all.splice(all.indexOf(a), 1);
  const start = clause.start + m.index;
  const end = start + m[0].length;
  return {
    topic: { field: 'feature', subject: ask.topic.subject, phase: topicPhaseOf(clause.phase) },
    kind: 'confirmed',
    scope: 'included',
    value: ask.value,
    reason: 'Named feature extracted from request clause.',
    reasonCode: 'FEATURE_MATCH',
    explanation: `"${m[0].trim()}" asks for the ${ask.value} the client said they already have.`,
    refs: [ask.refs[0], { revision, start, end }],
    category: 'scope',
    sourceOrder: ask.sourceOrder,
  };
}

/**
 * Pure pass 1–3 collector separated from finalisation so local and hybrid
 * candidate sets can share grouping, classification, and gap detection.
 */
function collectCandidates(options: Omit<AnalyzeOptions, 'nextId'>): CollectedAnalysis {
  const { source, revision, profile, segmenter } = options;
  const validation = validateSourceInput(source);
  const diagnostics: Diagnostic[] = [];

  if (segmenter.kind === 'fallback') {
    diagnostics.push({
      code: 'SEGMENTER_FALLBACK',
      severity: 'info',
      message: 'Intl.Segmenter is unavailable in this browser; using conservative line/punctuation splitting.',
    });
  }

  const sentences = segmentSource(source, segmenter);
  const allCandidates: CandidateFinding[] = [];
  const allClauses: Clause[] = [];
  // Phrases no specialized rule covered. They share the candidate budget so one cap bounds all automatic extraction.
  const phrases: FeaturePhrase[] = [];
  const unclassified: UnclassifiedSentence[] = [];

  let pageList: PageList | undefined;
  let isSinglePage = false;
  let isSiteRequest = false;
  let isNonSiteRequest = false;
  let hasMenu = false;
  let hasCopy = false;
  let hasPhotos = false;
  let hasLogo = false;
  let hasFormat = false;
  let hasPromptInjection = false;
  let totalNonEnglishHits = 0;
  let hasSpeakerLabels = false;
  let truncatedMatches = false;

  let previousSentenceSubjects: string[] = [];
  let absentObjects: string[] = [];
  let previousSentenceAsks: CandidateFinding[] = [];

  for (let i = 0; i < sentences.length; i++) {
    const seg = sentences[i]!;
    const tokens = tokenizeSentence(seg, i);
    // Extraction budget: one more than the cap is enough to know the cap was exceeded. Each rule below stops
    // building candidates once the remaining budget is spent, so a flood of matches does bounded work.
    const budget = () => MAX_AUTO_CANDIDATES + 1 - allCandidates.length - phrases.length;
    const polarityResult = splitIntoClauses(seg, tokens, i, profile, revision, budget());

    if (polarityResult.hasPromptInjection) {
      hasPromptInjection = true;
      diagnostics.push({
        code: 'PROMPT_INSTRUCTION_IGNORED',
        severity: 'warning',
        message: 'Instruction-like text inside the client message was treated as untrusted content and cannot approve or alter review rules.',
        span: { revision, start: seg.start, end: seg.end },
      });
      unclassified.push({
        span: { revision, start: seg.start, end: seg.end },
        text: seg.text,
      });
      continue;
    }

    totalNonEnglishHits += polarityResult.nonEnglishHits;
    if (polarityResult.hasSpeakerLabel) hasSpeakerLabels = true;

    const beforeCount = allCandidates.length;
    resolveDeferredPronoun(polarityResult.candidates, previousSentenceSubjects);
    allCandidates.push(...polarityResult.candidates);

    const sentenceAbsent: string[] = [];
    const sentenceAsks: CandidateFinding[] = [];
    for (const clause of polarityResult.clauses) {
      allClauses.push(clause);
      if (/\b(?:svg|png|pdf|eps|ai|jpg|jpeg|webp|vector|file\s+formats?)\b/i.test(clause.text)) {
        hasFormat = true;
      }
      sentenceAbsent.push(...getClauseSpans(clause, profile).absentObjects);
      if (clause.polarity === 'included' && !clause.uncertain && !clause.conditional && !clause.inquiry) {
        const one = resolveBuildOne(clause.text, clause.start, absentObjects, revision);
        if (one) allCandidates.push(one);
      }
      // "Please display it." may remove an earlier question while resolving "it", so that clause is not capped.
      const scopeBudget = INCLUDE_PRONOUN_RE.test(clause.text) ? Number.POSITIVE_INFINITY : budget();
      const scopeRes = extractScopeCandidates(clause, profile, revision, false, scopeBudget);
      if (scopeRes.candidates.some((c) => c.topic.field === 'deliverable' && c.topic.subject === 'logo' && c.kind === 'confirmed' && c.scope === 'included')) {
        hasLogo = true;
      }
      if (scopeRes.isSinglePage) isSinglePage = true;
      if (scopeRes.isSiteRequest) isSiteRequest = true;
      if (scopeRes.isNonSiteRequest) isNonSiteRequest = true;
      if (scopeRes.hasMenu) hasMenu = true;
      if (scopeRes.hasCopy) hasCopy = true;
      if (scopeRes.hasPhotos) hasPhotos = true;
      if (scopeRes.pageList && (!pageList || scopeRes.pageList.stated >= pageList.stated)) pageList = scopeRes.pageList;

      allCandidates.push(...scopeRes.candidates);
      for (const c of scopeRes.candidates) if (c.reasonCode === EXISTING_ASSET_ASK) sentenceAsks.push(c);
      if (clause.polarity === 'included' && !clause.uncertain && !clause.conditional && !clause.inquiry) {
        const resolved = resolveIncludePronoun(clause, [...previousSentenceAsks, ...sentenceAsks], allCandidates, revision);
        if (resolved) {
          allCandidates.push(resolved);
          if (resolved.topic.subject === 'menu') hasMenu = true;
        }
      }
      // Nothing removes candidates after this point in the clause, so once the budget is spent the rest is skipped.
      if (budget() > 0) allCandidates.push(...extractTimeAndCostCandidates(clause, profile, revision, false, budget()));
      if (budget() > 0) allCandidates.push(...extractOwnershipCandidates(clause, profile, revision, false, budget()));

      // Possible requirements the rules above did not match. Evidence of this sentence's candidates is checked here,
      // so a phrase a rule already covers is neither stored nor counted against the cap.
      if (budget() > 0) {
        const found = extractFeaturePhrases(source, clause, profile, budget());
        if (found.length > 0) {
          const covered = new IntervalSet();
          for (let k = beforeCount; k < allCandidates.length; k++) {
            for (const ref of allCandidates[k]!.refs) covered.add(ref.start, ref.end);
          }
          for (const p of found) if (!covered.overlaps(p.start, p.end)) phrases.push(p);
        }
      }

      // Detect the 401st hit accurately so exactly 400 hits does not falsely report truncation.
      if (allCandidates.length + phrases.length > MAX_AUTO_CANDIDATES) {
        if (allCandidates.length > MAX_AUTO_CANDIDATES) allCandidates.length = MAX_AUTO_CANDIDATES;
        phrases.length = Math.min(phrases.length, MAX_AUTO_CANDIDATES - allCandidates.length);
        truncatedMatches = true;
        break;
      }
    }

    absentObjects = sentenceAbsent;
    previousSentenceAsks = sentenceAsks;
    previousSentenceSubjects = featureSubjectsOf(allCandidates.slice(beforeCount));

    if (allCandidates.length === beforeCount) {
      unclassified.push({
        span: { revision, start: seg.start, end: seg.end },
        text: seg.text,
      });
    }

    if (truncatedMatches) break;
  }

  diagnostics.push(...detectPastDates(allCandidates, source, options.today ?? new Date(), revision));

  if (truncatedMatches) {
    diagnostics.push({
      code: 'MATCH_LIMIT_REACHED',
      severity: 'warning',
      message: `Automatic extraction reached the ${MAX_AUTO_CANDIDATES}-item cap to keep the browser responsive. All source text remains intact for manual selection.`,
    });
  }

  if (totalNonEnglishHits >= 2) {
    diagnostics.push({
      code: 'MIXED_LANGUAGE',
      severity: 'warning',
      message: 'Non-English or mixed-language wording detected. Automatic coverage is limited to short English requests — please review and tag phrases manually.',
    });
  }

  if (hasSpeakerLabels) {
    diagnostics.push({
      code: 'FORWARDED_CONVERSATION',
      severity: 'warning',
      message: 'Speaker labels (e.g. Client:/Agency:) were detected. Statements were kept separate and flagged unclear until you confirm who owns each action.',
    });
  }

  return {
    candidates: allCandidates,
    clauses: allClauses,
    phrases,
    unclassified,
    diagnostics,
    truncatedMatches,
    isSinglePage,
    isSiteRequest,
    isNonSiteRequest,
    hasMenu,
    hasCopy,
    hasPhotos,
    hasLogo,
    hasFormat,
    ...(pageList ? { pageList } : {}),
    hasPromptInjection,
    totalNonEnglishHits,
    hasSpeakerLabels,
    sourceLengthCodePoints: validation.codePoints,
    sourceLengthUtf16: validation.utf16Length,
    segmenterKind: segmenter.kind,
  };
}

/**
 * Pure pass 4 finaliser: group, classify, suggest profile, and detect missing gaps.
 */
function finalizeAnalysis(
  collected: CollectedAnalysis,
  options: {
    source: string;
    revision: number;
    profile: ReviewProfile;
    nextId: () => string;
    /** Start of the whole analysis, so the reported duration covers grouping, classification and gap detection. */
    startedAt: number;
    collectionMs: number;
  },
): AnalysisResult {
  const { source, revision, profile, nextId, startedAt, collectionMs } = options;
  const reconciled = reconcileCandidates(collected.candidates, collected.clauses, revision);
  const grouped = groupCandidates(reconciled);
  const suggestedProfile: ProfileId = collected.isSiteRequest ? 'website' : 'general';
  const decisions = classifyToDecisions(grouped, nextId);

  // P0 fix: Asset deadlines (e.g. "The photos are due by 9 May 2027.") or client-supplied asset ownership
  // MUST NOT count as a defined project objective/deliverable.
  const hasDeliverable = decisions.some((d) => {
    if (d.finding.kind !== 'confirmed' || d.finding.scope !== 'included') return false;
    const { field, subject } = d.finding.topic;
    if (field === 'deliverable' || field === 'feature' || field === 'page_count') return true;
    if (field === 'ownership' && d.finding.value.startsWith('Builder ')) return true;
    if (field === 'date' && (subject === 'launch' || subject === 'draft')) return true;
    return false;
  });

  // Only suppress project delivery date gap when timing_flexible applies to 'delivery' (not 'design' alone).
  const hasFlexibleTiming = decisions.some(
    (d) =>
      d.finding.topic.field === 'timing_flexible' &&
      d.finding.topic.subject === 'delivery' &&
      d.finding.kind === 'confirmed',
  );

  const hasLowCoverage = collected.totalNonEnglishHits >= 2 && decisions.length === 0;
  const diagnostics = [...collected.diagnostics];
  if (collected.hasPromptInjection && decisions.length === 0 && collected.unclassified.length === 0) {
    diagnostics.push({
      code: 'UNTRUSTED_ONLY',
      severity: 'warning',
      message: 'No verifiable deliverables were extracted.',
    });
  }

  const isFocusedChange =
    /^\s*(?:fix|update|edit|tweak|change|repair|adjust|debug|patch)\b/i.test(source) &&
    /\b(?:existing|current|our|my)\s+(?:web)?site\b/i.test(source) &&
    !/\b(?:build|create|new\s+(?:web)?site)\b/i.test(source);

  const missingGaps = detectMissingGaps(
    decisions,
    profile,
    {
      isSinglePage: collected.isSinglePage,
      isSiteRequest: collected.isSiteRequest || profile.id === 'website',
      hasMenu: collected.hasMenu,
      hasCopy: collected.hasCopy,
      hasPhotos: collected.hasPhotos,
      hasLogo: collected.hasLogo,
      hasFormat: collected.hasFormat,
      isFocusedChange,
      hasDeliverable,
      hasFlexibleTiming,
      hasLowCoverage,
      ...(collected.pageList ? { pageList: collected.pageList } : {}),
    },
    nextId,
  );

  if (hasLowCoverage && /\bdeadline\b/i.test(normalizeToken(source))) {
    const alreadyHasDateGap = missingGaps.some((g) => g.finding.topic.field === 'date');
    if (!alreadyHasDateGap) {
      missingGaps.push({
        id: nextId(),
        finding: {
          kind: 'missing',
          topic: { field: 'date', subject: 'delivery', phase: 'delivery' },
          reason: 'A deadline phrase was detected in mixed-language text without a confirmed absolute date.',
          reasonCode: 'UNPARSED_DEADLINE',
        },
        review: 'pending',
        sourceOrder: 100_002,
        category: 'timing',
        origin: 'auto',
        provenance: ['local'],
      });
    }
  }

  return {
    revision,
    profileId: profile.id,
    profileVersion: profile.version,
    suggestedProfile,
    sourceLengthCodePoints: collected.sourceLengthCodePoints,
    sourceLengthUtf16: collected.sourceLengthUtf16,
    segmenterKind: collected.segmenterKind,
    decisions: [...decisions, ...missingGaps],
    unclassified: collected.unclassified,
    phrases: collected.phrases,
    diagnostics,
    truncatedMatches: collected.truncatedMatches,
    durationMs: Math.max(0, now() - startedAt),
    collectionMs,
  };
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Pure, deterministic local analysis entry point.
 */
export function analyzeRequest(options: AnalyzeOptions): AnalysisResult {
  const t0 = now();
  let localSeq = 0;
  const nextId = options.nextId ?? (() => `d-${options.revision}-${++localSeq}`);

  const collected = collectCandidates(options);
  const collectionMs = Math.max(0, now() - t0);
  // durationMs is read inside finalizeAnalysis, after grouping, classification and gap detection.
  return finalizeAnalysis(collected, {
    source: options.source,
    revision: options.revision,
    profile: options.profile,
    nextId,
    startedAt: t0,
    collectionMs,
  });
}
