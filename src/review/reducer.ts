import { canonicalSubject, getEnclosingClause, isValidSpan, normalizeToken, sliceSpan } from '../domain/evidence';
import { LAUNCH_CUE_RE, PHASE_TWO_CUE_RE } from '../domain/phase';
import { extractQuantitiesAndCurrencies, findScopeConflicts, isGroundedInRefs } from '../domain/invariants';
import type { Decision, Finding, ProfileId, ProviderId, QuestionCategory, Span } from '../domain/types';
import type { ReviewAction, ReviewState } from './actions';
import type { RestorableDraft } from './restore';
import { makeUndoRecord, restoreFromSnapshot, takeReviewSnapshot } from './snapshot';
import { findQuestionGroup, selectQuestionPartition } from './questionGroups';
import { selectCoverage } from './selectors';
import { computeChangeCounter } from './answerPreview';
import { validateSourceInput } from '../domain/evidence';

const IDLE_AI_BANNER = { status: 'idle' as const, provider: null, message: null };

const spansOverlap = (a: Span, b: Span) => a.revision === b.revision && a.start < b.end && b.start < a.end;

/**
 * Phase for a manual tag: taken from decisions whose quote or clause overlaps the selection, else from phase cues
 * in the enclosing clause, else launch. More than one distinct phase means the phase is ambiguous.
 */
function resolveManualPhase(state: ReviewState, span: Span): { phase: string; ambiguous: boolean } {
  const phases = new Set<string>();
  for (const id of state.orderedIds) {
    const d = state.byId[id];
    if (!d || d.review === 'dismissed' || d.finding.kind === 'missing') continue;
    const overlaps = d.finding.refs.some((r) => spansOverlap(r, span)) || (d.clauseSpan ? spansOverlap(d.clauseSpan, span) && d.finding.refs.some((r) => spansOverlap(r, span)) : false);
    if (overlaps) phases.add(d.finding.topic.phase);
  }
  if (state.analyzedSource !== null) {
    // Cues in the selected words win; otherwise use the enclosing clause.
    const selected = sliceSpan(state.analyzedSource, span);
    const hasCue = (t: string) => PHASE_TWO_CUE_RE.test(t) || LAUNCH_CUE_RE.test(t);
    const text = hasCue(selected) ? selected : getEnclosingClause(state.analyzedSource, span).text;
    if (PHASE_TWO_CUE_RE.test(text)) phases.add('phase_two');
    if (LAUNCH_CUE_RE.test(text)) phases.add('launch');
  }
  if (phases.size > 1) return { phase: 'launch', ambiguous: true };
  return { phase: phases.values().next().value ?? 'launch', ambiguous: false };
}

function findEquivalentDecision(state: ReviewState, field: string, subject: string, phase: string, status: 'included' | 'excluded' | 'unclear'): Decision | undefined {
  const key = canonicalSubject(subject);
  for (const id of state.orderedIds) {
    const d = state.byId[id];
    if (!d || d.review === 'dismissed' || d.finding.kind === 'missing') continue;
    const f = d.finding;
    if (f.topic.field !== field || f.topic.phase !== phase || canonicalSubject(f.topic.subject) !== key) continue;
    if (f.kind === 'confirmed' ? f.scope === status : status === 'unclear') return d;
  }
  return undefined;
}

/** Existing row a manual tag would duplicate, so the UI can offer to attach the quote to it. */
export function findManualDuplicate(
  state: ReviewState,
  span: Span,
  field: string,
  subject: string,
  status: 'included' | 'excluded' | 'unclear',
  phaseOverride?: string,
): Decision | undefined {
  if (state.analyzedSource === null) return undefined;
  const resolved = phaseOverride ? { phase: phaseOverride, ambiguous: false } : resolveManualPhase(state, span);
  if (resolved.ambiguous) return undefined;
  const key = canonicalSubject(subject).replace(/ /g, '_') || 'manual';
  return findEquivalentDecision(state, field, key, resolved.phase, status);
}

export function createInitialReviewState(sessionId = 1): ReviewState {
  return {
    sessionId,
    view: 'request',
    analysisMode: 'local',
    draftSource: '',
    analyzedSource: null,
    analyzedProfileId: null,
    analyzedProfileVersion: null,
    revision: 0,
    isStale: false,
    profileId: 'website',
    profileVersion: null,
    suggestedProfile: null,
    nextDecisionSeq: 0,
    orderedIds: [],
    byId: {},
    questionOrder: [],
    selectedDecisionId: null,
    activeSpan: null,
    unclassified: [],
    coveragePhrases: [],
    ignoredCoverageIds: [],
    diagnostics: [],
    truncatedMatches: false,
    segmenterKind: null,
    lastDurationMs: null,
    activeRunId: null,
    aiBanner: IDLE_AI_BANNER,
    stagedSuggestions: [],
    error: null,
    announcement: '',
    outputMode: 'questions',
    hasWork: false,
    lastErrorCode: null,
    undo: null,
  };
}

function computeIsStale(
  analyzedSource: string | null,
  analyzedProfileId: ProfileId | null,
  analyzedProfileVersion: string | null,
  draftSource: string,
  profileId: ProfileId,
  profileVersion: string | null,
): boolean {
  if (analyzedSource === null) return false;
  if (draftSource !== analyzedSource) return true;
  if (analyzedProfileId !== null && profileId !== analyzedProfileId) return true;
  if (analyzedProfileVersion !== null && profileVersion !== null && profileVersion !== analyzedProfileVersion) {
    return true;
  }
  return false;
}

function decisionValueText(d: Decision): string {
  return (
    d.editedValue ??
    (d.finding.kind === 'confirmed'
      ? d.finding.value
      : d.finding.kind === 'unclear'
        ? d.finding.value ?? ''
        : d.finding.reason)
  );
}

/** The engine's own wording for a decision (never the reviewer's edit), used as extra grounding for label words. */
function originalWording(d: Decision): string {
  if (d.finding.kind === 'confirmed') return `${d.finding.value} ${d.finding.topic.field} ${d.finding.topic.subject.replace(/_/g, ' ')}`;
  if (d.finding.kind === 'unclear') return d.finding.value ?? '';
  return '';
}

function restoreDraftState(sessionId: number, draft: RestorableDraft): ReviewState {
  const base = createInitialReviewState(sessionId);
  const a = draft.analysis;
  if (a === null) {
    return {
      ...base,
      draftSource: draft.draftSource,
      profileId: draft.profileId,
      profileVersion: draft.profileVersion,
      hasWork: draft.draftSource.length > 0,
      announcement: 'Restored your saved message as an unreviewed draft. Run the review when you are ready.',
    };
  }
  return {
    ...base,
    view: 'review',
    draftSource: draft.draftSource,
    analyzedSource: a.analyzedSource,
    analyzedProfileId: a.analyzedProfileId,
    analyzedProfileVersion: a.analyzedProfileVersion,
    revision: a.revision,
    isStale: computeIsStale(
      a.analyzedSource,
      a.analyzedProfileId,
      a.analyzedProfileVersion,
      draft.draftSource,
      draft.profileId,
      draft.profileVersion,
    ),
    profileId: draft.profileId,
    profileVersion: draft.profileVersion,
    suggestedProfile: a.suggestedProfile,
    nextDecisionSeq: a.nextDecisionSeq,
    orderedIds: a.orderedIds,
    byId: a.byId,
    questionOrder: a.questionOrder,
    unclassified: a.unclassified,
    coveragePhrases: a.coveragePhrases,
    ignoredCoverageIds: a.ignoredCoverageIds,
    diagnostics: a.diagnostics,
    truncatedMatches: a.truncatedMatches,
    segmenterKind: a.segmenterKind,
    outputMode: a.outputMode,
    hasWork: true,
    announcement: 'Restored your saved review. Private notes were not saved and AI assistance is off.',
  };
}

export function reviewReducer(state: ReviewState, action: ReviewAction): ReviewState {
  if (action.type === 'CLEAR') {
    return {
      ...createInitialReviewState(state.sessionId + 1),
      announcement: 'Cleared session. Ready for a new client request.',
    };
  }

  if (action.type === 'RESTORE_DRAFT') {
    // Always a fresh local session: no consent, no AI run, no staged suggestions, no undo, no private notes.
    return restoreDraftState(state.sessionId + 1, action.draft);
  }

  if (action.sessionId !== state.sessionId) {
    return state;
  }

  switch (action.type) {
    case 'SET_VIEW': {
      return { ...state, view: action.view };
    }

    case 'SET_ANALYSIS_MODE': {
      return {
        ...state,
        analysisMode: action.mode,
        activeRunId: action.mode === 'local' ? null : state.activeRunId,
        aiBanner: action.mode === 'local' ? IDLE_AI_BANNER : state.aiBanner,
        stagedSuggestions: action.mode === 'local' ? [] : state.stagedSuggestions,
        announcement:
          action.mode === 'local'
            ? 'Switched to Local only mode.'
            : 'Switched to AI-assisted mode. Remote sending requires explicit consent per review.',
      };
    }

    case 'SET_DRAFT_SOURCE': {
      const nextStale = computeIsStale(
        state.analyzedSource,
        state.analyzedProfileId,
        state.analyzedProfileVersion,
        action.value,
        state.profileId,
        state.profileVersion,
      );
      const changed = state.analyzedSource !== null && action.value !== state.analyzedSource;
      return {
        ...state,
        draftSource: action.value,
        isStale: nextStale,
        activeRunId: changed ? null : state.activeRunId,
        stagedSuggestions: changed ? [] : state.stagedSuggestions,
        aiBanner: changed ? IDLE_AI_BANNER : state.aiBanner,
        error: null,
        lastErrorCode: null,
        hasWork: action.value.length > 0 || state.orderedIds.length > 0,
        announcement:
          nextStale && !state.isStale
            ? 'Source or project type changed. Outputs are marked stale until you re-run review or cancel changes.'
            : state.error
              ? ''
              : state.announcement,
      };
    }

    case 'SET_PROFILE': {
      const nextVersion =
        action.profileVersion ??
        (action.profileId === state.analyzedProfileId ? state.analyzedProfileVersion : state.profileVersion);
      const nextStale = computeIsStale(
        state.analyzedSource,
        state.analyzedProfileId,
        state.analyzedProfileVersion,
        state.draftSource,
        action.profileId,
        nextVersion,
      );
      const profileChanged = state.analyzedProfileId !== null && action.profileId !== state.analyzedProfileId;
      return {
        ...state,
        profileId: action.profileId,
        profileVersion: nextVersion,
        isStale: nextStale,
        activeRunId: profileChanged ? null : state.activeRunId,
        stagedSuggestions: profileChanged ? [] : state.stagedSuggestions,
        aiBanner: profileChanged ? IDLE_AI_BANNER : state.aiBanner,
        announcement: profileChanged
          ? `Project type changed to ${action.profileId === 'website' ? 'Website' : 'General'}. Re-run review or cancel to keep the previous brief.`
          : `Project type set to ${action.profileId === 'website' ? 'Website' : 'General'}.`,
      };
    }

    case 'CANCEL_SOURCE_CHANGE': {
      if (state.analyzedSource === null) return state;
      return {
        ...state,
        draftSource: state.analyzedSource,
        profileId: state.analyzedProfileId ?? state.profileId,
        profileVersion: state.analyzedProfileVersion ?? state.profileVersion,
        isStale: false,
        error: null,
        announcement: 'Changes cancelled. Restored the analysed source and project type.',
      };
    }

    case 'SET_ERROR': {
      return {
        ...state,
        error: action.message,
        lastErrorCode: action.code ?? null,
        announcement: action.message ?? '',
      };
    }

    case 'ANALYZE_COMMIT': {
      const previous = takeReviewSnapshot(state);
      const byId: Record<string, Decision> = {};
      const orderedIds: string[] = [];
      for (const decision of action.result.decisions) {
        const fresh: Decision = { ...decision, review: 'pending' };
        byId[fresh.id] = fresh;
        orderedIds.push(fresh.id);
      }

      const firstWithRef = action.result.decisions.find((d) => d.finding.kind !== 'missing');
      const initialSpan =
        firstWithRef && firstWithRef.finding.kind !== 'missing'
          ? firstWithRef.finding.refs[0]
          : null;

      const committed: ReviewState = {
        ...state,
        view: action.navigateToReview ? 'review' : state.view,
        draftSource: action.source,
        analyzedSource: action.source,
        analyzedProfileId: action.result.profileId,
        analyzedProfileVersion: action.result.profileVersion,
        revision: action.result.revision,
        isStale: false,
        profileId: action.result.profileId,
        profileVersion: action.result.profileVersion,
        suggestedProfile: action.result.suggestedProfile,
        nextDecisionSeq: action.nextSeq,
        orderedIds,
        byId,
        questionOrder: computeDefaultQuestionOrder(orderedIds, byId),
        selectedDecisionId: firstWithRef?.id ?? orderedIds[0] ?? null,
        activeSpan: initialSpan,
        unclassified: action.result.unclassified,
        coveragePhrases: action.result.phrases ?? [],
        ignoredCoverageIds: [],
        diagnostics: action.result.diagnostics,
        truncatedMatches: action.result.truncatedMatches,
        segmenterKind: action.result.segmenterKind,
        lastDurationMs: action.result.durationMs,
        activeRunId: null,
        stagedSuggestions: [],
        aiBanner: IDLE_AI_BANNER,
        error: null,
        lastErrorCode: null,
        hasWork: true,
        announcement: `Analysis complete: ${orderedIds.length} review items found (all pending verification).`,
      };
      return { ...committed, undo: previous ? makeUndoRecord(previous, committed) : null };
    }

    case 'UNDO_REANALYSIS': {
      if (!state.undo) return state;
      const restored = restoreFromSnapshot(state.undo.snapshot);
      return {
        ...state,
        ...restored,
        // A fresh generation makes every in-flight AI result and stale dispatch for the undone review a no-op.
        sessionId: state.sessionId + 1,
        isStale: false,
        selectedDecisionId: null,
        activeSpan: null,
        activeRunId: null,
        stagedSuggestions: [],
        aiBanner: IDLE_AI_BANNER,
        error: null,
        lastErrorCode: null,
        hasWork: true,
        undo: null,
        announcement: 'Restored your previous review with its decisions and source.',
      };
    }

    case 'APPLY_ANSWER_PREVIEW': {
      const { preview, actualReplyConfirmed } = action;
      const { baseline } = preview;
      // Guarded atomic commit: reject hypothetical mode, unconfirmed replies, stale baselines, or double-clicks.
      if (
        !actualReplyConfirmed ||
        !preview.canApply ||
        state.isStale ||
        state.analyzedSource === null ||
        baseline.sessionId !== state.sessionId ||
        baseline.revision !== state.revision ||
        baseline.profileId !== state.analyzedProfileId ||
        baseline.profileVersion !== state.analyzedProfileVersion ||
        baseline.changeCounter !== computeChangeCounter(state)
      ) {
        return {
          ...state,
          announcement: 'The review changed. Preview this answer again.',
        };
      }
      if (!validateSourceInput(preview.combinedSource).ok) {
        return {
          ...state,
          announcement: 'The review changed. Preview this answer again.',
        };
      }
      const allRefsValid = preview.decisions.every(
        (d) =>
          d.finding.kind === 'missing' ||
          d.finding.refs.every((r) => isValidSpan(r, preview.combinedSource, preview.nextRevision)),
      );
      if (!allRefsValid) {
        return {
          ...state,
          announcement: 'The review changed. Preview this answer again.',
        };
      }

      const previous = takeReviewSnapshot(state);
      const byId: Record<string, Decision> = {};
      const orderedIds: string[] = [];
      for (const d of preview.decisions) {
        byId[d.id] = d;
        orderedIds.push(d.id);
      }
      const firstWithRef = preview.decisions.find((d) => d.finding.kind !== 'missing');
      const committed: ReviewState = {
        ...state,
        sessionId: state.sessionId + 1,
        draftSource: preview.combinedSource,
        analyzedSource: preview.combinedSource,
        analyzedProfileId: preview.analysisResult.profileId,
        analyzedProfileVersion: preview.analysisResult.profileVersion,
        revision: preview.nextRevision,
        isStale: false,
        profileId: preview.analysisResult.profileId,
        profileVersion: preview.analysisResult.profileVersion,
        suggestedProfile: preview.analysisResult.suggestedProfile,
        nextDecisionSeq: preview.nextSeq,
        orderedIds,
        byId,
        questionOrder: preview.questionOrder,
        selectedDecisionId: firstWithRef?.id ?? orderedIds[0] ?? null,
        activeSpan: firstWithRef && firstWithRef.finding.kind !== 'missing' ? firstWithRef.finding.refs[0] : null,
        unclassified: preview.analysisResult.unclassified,
        coveragePhrases: preview.analysisResult.phrases ?? [],
        ignoredCoverageIds: [],
        diagnostics: preview.analysisResult.diagnostics,
        truncatedMatches: preview.analysisResult.truncatedMatches,
        segmenterKind: preview.analysisResult.segmenterKind,
        lastDurationMs: preview.analysisResult.durationMs,
        activeRunId: null,
        stagedSuggestions: [],
        aiBanner: IDLE_AI_BANNER,
        error: null,
        lastErrorCode: null,
        hasWork: true,
        announcement: 'Applied client reply. Review new items before copying.',
      };
      return { ...committed, undo: previous ? makeUndoRecord(previous, committed) : null };
    }

    case 'AI_REQUESTED': {
      if (state.analyzedSource === null || state.isStale) return state;
      return {
        ...state,
        activeRunId: action.runId,
        stagedSuggestions: [],
        aiBanner: {
          status: 'pending',
          provider: null,
          message: 'Checking with AI assistance — local review stays ready below.',
        },
        announcement: 'AI assistance requested. Local review remains active.',
      };
    }

    case 'AI_STAGED': {
      if (state.activeRunId !== action.runId) return state;
      if (state.revision !== action.revision) return state;
      if (state.analyzedProfileId !== action.profileId) return state;
      if (state.analyzedProfileVersion !== action.profileVersion) return state;
      if (state.analysisMode !== 'assisted') return state;
      if (state.isStale) return state;

      return {
        ...state,
        activeRunId: null,
        aiBanner: action.banner,
        stagedSuggestions: action.suggestions,
        announcement:
          action.suggestions.length > 0
            ? `${action.suggestions.length} AI suggestions ready for review.`
            : action.banner.message ?? 'AI review finished.',
      };
    }

    case 'AI_FAILED': {
      if (state.activeRunId !== action.runId) return state;
      return {
        ...state,
        activeRunId: null,
        aiBanner: action.banner,
        announcement: action.banner.message ?? 'AI assistance unavailable; local review is ready.',
      };
    }

    case 'KEEP_LOCAL': {
      return {
        ...state,
        activeRunId: null,
        stagedSuggestions: [],
        aiBanner: IDLE_AI_BANNER,
        announcement: 'Dismissed AI suggestions. Continuing with local review.',
      };
    }

    case 'APPLY_SUGGESTION': {
      const sug = state.stagedSuggestions.find((s) => s.id === action.suggestionId);
      if (!sug || state.analyzedSource === null || state.isStale) return state;

      const remaining = state.stagedSuggestions.filter((s) => s.id !== sug.id);
      const byId = { ...state.byId };
      let orderedIds = state.orderedIds;
      let questionOrder = state.questionOrder;
      let nextSeq = state.nextDecisionSeq;
      let selectedDecisionId = state.selectedDecisionId;
      let activeSpan = state.activeSpan;

      // Guard: never fall through to "add" when a target decision was deleted or superseded!
      if ((sug.action === 'corroborate' || sug.action === 'flag_unclear') && sug.targetDecisionId) {
        const existing = byId[sug.targetDecisionId];
        if (!existing) {
          return {
            ...state,
            stagedSuggestions: remaining,
            announcement: 'Skipped outdated AI suggestion because its target item no longer exists.',
          };
        }
        const currentText = decisionValueText(existing);
        const drifted =
          sug.targetValueSnapshot !== undefined && currentText !== sug.targetValueSnapshot;

        if (sug.action === 'corroborate') {
          if (drifted) {
            // Preserve user's edit and skip corroborating an older wording!
            return {
              ...state,
              stagedSuggestions: remaining,
              selectedDecisionId: existing.id,
              activeSpan: existing.finding.kind !== 'missing' ? existing.finding.refs[0] : null,
              announcement: 'Kept your edited wording; AI corroboration skipped because wording changed.',
            };
          }
          const pSet = new Set<ProviderId>(existing.provenance ?? ['local']);
          pSet.add(sug.provider);
          byId[existing.id] = { ...existing, provenance: Array.from(pSet) };
          selectedDecisionId = existing.id;
          // H02 fix: sync highlight with applied decision's quote span.
          activeSpan = existing.finding.kind !== 'missing' ? existing.finding.refs[0] : null;
        } else {
          const pSet = new Set<ProviderId>(existing.provenance ?? ['local']);
          pSet.add(sug.provider);
          byId[existing.id] = {
            ...existing,
            finding: sug.finding,
            review: 'pending',
            provenance: Array.from(pSet),
          };
          if (!questionOrder.includes(existing.id)) {
            questionOrder = [...questionOrder, existing.id];
          }
          selectedDecisionId = existing.id;
          activeSpan = sug.finding.kind !== 'missing' ? sug.finding.refs[0] : null;
        }
      } else {
        // B03/B05 defense-in-depth: double-check quote grounding on non-gap AI additions.
        let findingToAdd = sug.finding;
        let unsupportedEdit = false;
        if (
          findingToAdd.kind === 'confirmed' &&
          !isGroundedInRefs(
            findingToAdd.value,
            state.analyzedSource,
            findingToAdd.refs,
            `${findingToAdd.topic.field} ${findingToAdd.topic.subject.replace(/_/g, ' ')}`,
          )
        ) {
          findingToAdd = {
            kind: 'unclear',
            topic: findingToAdd.topic,
            refs: findingToAdd.refs,
            reason: `AI proposed "${findingToAdd.value}", which is not directly supported by the quoted words.`,
            reasonCode: 'UNSUPPORTED_QUOTE_VALUE',
            value: findingToAdd.value,
          };
          unsupportedEdit = true;
        }

        // P1-6: a new confirmed claim that contradicts an existing decision (same subject and phase, opposite scope,
        // any field) is held as an open conflict instead of becoming a second confirmed row.
        let polarityConflict = false;
        if (findingToAdd.kind === 'confirmed') {
          const probe: Decision = {
            id: '__incoming__',
            finding: findingToAdd,
            review: 'pending',
            sourceOrder: 0,
            category: sug.category,
            origin: 'auto',
          };
          const conflict = findScopeConflicts([...state.orderedIds.map((i) => byId[i]!).filter(Boolean), probe]).find(
            (c) => c.decisionIds.includes('__incoming__'),
          );
          if (conflict) {
            const label = conflict.subject;
            findingToAdd = {
              kind: 'unclear',
              topic: findingToAdd.topic,
              refs: findingToAdd.refs,
              reason: `The AI suggestion for "${label}" contradicts an existing decision (included versus out of scope). Confirm which applies.`,
              reasonCode: 'POLARITY_CONFLICT',
              value: findingToAdd.value,
              questionTemplate: `Your message both includes and excludes "${label}" for ${findingToAdd.topic.phase === 'phase_two' ? 'phase two' : 'launch'}. Should it be included?`,
            };
            polarityConflict = true;
          }
        }

        nextSeq += 1;
        const id = `d-${state.revision}-ai${nextSeq}`;
        const decision: Decision = {
          id,
          finding: findingToAdd,
          review: 'pending',
          sourceOrder: findingToAdd.kind !== 'missing' ? findingToAdd.refs[0].start : 200_000 + nextSeq,
          category: sug.category,
          origin: 'auto',
          provenance: [sug.provider],
          ...(sug.clauseSpan ? { clauseSpan: sug.clauseSpan } : {}),
          ...(unsupportedEdit ? { unsupportedEdit: true } : {}),
          ...(polarityConflict ? { polarityConflict: true } : {}),
        };
        byId[id] = decision;
        orderedIds = [...orderedIds, id];
        if (findingToAdd.kind === 'missing' || findingToAdd.kind === 'unclear') {
          questionOrder = [...questionOrder, id];
        }
        selectedDecisionId = id;
        // H02 fix: highlight the applied item's quote, or clear highlight for a gap!
        activeSpan = findingToAdd.kind !== 'missing' ? findingToAdd.refs[0] : null;
      }

      return {
        ...state,
        nextDecisionSeq: nextSeq,
        byId,
        orderedIds,
        questionOrder,
        stagedSuggestions: remaining,
        selectedDecisionId,
        activeSpan,
        hasWork: true,
        announcement: `Applied suggestion from ${sug.provider} as pending review.`,
      };
    }

    case 'DISMISS_SUGGESTION': {
      return {
        ...state,
        stagedSuggestions: state.stagedSuggestions.filter((s) => s.id !== action.suggestionId),
      };
    }

    case 'SELECT_DECISION': {
      if (action.decisionId === null) {
        return { ...state, selectedDecisionId: null, activeSpan: null };
      }
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      let span: Span | null = null;
      if (action.span && state.analyzedSource !== null && isValidSpan(action.span, state.analyzedSource, state.revision)) {
        span = action.span;
      } else if (decision.finding.kind !== 'missing') {
        span = decision.finding.refs[0];
      }
      return {
        ...state,
        selectedDecisionId: decision.id,
        activeSpan: span,
      };
    }

    case 'SELECT_EVIDENCE': {
      if (state.analyzedSource === null) return state;
      if (!isValidSpan(action.span, state.analyzedSource, state.revision)) return state;
      return {
        ...state,
        activeSpan: action.span,
        announcement: `Selected source span [${action.span.start}, ${action.span.end}).`,
      };
    }

    case 'ADD_MANUAL_DECISION': {
      if (state.analyzedSource === null) return state;
      if (!isValidSpan(action.span, state.analyzedSource, state.revision)) {
        return {
          ...state,
          error: 'Select a valid non-empty phrase from the current analysed source before adding an item.',
        };
      }
      const quote = sliceSpan(state.analyzedSource, action.span);
      const nextSeq = state.nextDecisionSeq + 1;
      const id = `d-${state.revision}-m${nextSeq}`;
      const value = action.value.trim() || quote;
      const subject = canonicalSubject(action.subject || '').replace(/ /g, '_') || 'manual';

      // Phase: reviewer override wins; otherwise inherit from the selected clause or overlapping decisions.
      const inherited = action.phaseOverride
        ? { phase: action.phase || 'launch', ambiguous: false }
        : resolveManualPhase(state, action.span);
      const phase = inherited.phase;
      const ambiguous = inherited.ambiguous;
      const status = ambiguous ? 'unclear' : action.status;

      // Duplicate: attach the new quote to the equivalent row instead of creating a second one.
      if (action.duplicate !== 'separate' && !ambiguous) {
        const dup = findEquivalentDecision(state, action.field, subject, phase, status);
        if (dup && dup.finding.kind !== 'missing') {
          const hasRef = dup.finding.refs.some((r) => r.revision === action.span.revision && r.start <= action.span.start && r.end >= action.span.end);
          const attached: Decision = hasRef
            ? dup
            : ({ ...dup, finding: { ...dup.finding, refs: [...dup.finding.refs, action.span] } } as Decision);
          return {
            ...state,
            byId: { ...state.byId, [dup.id]: attached },
            selectedDecisionId: dup.id,
            activeSpan: action.span,
            error: null,
            hasWork: true,
            announcement: `"${value}" already exists in this phase. Attached the quote to the existing row instead of adding another.`,
          };
        }
      }

      // One validator for every path: record when the reviewer's wording goes beyond the quote.
      const grounded = isGroundedInRefs(value, state.analyzedSource, [action.span], `${action.field} ${subject.replace(/_/g, ' ')}`);
      const topic = { field: action.field, subject, phase };

      let finding: Finding;
      if (status === 'unclear') {
        finding = {
          kind: 'unclear',
          topic,
          refs: [action.span],
          reason: ambiguous
            ? `The selected words mention more than one phase, so "${value}" cannot be placed in a phase automatically.`
            : action.reason?.trim() || 'Added manually for clarification.',
          reasonCode: ambiguous ? 'MANUAL_PHASE_AMBIGUOUS' : 'MANUAL_UNCLEAR',
          value,
          ...(ambiguous ? { questionTemplate: `Should "${value}" be part of launch or a later phase?` } : {}),
        };
      } else {
        finding = {
          kind: 'confirmed',
          topic,
          refs: [action.span],
          scope: status,
          value,
          reasonCode: status === 'excluded' ? 'MANUAL_EXCLUSION' : 'MANUAL_INCLUSION',
          explanation: grounded
            ? `Reviewer-added from "${quote}".`
            : `Reviewer-added from "${quote}". The wording goes beyond the quote and needs your own confirmation.`,
        };
      }

      const decision: Decision = {
        id,
        finding,
        review: 'pending',
        sourceOrder: action.span.start,
        category: action.category,
        origin: 'manual',
        provenance: ['local'],
        reviewerAdded: true,
      };

      return {
        ...state,
        nextDecisionSeq: nextSeq,
        orderedIds: [...state.orderedIds, id],
        byId: { ...state.byId, [id]: decision },
        questionOrder: status === 'unclear' ? [...state.questionOrder, id] : state.questionOrder,
        selectedDecisionId: id,
        activeSpan: action.span,
        error: null,
        hasWork: true,
        announcement: ambiguous
          ? `Added "${value}" as an open question: the selected words mention more than one phase.`
          : `Added "${value}" as a reviewer-added item. Confirm it separately to include it in outputs.`,
      };
    }

    case 'ADD_COVERAGE_ITEM': {
      if (state.analyzedSource === null || state.isStale) return state;
      const item = selectCoverage(state).find((c) => c.id === action.itemId);
      if (!item) return state;
      // Never stronger than the wording: a question or uncertain phrase can only become an open question.
      const status = action.status ?? item.stance;
      const subject = item.label.toLowerCase().replace(/\s+/g, '_');
      const add = (span: Span, duplicate: 'attach' | 'separate'): ReviewAction => ({
        type: 'ADD_MANUAL_DECISION',
        sessionId: state.sessionId,
        span,
        field: 'feature',
        subject,
        status,
        value: item.label,
        category: 'scope',
        duplicate,
        reason: item.reason,
      });
      let next = reviewReducer(state, add(item.span, action.duplicate ?? 'attach'));
      // Repeated wording attaches to the row just added, so one requirement keeps every occurrence as evidence.
      for (const span of item.occurrences) next = reviewReducer(next, add(span, 'attach'));
      return next;
    }

    case 'IGNORE_COVERAGE': {
      if (state.analyzedSource === null || state.ignoredCoverageIds.includes(action.itemId)) return state;
      if (!selectCoverage(state).some((c) => c.id === action.itemId)) return state;
      return {
        ...state,
        ignoredCoverageIds: [...state.ignoredCoverageIds, action.itemId],
        announcement: 'Phrase set aside. It will not appear in any output. You can restore it from the coverage panel.',
      };
    }

    case 'RESTORE_COVERAGE': {
      if (!state.ignoredCoverageIds.includes(action.itemId)) return state;
      return {
        ...state,
        ignoredCoverageIds: state.ignoredCoverageIds.filter((id) => id !== action.itemId),
        announcement: 'Phrase restored to the coverage panel.',
      };
    }

    case 'ACCEPT': {
      const decision = state.byId[action.decisionId];
      if (!decision || state.analyzedSource === null || state.isStale) return state;
      if (decision.finding.kind === 'missing') {
        return {
          ...state,
          announcement: 'Missing fields cannot be approved as confirmed fact. Add evidence or keep it open.',
        };
      }
      if (decision.polarityConflict || decision.disputed) {
        return {
          ...state,
          announcement: 'Conflicting or disputed items cannot be accepted until you resolve the conflict.',
        };
      }
      if (decision.unsupportedEdit) {
        return {
          ...state,
          announcement: 'Edited wording is not supported by the attached client quote. Restore wording or add matching evidence.',
        };
      }
      if (!decision.finding.refs.every((r) => isValidSpan(r, state.analyzedSource!, state.revision))) {
        return {
          ...state,
          announcement: 'Cannot approve an item with stale or invalid source references.',
        };
      }
      const updated: Decision = { ...decision, review: 'accepted' };
      return {
        ...state,
        byId: { ...state.byId, [updated.id]: updated },
        hasWork: true,
        announcement:
          updated.finding.kind === 'unclear'
            ? 'Question kept as open.'
            : updated.finding.kind === 'confirmed' && updated.finding.scope === 'excluded'
              ? 'Confirmed exclusion accepted.'
              : 'Accepted into confirmed brief.',
      };
    }

    // Atomic O(n) bulk confirm replacing repeated ACCEPT dispatches (also skips conflicts & unsupported edits!).
    case 'ACCEPT_ALL_CONFIRMED': {
      if (state.analyzedSource === null || state.isStale) return state;
      const byId = { ...state.byId };
      let acceptedCount = 0;
      let skippedCount = 0;
      // Subjects both included and excluded (in any field) are never bulk-confirmed (P1-6).
      const conflicted = new Set(findScopeConflicts(state.orderedIds.map((i) => byId[i]!).filter(Boolean)).flatMap((c) => c.decisionIds));

      for (const id of state.orderedIds) {
        const d = byId[id];
        if (!d || d.review !== 'pending' || d.finding.kind !== 'confirmed') continue;
        if (d.polarityConflict || d.disputed || d.unsupportedEdit || d.reviewerAdded || conflicted.has(id)) {
          skippedCount++;
          continue;
        }
        if (!d.finding.refs.every((r) => isValidSpan(r, state.analyzedSource!, state.revision))) {
          skippedCount++;
          continue;
        }
        byId[id] = { ...d, review: 'accepted' };
        acceptedCount++;
      }

      if (acceptedCount === 0 && skippedCount === 0) return state;

      return {
        ...state,
        byId,
        hasWork: true,
        announcement:
          skippedCount > 0
            ? `Confirmed ${acceptedCount} evidence-backed items. Kept ${skippedCount} unverified or conflicting item(s) pending.`
            : `Confirmed ${acceptedCount} evidence-backed ${acceptedCount === 1 ? 'item' : 'items'}.`,
      };
    }

    case 'MARK_UNCLEAR': {
      const decision = state.byId[action.decisionId];
      if (!decision || decision.finding.kind === 'missing') return state;
      const value = decision.finding.kind === 'confirmed' ? decision.finding.value : decision.finding.value ?? '';
      const updated: Decision = {
        ...decision,
        finding: {
          kind: 'unclear',
          topic: decision.finding.topic,
          refs: decision.finding.refs,
          reason: action.reason?.trim() || 'Marked unclear during human review.',
          reasonCode: 'MANUAL_UNCLEAR',
          value,
        },
        review: 'pending',
        questionHidden: false,
      };
      const questionOrder = state.questionOrder.includes(updated.id)
        ? state.questionOrder
        : [...state.questionOrder, updated.id];
      return {
        ...state,
        byId: { ...state.byId, [updated.id]: updated },
        questionOrder,
        hasWork: true,
        announcement: 'Item marked unclear and removed from confirmed scope.',
      };
    }

    case 'CHANGE_SCOPE': {
      const decision = state.byId[action.decisionId];
      if (!decision || decision.finding.kind === 'missing') return state;
      const currentVal =
        decision.finding.kind === 'confirmed'
          ? decision.finding.value
          : decision.finding.value ?? (state.analyzedSource ? sliceSpan(state.analyzedSource, decision.finding.refs[0]) : '');
      const updated: Decision = {
        ...decision,
        finding: {
          kind: 'confirmed',
          topic: decision.finding.topic,
          refs: decision.finding.refs,
          scope: action.scope,
          value: currentVal,
          reasonCode: action.scope === 'excluded' ? 'REVIEWER_EXCLUDED' : 'REVIEWER_INCLUDED',
          explanation: `Scope changed to ${action.scope} during review — please confirm.`,
        },
        review: 'pending',
        disputed: false,
        polarityConflict: false,
      };
      return {
        ...state,
        byId: { ...state.byId, [updated.id]: updated },
        hasWork: true,
        announcement: `Changed item to ${action.scope}. Re-review and confirm when ready.`,
      };
    }

    case 'DISMISS': {
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      return {
        ...state,
        byId: { ...state.byId, [decision.id]: { ...decision, review: 'dismissed' } },
        hasWork: true,
        announcement: 'Item dismissed (reversible — you can reopen it anytime).',
      };
    }

    case 'REOPEN': {
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      return {
        ...state,
        byId: { ...state.byId, [decision.id]: { ...decision, review: 'pending', questionHidden: false } },
        hasWork: true,
        announcement: 'Item reopened as pending review.',
      };
    }

    // B05 fix: check evidence grounding when wording is edited. Free-form ungrounded additions
    // are flagged unsupportedEdit so bulk confirm and client checklist cannot certify them!
    case 'EDIT_VALUE': {
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      const trimmed = action.value.trim();
      if (!trimmed) return state;

      let unsupportedEdit = false;
      if (state.analyzedSource !== null && decision.finding.kind !== 'missing') {
        unsupportedEdit = !isGroundedInRefs(
          trimmed,
          state.analyzedSource,
          decision.finding.refs,
          originalWording(decision),
        );
      }

      const updated: Decision = {
        ...decision,
        editedValue: trimmed,
        review: 'pending',
        unsupportedEdit,
      };

      return {
        ...state,
        byId: { ...state.byId, [decision.id]: updated },
        hasWork: true,
        announcement: unsupportedEdit
          ? 'Wording saved as an unverified reviewer edit — it is not supported by the attached quote and will stay out of the confirmed checklist.'
          : 'Wording updated and approval cleared. Re-verify against the source quote.',
      };
    }

    case 'SET_NOTE': {
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      return {
        ...state,
        byId: { ...state.byId, [decision.id]: { ...decision, note: action.note } },
        hasWork: true,
      };
    }

    case 'EDIT_QUESTION': {
      const group = findQuestionGroup(state, action.decisionId);
      if (!group) return state;
      const byId = { ...state.byId };
      for (const id of group.decisionIds) {
        const d = byId[id];
        if (d) byId[id] = { ...d, questionOverride: action.text };
      }
      return { ...state, byId, hasWork: true };
    }

    case 'HIDE_QUESTION': {
      const group = findQuestionGroup(state, action.decisionId);
      if (!group) return state;
      const byId = { ...state.byId };
      for (const id of group.decisionIds) {
        const d = byId[id];
        if (d) byId[id] = { ...d, questionHidden: action.hidden };
      }
      return {
        ...state,
        byId,
        hasWork: true,
        announcement: action.hidden
          ? 'Question prompt hidden. The underlying field remains visibly open.'
          : 'Question prompt restored.',
      };
    }

    case 'MOVE_QUESTION': {
      const visible = selectQuestionPartition(state).visible;
      const idx = visible.findIndex((g) => g.id === action.decisionId || g.decisionIds.includes(action.decisionId));
      if (idx < 0) return state;
      const targetIdx = action.direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= visible.length) return state;

      const reordered = [...visible];
      const moving = reordered[idx]!;
      reordered[idx] = reordered[targetIdx]!;
      reordered[targetIdx] = moving;

      // Each group keeps all of its members together so the order never splits a grouped question.
      const reorderedIds = reordered.flatMap((g) => g.decisionIds);
      const reorderedSet = new Set(reorderedIds);
      const remaining = state.questionOrder.filter((id) => !reorderedSet.has(id));
      return {
        ...state,
        questionOrder: [...reorderedIds, ...remaining],
        hasWork: true,
        announcement: `Moved question ${action.direction} to position ${targetIdx + 1}.`,
      };
    }

    // H09 fix: restrict dispute pairing to competing values for the SAME decision/topic!
    case 'MARK_DISPUTED': {
      const first = state.byId[action.firstId];
      const second = state.byId[action.secondId];
      if (!first || !second || first.id === second.id) return state;
      if (first.finding.kind === 'missing' || second.finding.kind === 'missing') return state;
      if (state.analyzedSource === null) return state;

      const sameSubject =
        normalizeToken(first.finding.topic.subject) === normalizeToken(second.finding.topic.subject);
      const sameField = first.finding.topic.field === second.finding.topic.field;
      const isPolarityCompetition =
        sameSubject &&
        ((first.finding.topic.field === 'exclusion' && second.finding.topic.field === 'feature') ||
          (second.finding.topic.field === 'exclusion' && first.finding.topic.field === 'feature'));

      if (!sameField && !isPolarityCompetition) {
        return {
          ...state,
          announcement: 'Cannot mark unrelated items as disputed — select two competing values for the same topic.',
        };
      }
      if (sameField && !sameSubject) {
        return {
          ...state,
          announcement: 'Cannot mark different subjects as disputed — select two competing quotes for the same decision.',
        };
      }

      const combinedRefs: Span[] = [...first.finding.refs];
      for (const r of second.finding.refs) {
        if (!combinedRefs.some((e) => e.revision === r.revision && e.start === r.start && e.end === r.end)) {
          combinedRefs.push(r);
        }
      }

      const nextSeq = state.nextDecisionSeq + 1;
      const disputeId = `d-${state.revision}-disp${nextSeq}`;
      const q1 = sliceSpan(state.analyzedSource, first.finding.refs[0]);
      const q2 = sliceSpan(state.analyzedSource, second.finding.refs[0]);

      const disputeDecision: Decision = {
        id: disputeId,
        finding: {
          kind: 'unclear',
          topic: first.finding.topic,
          refs: combinedRefs as [Span, ...Span[]],
          reason: `Competing statements flagged as disputed: "${q1}" vs "${q2}". Neither value is confirmed.`,
          reasonCode: 'MANUAL_DISPUTE',
          value: `Disputed: ${q1} vs ${q2}`,
          questionTemplate:
            action.questionText?.trim() ||
            `Your message mentions both "${q1}" and "${q2}" for ${first.finding.topic.subject}. Which one applies?`,
        },
        review: 'pending',
        disputed: true,
        sourceOrder: Math.min(first.sourceOrder, second.sourceOrder),
        category: first.category,
        origin: 'disputed',
        provenance: Array.from(new Set([...(first.provenance ?? ['local']), ...(second.provenance ?? ['local'])])),
      };

      const byId = { ...state.byId };
      delete byId[first.id];
      delete byId[second.id];
      byId[disputeId] = disputeDecision;

      return {
        ...state,
        nextDecisionSeq: nextSeq,
        orderedIds: state.orderedIds.filter((id) => id !== first.id && id !== second.id).concat(disputeId),
        byId,
        questionOrder: state.questionOrder.filter((id) => id !== first.id && id !== second.id).concat(disputeId),
        selectedDecisionId: disputeId,
        activeSpan: combinedRefs[0] ?? null,
        hasWork: true,
        announcement: `Marked "${q1}" and "${q2}" as one disputed unclear decision. Neither value is in confirmed scope.`,
      };
    }

    // B05 fix: validate grounding of EACH split child independently, and preserve manual questionOrder!
    case 'SPLIT_DECISION': {
      const target = state.byId[action.decisionId];
      if (!target || target.finding.kind === 'missing') return state;
      const cleanParts = action.parts.map((p) => p.trim()).filter(Boolean);
      if (cleanParts.length < 2) return state;

      let nextSeq = state.nextDecisionSeq;
      const byId = { ...state.byId };
      delete byId[target.id];
      const newIds: string[] = [];
      let anyUnsupported = false;

      for (const part of cleanParts) {
        nextSeq += 1;
        const id = `d-${state.revision}-sp${nextSeq}`;
        const unsupportedEdit =
          state.analyzedSource !== null
            ? !isGroundedInRefs(part, state.analyzedSource, target.finding.refs, originalWording(target))
            : false;
        if (unsupportedEdit) anyUnsupported = true;

        const finding: Finding =
          target.finding.kind === 'confirmed'
            ? {
                ...target.finding,
                value: part,
                explanation: unsupportedEdit
                  ? 'Split child is not directly supported by the attached quote — stays outside confirmed checklist.'
                  : 'Split from original item while keeping exact source evidence.',
              }
            : { ...target.finding, value: part };

        byId[id] = {
          id,
          finding,
          review: 'pending',
          sourceOrder: target.sourceOrder,
          category: target.category,
          origin: 'split',
          ...(unsupportedEdit ? { unsupportedEdit: true } : {}),
          ...(target.provenance ? { provenance: [...target.provenance] } : {}),
        };
        newIds.push(id);
      }

      const targetIndex = state.orderedIds.indexOf(target.id);
      const orderedIds = [...state.orderedIds];
      if (targetIndex >= 0) orderedIds.splice(targetIndex, 1, ...newIds);
      else orderedIds.push(...newIds);

      // Preserve existing manual questionOrder instead of resetting it!
      const qIdx = state.questionOrder.indexOf(target.id);
      const questionOrder = [...state.questionOrder];
      if (qIdx >= 0) questionOrder.splice(qIdx, 1, ...newIds);
      else questionOrder.push(...newIds);

      return {
        ...state,
        nextDecisionSeq: nextSeq,
        orderedIds,
        byId,
        questionOrder,
        selectedDecisionId: newIds[0] ?? null,
        hasWork: true,
        announcement: anyUnsupported
          ? `Split into ${newIds.length} items. One or more additions are unverified against the original quote and will stay out of the checklist.`
          : `Split item into ${newIds.length} pending items. Original evidence preserved.`,
      };
    }

    // B04 fix: atomically reject merging incompatible decisions (e.g. Menu + No online ordering at launch)!
    // Preserve notes and questionOverride on compatible duplicate merges.
    case 'MERGE_DECISIONS': {
      const primary = state.byId[action.primaryId];
      const secondary = state.byId[action.secondaryId];
      if (!primary || !secondary || primary.id === secondary.id) return state;
      if (primary.finding.kind === 'missing' || secondary.finding.kind === 'missing') return state;

      const sameKind = primary.finding.kind === secondary.finding.kind;
      const sameField = primary.finding.topic.field === secondary.finding.topic.field;
      const sameSubject =
        normalizeToken(primary.finding.topic.subject) === normalizeToken(secondary.finding.topic.subject);
      const samePhase = primary.finding.topic.phase === secondary.finding.topic.phase;
      const samePolarity =
        primary.finding.kind !== 'confirmed' ||
        secondary.finding.kind !== 'confirmed' ||
        primary.finding.scope === secondary.finding.scope;

      // Exact normalized quantities and currencies must agree, so "3 pages" never absorbs "5 pages".
      const qa = extractQuantitiesAndCurrencies(decisionValueText(primary));
      const qb = extractQuantitiesAndCurrencies(decisionValueText(secondary));
      const sameSet = (x: Set<string>, y: Set<string>) => x.size === y.size && [...x].every((v) => y.has(v));
      const sameFigures = sameSet(qa.quantities, qb.quantities) && sameSet(qa.currencies, qb.currencies);

      if (!sameKind || !sameField || !sameSubject || !samePhase || !samePolarity || !sameFigures) {
        return {
          ...state,
          announcement:
            'Merge blocked: only compatible duplicate items with matching topic, phase, polarity, and amounts can be merged. Exclusions cannot be merged into included tasks.',
        };
      }

      const combinedRefs: Span[] = [...primary.finding.refs];
      for (const r of secondary.finding.refs) {
        if (!combinedRefs.some((e) => e.revision === r.revision && e.start === r.start && e.end === r.end)) {
          combinedRefs.push(r);
        }
      }

      const combinedNote = [primary.note, secondary.note].filter((n) => n && n.trim().length > 0).join('\n');
      const mergedQuestion = primary.questionOverride ?? secondary.questionOverride;

      const merged: Decision = {
        ...primary,
        finding: {
          ...primary.finding,
          refs: combinedRefs as [Span, ...Span[]],
        },
        review: 'pending',
        origin: 'merged',
        provenance: Array.from(new Set([...(primary.provenance ?? ['local']), ...(secondary.provenance ?? ['local'])])),
        ...(combinedNote ? { note: combinedNote } : {}),
        ...(mergedQuestion !== undefined ? { questionOverride: mergedQuestion } : {}),
      };

      const byId = { ...state.byId };
      delete byId[secondary.id];
      byId[primary.id] = merged;

      return {
        ...state,
        byId,
        orderedIds: state.orderedIds.filter((id) => id !== secondary.id),
        questionOrder: state.questionOrder.filter((id) => id !== secondary.id),
        selectedDecisionId: primary.id,
        hasWork: true,
        announcement: 'Merged compatible duplicate evidence into one pending item.',
      };
    }

    case 'SET_OUTPUT_MODE': {
      return { ...state, outputMode: action.mode };
    }

    case 'ANNOUNCE': {
      return { ...state, announcement: action.message };
    }

    default:
      return state;
  }
}

const CATEGORY_ORDER: Record<QuestionCategory, number> = {
  scope: 0,
  dependencies: 1,
  timing: 2,
  acceptance: 3,
  preferences: 4,
};

function computeDefaultQuestionOrder(orderedIds: string[], byId: Record<string, Decision>): string[] {
  const candidates = orderedIds
    .map((id) => byId[id])
    .filter((d): d is Decision => Boolean(d));

  candidates.sort((a, b) => {
    const ca = CATEGORY_ORDER[a.category];
    const cb = CATEGORY_ORDER[b.category];
    if (ca !== cb) return ca - cb;
    return a.sourceOrder - b.sourceOrder;
  });

  return candidates.map((d) => d.id);
}

