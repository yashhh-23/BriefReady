import { isValidSpan, sliceSpan } from '../domain/evidence';
import type { Decision, Finding, ProfileId, ProviderId, QuestionCategory, Span } from '../domain/types';
import type { ReviewAction, ReviewState } from './actions';

const IDLE_AI_BANNER = { status: 'idle' as const, provider: null, message: null };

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
  };
}

/**
 * Derive staleness from ALL three snapshot axes: source text, profile ID, and profile version (P0 fix #2).
 */
export function computeIsStale(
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

/**
 * Pure review state reducer enforcing every evidence, profile, and async-race guard.
 */
export function reviewReducer(state: ReviewState, action: ReviewAction): ReviewState {
  if (action.type === 'CLEAR') {
    return {
      ...createInitialReviewState(state.sessionId + 1),
      announcement: 'Cleared session. Ready for a new client request.',
    };
  }

  // Guard: ignore stale events belonging to a previous session.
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
        // Changing source invalidates any in-flight AI run immediately.
        activeRunId: changed ? null : state.activeRunId,
        stagedSuggestions: changed ? [] : state.stagedSuggestions,
        aiBanner: changed ? IDLE_AI_BANNER : state.aiBanner,
        error: null,
        lastErrorCode: null,
        hasWork: action.value.length > 0 || state.orderedIds.length > 0,
        announcement:
          nextStale && !state.isStale
            ? 'Source text changed. Outputs are marked stale until you re-run review or cancel changes.'
            : state.error
              ? ''
              : state.announcement,
      };
    }

    case 'SET_PROFILE': {
      const nextVersion = action.profileVersion ?? (action.profileId === state.analyzedProfileId ? state.analyzedProfileVersion : state.profileVersion);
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
          ? `Profile changed to ${action.profileId === 'website' ? 'Website' : 'General'}. Re-run review or cancel to keep the previous brief.`
          : `Profile set to ${action.profileId === 'website' ? 'Website' : 'General'}.`,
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
        announcement: 'Changes cancelled. Restored the analysed source and profile snapshot.',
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

      return {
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
      // Strict async race guards: ignore if run, revision, profile, mode, or staleness changed!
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

      if (sug.action === 'corroborate' && sug.targetDecisionId && byId[sug.targetDecisionId]) {
        const existing = byId[sug.targetDecisionId]!;
        const pSet = new Set<ProviderId>(existing.provenance ?? ['local']);
        pSet.add(sug.provider);
        byId[existing.id] = { ...existing, provenance: Array.from(pSet) };
      } else if (sug.action === 'flag_unclear' && sug.targetDecisionId && byId[sug.targetDecisionId]) {
        const existing = byId[sug.targetDecisionId]!;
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
      } else {
        nextSeq += 1;
        const id = `d-${state.revision}-ai${nextSeq}`;
        const decision: Decision = {
          id,
          finding: sug.finding,
          review: 'pending',
          sourceOrder: sug.finding.kind !== 'missing' ? sug.finding.refs[0].start : 200_000 + nextSeq,
          category: sug.category,
          origin: 'auto',
          provenance: [sug.provider],
          ...(sug.clauseSpan ? { clauseSpan: sug.clauseSpan } : {}),
        };
        byId[id] = decision;
        orderedIds = [...orderedIds, id];
        if (sug.finding.kind === 'missing' || sug.finding.kind === 'unclear') {
          questionOrder = [...questionOrder, id];
        }
        selectedDecisionId = id;
      }

      return {
        ...state,
        nextDecisionSeq: nextSeq,
        byId,
        orderedIds,
        questionOrder,
        stagedSuggestions: remaining,
        selectedDecisionId,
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

      let finding: Finding;
      if (action.status === 'unclear') {
        finding = {
          kind: 'unclear',
          topic: { field: action.field, subject: action.subject || 'manual', phase: action.phase || 'launch' },
          refs: [action.span],
          reason: action.reason?.trim() || 'Added manually for clarification.',
          reasonCode: 'MANUAL_UNCLEAR',
          value,
        };
      } else {
        finding = {
          kind: 'confirmed',
          topic: { field: action.field, subject: action.subject || 'manual', phase: action.phase || 'launch' },
          refs: [action.span],
          scope: action.status,
          value,
          reasonCode: action.status === 'excluded' ? 'MANUAL_EXCLUSION' : 'MANUAL_INCLUSION',
          explanation: `Manually tagged from "${quote}".`,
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
      };

      const byId = { ...state.byId, [id]: decision };
      const orderedIds = [...state.orderedIds, id];
      return {
        ...state,
        nextDecisionSeq: nextSeq,
        orderedIds,
        byId,
        questionOrder: action.status === 'unclear' ? [...state.questionOrder, id] : state.questionOrder,
        selectedDecisionId: id,
        activeSpan: action.span,
        error: null,
        hasWork: true,
        announcement: `Added "${value}" as pending review item. Verify it to include it in outputs.`,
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
            ? 'Acknowledged as an open unclear item.'
            : updated.finding.kind === 'confirmed' && updated.finding.scope === 'excluded'
              ? 'Confirmed exclusion accepted.'
              : 'Accepted into confirmed brief.',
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
          explanation: `Scope changed to ${action.scope} during review — please approve.`,
        },
        review: 'pending',
        disputed: false,
      };
      return {
        ...state,
        byId: { ...state.byId, [updated.id]: updated },
        hasWork: true,
        announcement: `Changed item to ${action.scope}. Re-review and approve when ready.`,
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

    case 'EDIT_VALUE': {
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      const trimmed = action.value.trim();
      if (!trimmed) return state;
      return {
        ...state,
        byId: { ...state.byId, [decision.id]: { ...decision, editedValue: trimmed, review: 'pending' } },
        hasWork: true,
        announcement: 'Wording updated and approval cleared. Re-verify against the source quote.',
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
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      return {
        ...state,
        byId: { ...state.byId, [decision.id]: { ...decision, questionOverride: action.text } },
        hasWork: true,
      };
    }

    case 'HIDE_QUESTION': {
      const decision = state.byId[action.decisionId];
      if (!decision) return state;
      return {
        ...state,
        byId: { ...state.byId, [decision.id]: { ...decision, questionHidden: action.hidden } },
        hasWork: true,
        announcement: action.hidden
          ? 'Question prompt hidden. The underlying field remains visibly open.'
          : 'Question prompt restored.',
      };
    }

    case 'MOVE_QUESTION': {
      const visibleIds = getOpenQuestionIds(state);
      const idx = visibleIds.indexOf(action.decisionId);
      if (idx < 0) return state;
      const targetIdx = action.direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= visibleIds.length) return state;

      const reordered = [...visibleIds];
      const moving = reordered[idx]!;
      reordered[idx] = reordered[targetIdx]!;
      reordered[targetIdx] = moving;

      const reorderedSet = new Set(reordered);
      const remaining = state.questionOrder.filter((id) => !reorderedSet.has(id));
      return {
        ...state,
        questionOrder: [...reordered, ...remaining],
        hasWork: true,
        announcement: `Moved question ${action.direction} to position ${targetIdx + 1}.`,
      };
    }

    case 'MARK_DISPUTED': {
      const first = state.byId[action.firstId];
      const second = state.byId[action.secondId];
      if (!first || !second || first.id === second.id) return state;
      if (first.finding.kind === 'missing' || second.finding.kind === 'missing') return state;
      if (state.analyzedSource === null) return state;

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

    case 'SPLIT_DECISION': {
      const target = state.byId[action.decisionId];
      if (!target || target.finding.kind === 'missing') return state;
      const cleanParts = action.parts.map((p) => p.trim()).filter(Boolean);
      if (cleanParts.length < 2) return state;

      let nextSeq = state.nextDecisionSeq;
      const byId = { ...state.byId };
      delete byId[target.id];
      const newIds: string[] = [];

      for (const part of cleanParts) {
        nextSeq += 1;
        const id = `d-${state.revision}-sp${nextSeq}`;
        const finding: Finding =
          target.finding.kind === 'confirmed'
            ? {
                ...target.finding,
                value: part,
                explanation: 'Split from original item while keeping exact source evidence.',
              }
            : { ...target.finding, value: part };
        byId[id] = {
          id,
          finding,
          review: 'pending',
          sourceOrder: target.sourceOrder,
          category: target.category,
          origin: 'split',
          ...(target.provenance ? { provenance: [...target.provenance] } : {}),
        };
        newIds.push(id);
      }

      const targetIndex = state.orderedIds.indexOf(target.id);
      const orderedIds = [...state.orderedIds];
      if (targetIndex >= 0) orderedIds.splice(targetIndex, 1, ...newIds);
      else orderedIds.push(...newIds);

      return {
        ...state,
        nextDecisionSeq: nextSeq,
        orderedIds,
        byId,
        questionOrder: computeDefaultQuestionOrder(orderedIds, byId),
        selectedDecisionId: newIds[0] ?? null,
        hasWork: true,
        announcement: `Split item into ${newIds.length} pending items. Original evidence preserved.`,
      };
    }

    case 'MERGE_DECISIONS': {
      const primary = state.byId[action.primaryId];
      const secondary = state.byId[action.secondaryId];
      if (!primary || !secondary || primary.id === secondary.id) return state;
      if (primary.finding.kind === 'missing' || secondary.finding.kind === 'missing') return state;

      const combinedRefs: Span[] = [...primary.finding.refs];
      for (const r of secondary.finding.refs) {
        if (!combinedRefs.some((e) => e.revision === r.revision && e.start === r.start && e.end === r.end)) {
          combinedRefs.push(r);
        }
      }

      const merged: Decision = {
        ...primary,
        finding: {
          ...primary.finding,
          refs: combinedRefs as [Span, ...Span[]],
        },
        review: 'pending',
        origin: 'merged',
        provenance: Array.from(new Set([...(primary.provenance ?? ['local']), ...(secondary.provenance ?? ['local'])])),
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
        announcement: 'Merged duplicate evidence into one pending item.',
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

function getOpenQuestionIds(state: ReviewState): string[] {
  return state.questionOrder.filter((id) => {
    const d = state.byId[id];
    if (!d) return false;
    if (d.review === 'dismissed') return false;
    if (d.questionHidden) return false;
    return d.finding.kind === 'missing' || d.finding.kind === 'unclear';
  });
}
