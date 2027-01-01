import { canonicalSubject, isValidSpan, sliceSpan, validateSourceInput } from '../domain/evidence';
import type { AnalysisResult, Decision, ProfileId, ReviewProfile, SegmenterAdapter } from '../domain/types';
import { analyzeRequest } from '../engine/analyze';
import type { ReviewState } from './actions';
import { diffAnswerStates, type AnswerDiff } from './answerDiff';

const REPLY_SEPARATOR = '\n\n';

export interface PreviewBaseline {
  sessionId: number;
  revision: number;
  profileId: ProfileId;
  profileVersion: string;
  targetGroupId: string;
  changeCounter: string;
}

export interface AnswerPreviewResult {
  baseline: PreviewBaseline;
  replyText: string;
  combinedSource: string;
  nextRevision: number;
  nextSeq: number;
  analysisResult: AnalysisResult;
  /** Decisions with safely carried-forward approvals/edits for unchanged semantic prefixes. */
  decisions: Decision[];
  questionOrder: string[];
  diff: AnswerDiff;
  canApply: boolean;
  applyBlockReason: string | null;
}

/**
 * Deterministic fingerprint of every review field that affects outputs.
 * Changes on any approval, dismissal, edit, hide, reorder, AI merge, or source edit
 * so stale previews are rejected automatically without extra state bookkeeping.
 */
export function computeChangeCounter(state: ReviewState): string {
  const parts: string[] = [
    String(state.sessionId),
    String(state.revision),
    state.analyzedProfileId ?? '',
    state.analyzedProfileVersion ?? '',
    state.isStale ? 'stale' : 'fresh',
    String(state.analyzedSource?.length ?? 0),
    state.questionOrder.join(','),
    state.orderedIds.join(','),
  ];
  for (const id of state.orderedIds) {
    const d = state.byId[id];
    if (!d) continue;
    const refsLen = d.finding.kind === 'missing' ? 0 : d.finding.refs.length;
    parts.push(
      `${d.id}:${d.review}:${d.finding.kind}:${d.editedValue ?? ''}:${d.questionOverride ?? ''}:${d.questionHidden ? 'h' : 'v'}:${refsLen}:${d.note ?? ''}`,
    );
  }
  return parts.join('|');
}

export function capturePreviewBaseline(state: ReviewState, targetGroupId: string): PreviewBaseline | null {
  if (
    state.analyzedSource === null ||
    state.isStale ||
    state.analyzedProfileId === null ||
    state.analyzedProfileVersion === null
  ) {
    return null;
  }
  return {
    sessionId: state.sessionId,
    revision: state.revision,
    profileId: state.analyzedProfileId,
    profileVersion: state.analyzedProfileVersion,
    targetGroupId,
    changeCounter: computeChangeCounter(state),
  };
}

function decisionSemanticKey(d: Decision): string {
  const { field, subject, phase } = d.finding.topic;
  const scope = d.finding.kind === 'confirmed' ? d.finding.scope : '';
  return `${field}|${canonicalSubject(subject)}|${phase}|${d.finding.kind}|${scope}`;
}

/**
 * Pure, local-only simulation for one appended client reply.
 * Runs the existing deterministic analyzer ONCE on a temporary combined string.
 * Never triggers AI, autosave, clipboard writes, or production state updates.
 */
export function buildAnswerPreview(
  state: ReviewState,
  profile: ReviewProfile,
  segmenter: SegmenterAdapter,
  targetGroupId: string,
  replyText: string,
): { ok: true; preview: AnswerPreviewResult } | { ok: false; error: string } {
  const baseline = capturePreviewBaseline(state, targetGroupId);
  if (!baseline || state.analyzedSource === null) {
    return {
      ok: false,
      error: 'Re-run review or cancel source changes before previewing a client answer.',
    };
  }
  if (state.activeRunId !== null) {
    return {
      ok: false,
      error: 'Wait for the active AI check to finish before previewing an answer.',
    };
  }

  const replyCheck = validateSourceInput(replyText);
  if (!replyCheck.ok) {
    const msg = replyCheck.message ?? '';
    return {
      ok: false,
      error: msg.includes('client request')
        ? 'Please enter a client answer with visible text before previewing.'
        : msg || 'Please enter a valid client answer.',
    };
  }

  const combinedSource = `${state.analyzedSource}${REPLY_SEPARATOR}${replyText}`;
  const combinedCheck = validateSourceInput(combinedSource);
  if (!combinedCheck.ok) {
    return {
      ok: false,
      error: `Combined message with this reply exceeds the 10,000-character limit (${combinedCheck.codePoints} characters). Nothing was truncated.`,
    };
  }

  const nextRevision = state.revision + 1;
  const startSeq = state.nextDecisionSeq;
  let seq = startSeq;
  const analysisResult = analyzeRequest({
    source: combinedSource,
    revision: nextRevision,
    profile,
    segmenter,
    nextId: () => `d-${nextRevision}-${++seq}`,
  });

  // Index prior decisions by semantic key so approvals/edits carry over ONLY on unique, verbatim matches.
  const priorSource = state.analyzedSource;
  const priorByKey = new Map<string, Decision[]>();
  let hasManualEdits = false;
  for (const id of state.orderedIds) {
    const d = state.byId[id];
    if (!d) continue;
    if (d.origin === 'manual' || d.reviewerAdded) hasManualEdits = true;
    const k = decisionSemanticKey(d);
    const list = priorByKey.get(k) ?? [];
    list.push(d);
    priorByKey.set(k, list);
  }

  const newCounts = new Map<string, number>();
  for (const d of analysisResult.decisions) {
    const k = decisionSemanticKey(d);
    newCounts.set(k, (newCounts.get(k) ?? 0) + 1);
  }

  const mergedDecisions: Decision[] = analysisResult.decisions.map((fresh) => {
    const k = decisionSemanticKey(fresh);
    const priorList = priorByKey.get(k) ?? [];
    if (priorList.length !== 1 || newCounts.get(k) !== 1) return fresh;
    const prior = priorList[0]!;
    if (prior.finding.kind === 'missing' && fresh.finding.kind === 'missing') {
      return {
        ...fresh,
        ...(prior.questionOverride !== undefined ? { questionOverride: prior.questionOverride } : {}),
        ...(prior.questionHidden ? { questionHidden: prior.questionHidden } : {}),
        ...(prior.note !== undefined ? { note: prior.note } : {}),
      };
    }
    if (prior.finding.kind !== 'missing' && fresh.finding.kind !== 'missing') {
      // Carry approval only when EVERY prior quote is strictly inside the unchanged prefix and matches verbatim.
      const prefixStable = prior.finding.refs.every(
        (r) =>
          isValidSpan(r, priorSource, state.revision) &&
          r.end <= priorSource.length &&
          sliceSpan(combinedSource, { ...r, revision: nextRevision }) === sliceSpan(priorSource, r),
      );
      if (!prefixStable) return fresh;
      const sameValue =
        (prior.finding.kind === 'confirmed' && fresh.finding.kind === 'confirmed' && prior.finding.value === fresh.finding.value) ||
        (prior.finding.kind === 'unclear' && fresh.finding.kind === 'unclear' && prior.finding.value === fresh.finding.value);
      if (!sameValue) return fresh;
      return {
        ...fresh,
        review: prior.review,
        ...(prior.editedValue !== undefined ? { editedValue: prior.editedValue } : {}),
        ...(prior.questionOverride !== undefined ? { questionOverride: prior.questionOverride } : {}),
        ...(prior.questionHidden ? { questionHidden: prior.questionHidden } : {}),
        ...(prior.note !== undefined ? { note: prior.note } : {}),
      };
    }
    return fresh;
  });

  const candidateById: Record<string, Decision> = {};
  const candidateOrderedIds: string[] = [];
  for (const d of mergedDecisions) {
    candidateById[d.id] = d;
    candidateOrderedIds.push(d.id);
  }

  const candidateState: ReviewState = {
    ...state,
    analyzedSource: combinedSource,
    draftSource: combinedSource,
    revision: nextRevision,
    isStale: false,
    orderedIds: candidateOrderedIds,
    byId: candidateById,
    questionOrder: candidateOrderedIds,
    nextDecisionSeq: seq,
  };

  const diff = diffAnswerStates(state, candidateState);

  return {
    ok: true,
    preview: {
      baseline,
      replyText,
      combinedSource,
      nextRevision,
      nextSeq: seq,
      analysisResult,
      decisions: mergedDecisions,
      questionOrder: candidateOrderedIds,
      diff,
      canApply: !hasManualEdits,
      applyBlockReason: hasManualEdits
        ? 'Manual reviewer-added items exist in this review. Use full re-run review so manual items are not lost.'
        : null,
    },
  };
}
