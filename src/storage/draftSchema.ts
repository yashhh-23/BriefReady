import { MAX_CODE_POINTS } from '../../shared/contracts';
import type {
  Decision,
  Diagnostic,
  FeaturePhrase,
  Finding,
  OutputMode,
  ProfileId,
  Span,
  Topic,
} from '../domain/types';
import type { ReviewState } from '../review/actions';
import type { RestorableDraft } from '../review/restore';

/**
 * Saved-draft format. The field lists below are explicit allowlists in both directions:
 * `projectDraft` copies only these fields out of review state, and `validateRecord` rebuilds
 * only these fields from whatever was stored. Private notes, consent, staged AI suggestions,
 * undo snapshots, run IDs, keys, selection and any derived output are never part of it.
 */
export const DRAFT_SCHEMA_VERSION = 1;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** A save time this far ahead of the clock is treated as corrupt rather than trusted. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const MAX_DECISIONS = 1000;
const MAX_REFS = 100;
const MAX_STRING = 20_000;
const MAX_LIST = 5000;

export interface PersistedDecision {
  id: string;
  finding: Finding;
  review: Decision['review'];
  editedValue?: string;
  questionOverride?: string;
  questionHidden?: boolean;
  disputed?: boolean;
  polarityConflict?: boolean;
  unsupportedEdit?: boolean;
  reviewerAdded?: boolean;
  sourceOrder: number;
  category: Decision['category'];
  origin: Decision['origin'];
  provenance?: Decision['provenance'];
  clauseSpan?: Span;
}

export interface PersistedAnalysis {
  analyzedSource: string;
  analyzedProfileId: ProfileId;
  analyzedProfileVersion: string;
  revision: number;
  nextDecisionSeq: number;
  orderedIds: string[];
  decisions: PersistedDecision[];
  questionOrder: string[];
  outputMode: OutputMode;
  diagnostics: Diagnostic[];
  /** Spans only. The sentence text is re-sliced from the analysed source on restore. */
  unclassified: Span[];
  /** Coverage prompts and ignored IDs belong to this exact revision and are saved and restored together. */
  coveragePhrases: FeaturePhrase[];
  ignoredCoverageIds: string[];
  truncatedMatches: boolean;
  segmenterKind: 'intl' | 'fallback' | null;
  suggestedProfile: ProfileId | null;
}

export interface PersistedDraft {
  draftSource: string;
  profileId: ProfileId;
  analysis: PersistedAnalysis | null;
}

export interface StoredDraftRecord {
  schemaVersion: number;
  draftId: string;
  /** Increases by one on every committed write. Tabs compare it before committing. */
  generation: number;
  savedAt: number;
  expiresAt: number;
  draft: PersistedDraft;
}

export interface RecordMeta {
  draftId: string;
  generation: number;
  savedAt: number;
}

/** Copies the allowlisted fields out of review state. Returns null when there is nothing worth saving. */
export function projectDraft(state: ReviewState): PersistedDraft | null {
  if (state.draftSource.length === 0 && state.analyzedSource === null) return null;
  let analysis: PersistedAnalysis | null = null;
  if (state.analyzedSource !== null && state.analyzedProfileId !== null && state.analyzedProfileVersion !== null) {
    const decisions: PersistedDecision[] = [];
    for (const id of state.orderedIds) {
      const d = state.byId[id];
      if (d) decisions.push(projectDecision(d));
    }
    analysis = {
      analyzedSource: state.analyzedSource,
      analyzedProfileId: state.analyzedProfileId,
      analyzedProfileVersion: state.analyzedProfileVersion,
      revision: state.revision,
      nextDecisionSeq: state.nextDecisionSeq,
      orderedIds: [...state.orderedIds],
      decisions,
      questionOrder: [...state.questionOrder],
      outputMode: state.outputMode,
      diagnostics: state.diagnostics.map((x) => ({
        code: x.code,
        severity: x.severity,
        message: x.message,
        ...(x.span ? { span: { ...x.span } } : {}),
      })),
      unclassified: state.unclassified.map((u) => ({ ...u.span })),
      coveragePhrases: state.coveragePhrases.map((p) => ({ ...p })),
      ignoredCoverageIds: [...state.ignoredCoverageIds],
      truncatedMatches: state.truncatedMatches,
      segmenterKind: state.segmenterKind,
      suggestedProfile: state.suggestedProfile,
    };
  }
  return { draftSource: state.draftSource, profileId: state.profileId, analysis };
}

function projectDecision(d: Decision): PersistedDecision {
  // `note` is deliberately absent: private notes never leave memory.
  const out: PersistedDecision = {
    id: d.id,
    finding: structuredCloneJson(d.finding),
    review: d.review,
    sourceOrder: d.sourceOrder,
    category: d.category,
    origin: d.origin,
  };
  if (d.editedValue !== undefined) out.editedValue = d.editedValue;
  if (d.questionOverride !== undefined) out.questionOverride = d.questionOverride;
  if (d.questionHidden !== undefined) out.questionHidden = d.questionHidden;
  if (d.disputed !== undefined) out.disputed = d.disputed;
  if (d.polarityConflict !== undefined) out.polarityConflict = d.polarityConflict;
  if (d.unsupportedEdit !== undefined) out.unsupportedEdit = d.unsupportedEdit;
  if (d.reviewerAdded !== undefined) out.reviewerAdded = d.reviewerAdded;
  if (d.provenance !== undefined) out.provenance = [...d.provenance];
  if (d.clauseSpan !== undefined) out.clauseSpan = { ...d.clauseSpan };
  return out;
}

function structuredCloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function buildRecord(draft: PersistedDraft, meta: RecordMeta): StoredDraftRecord {
  return {
    schemaVersion: DRAFT_SCHEMA_VERSION,
    draftId: meta.draftId,
    generation: meta.generation,
    savedAt: meta.savedAt,
    expiresAt: meta.savedAt + DRAFT_TTL_MS,
    draft,
  };
}

export interface ValidationContext {
  now: number;
  /** Current version of a bundled profile, or null when the profile does not exist. */
  profileVersion: (id: ProfileId) => string | null;
}

export interface DraftSummary {
  savedAt: number;
  expiresAt: number;
  decisionCount: number;
  reviewed: boolean;
}

export type ValidationResult =
  | { status: 'valid'; record: StoredDraftRecord; restorable: RestorableDraft; summary: DraftSummary }
  /** Only the profile version moved on. The message can come back, the old review cannot. */
  | { status: 'profile_version_mismatch'; record: StoredDraftRecord; restorable: RestorableDraft; summary: DraftSummary }
  | { status: 'expired' }
  | { status: 'corrupt' };

class Reject extends Error {}

function fail(): never {
  throw new Reject();
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown, max = MAX_STRING): string {
  if (typeof v !== 'string' || v.length > max) return fail();
  return v;
}

function optStr(v: unknown): string | undefined {
  return v === undefined ? undefined : str(v);
}

function optBool(v: unknown): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') return fail();
  return v;
}

function int(v: unknown, min = 0): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > Number.MAX_SAFE_INTEGER) return fail();
  return v;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) return fail();
  return v as T;
}

function arr(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) return fail();
  return v;
}

const PROFILE_IDS = ['general', 'website'] as const;
const CATEGORIES = ['scope', 'dependencies', 'timing', 'acceptance', 'preferences'] as const;
const ORIGINS = ['auto', 'manual', 'split', 'merged', 'disputed'] as const;
const PROVIDERS = ['local', 'groq', 'gemini', 'openrouter'] as const;
const OUTPUT_MODES = ['brief', 'checklist', 'questions', 'combined'] as const;

function readSpan(v: unknown, revision: number, sourceLength: number): Span {
  if (!isObj(v)) return fail();
  const start = int(v.start);
  const end = int(v.end);
  if (int(v.revision) !== revision || start >= end || end > sourceLength) return fail();
  return { revision, start, end };
}

function readTopic(v: unknown): Topic {
  if (!isObj(v)) return fail();
  return { field: str(v.field, 200), subject: str(v.subject, 200), phase: str(v.phase, 200) };
}

function readFinding(v: unknown, revision: number, len: number): Finding {
  if (!isObj(v)) return fail();
  const kind = oneOf(v.kind, ['missing', 'unclear', 'confirmed'] as const);
  const topic = readTopic(v.topic);
  const reasonCode = str(v.reasonCode, 200);
  if (kind === 'missing') {
    const questionTemplate = optStr(v.questionTemplate);
    return {
      kind,
      topic,
      reason: str(v.reason),
      reasonCode,
      ...(questionTemplate !== undefined ? { questionTemplate } : {}),
    };
  }
  const rawRefs = arr(v.refs, MAX_REFS);
  if (rawRefs.length === 0) return fail();
  const refs = rawRefs.map((r) => readSpan(r, revision, len)) as [Span, ...Span[]];
  if (kind === 'unclear') {
    const value = optStr(v.value);
    const questionTemplate = optStr(v.questionTemplate);
    return {
      kind,
      topic,
      refs,
      reason: str(v.reason),
      reasonCode,
      ...(value !== undefined ? { value } : {}),
      ...(questionTemplate !== undefined ? { questionTemplate } : {}),
    };
  }
  const explanation = optStr(v.explanation);
  return {
    kind,
    topic,
    refs,
    scope: oneOf(v.scope, ['included', 'excluded'] as const),
    value: str(v.value),
    reasonCode,
    ...(explanation !== undefined ? { explanation } : {}),
  };
}

function readDecision(v: unknown, revision: number, len: number): Decision {
  if (!isObj(v)) return fail();
  const d: Decision = {
    id: str(v.id, 200),
    finding: readFinding(v.finding, revision, len),
    review: oneOf(v.review, ['pending', 'accepted', 'dismissed'] as const),
    sourceOrder: int(v.sourceOrder, -1),
    category: oneOf(v.category, CATEGORIES),
    origin: oneOf(v.origin, ORIGINS),
  };
  if (d.id.length === 0) return fail();
  const editedValue = optStr(v.editedValue);
  if (editedValue !== undefined) d.editedValue = editedValue;
  const questionOverride = optStr(v.questionOverride);
  if (questionOverride !== undefined) d.questionOverride = questionOverride;
  const flags = ['questionHidden', 'disputed', 'polarityConflict', 'unsupportedEdit', 'reviewerAdded'] as const;
  for (const key of flags) {
    const b = optBool(v[key]);
    if (b !== undefined) d[key] = b;
  }
  if (v.provenance !== undefined) {
    d.provenance = arr(v.provenance, 8).map((p) => oneOf(p, PROVIDERS));
  }
  if (v.clauseSpan !== undefined) d.clauseSpan = readSpan(v.clauseSpan, revision, len);
  return d;
}

function readUniqueIds(v: unknown, max: number): string[] {
  const ids = arr(v, max).map((x) => str(x, 200));
  if (new Set(ids).size !== ids.length) return fail();
  return ids;
}

function readSource(v: unknown): string {
  const s = str(v, MAX_CODE_POINTS * 2);
  if (Array.from(s).length > MAX_CODE_POINTS) return fail();
  return s;
}

function readAnalysis(v: unknown, ctx: ValidationContext): { analysis: NonNullable<RestorableDraft['analysis']>; versionOk: boolean } {
  if (!isObj(v)) return fail();
  const source = readSource(v.analyzedSource);
  const len = source.length;
  const revision = int(v.revision, 1);
  const analyzedProfileId = oneOf(v.analyzedProfileId, PROFILE_IDS);
  const analyzedProfileVersion = str(v.analyzedProfileVersion, 100);

  const rawDecisions = arr(v.decisions, MAX_DECISIONS).map((d) => readDecision(d, revision, len));
  const byId: Record<string, Decision> = {};
  for (const d of rawDecisions) {
    if (Object.prototype.hasOwnProperty.call(byId, d.id)) return fail();
    byId[d.id] = d;
  }
  const orderedIds = readUniqueIds(v.orderedIds, MAX_DECISIONS);
  if (orderedIds.length !== rawDecisions.length || orderedIds.some((id) => !Object.prototype.hasOwnProperty.call(byId, id))) {
    return fail();
  }
  const questionOrder = readUniqueIds(v.questionOrder, MAX_DECISIONS);
  if (questionOrder.some((id) => !Object.prototype.hasOwnProperty.call(byId, id))) return fail();

  const diagnostics = arr(v.diagnostics, MAX_LIST).map((x): Diagnostic => {
    if (!isObj(x)) return fail();
    return {
      code: str(x.code, 200),
      severity: oneOf(x.severity, ['info', 'warning'] as const),
      message: str(x.message),
      ...(x.span !== undefined ? { span: readSpan(x.span, revision, len) } : {}),
    };
  });
  const unclassified = arr(v.unclassified, MAX_LIST).map((x) => {
    const span = readSpan(x, revision, len);
    return { span, text: source.slice(span.start, span.end) };
  });
  const coveragePhrases = arr(v.coveragePhrases, MAX_LIST).map((x): FeaturePhrase => {
    if (!isObj(x)) return fail();
    const start = int(x.start);
    const end = int(x.end);
    if (start >= end || end > len || typeof x.weak !== 'boolean') return fail();
    return {
      start,
      end,
      cue: str(x.cue, 200),
      stance: oneOf(x.stance, ['included', 'excluded', 'unclear'] as const),
      phase: oneOf(x.phase, ['launch', 'phase_two', 'later'] as const),
      weak: x.weak,
      reason: str(x.reason),
    };
  });
  const ignoredCoverageIds = arr(v.ignoredCoverageIds, MAX_LIST).map((x) => str(x, 200));
  if (typeof v.truncatedMatches !== 'boolean') return fail();
  const segmenterKind = v.segmenterKind === null ? null : oneOf(v.segmenterKind, ['intl', 'fallback'] as const);
  const suggestedProfile = v.suggestedProfile === null ? null : oneOf(v.suggestedProfile, PROFILE_IDS);

  return {
    versionOk: ctx.profileVersion(analyzedProfileId) === analyzedProfileVersion,
    analysis: {
      analyzedSource: source,
      analyzedProfileId,
      analyzedProfileVersion,
      revision,
      nextDecisionSeq: int(v.nextDecisionSeq),
      orderedIds,
      byId,
      questionOrder,
      outputMode: oneOf(v.outputMode, OUTPUT_MODES),
      diagnostics,
      unclassified,
      coveragePhrases,
      ignoredCoverageIds,
      truncatedMatches: v.truncatedMatches,
      segmenterKind,
      suggestedProfile,
    },
  };
}

/** Cheap check used inside write transactions: is this a record with a usable generation and ID? */
export function readRecordHeader(raw: unknown): { draftId: string; generation: number } | null {
  if (!isObj(raw)) return null;
  const { draftId, generation } = raw;
  if (typeof draftId !== 'string' || typeof generation !== 'number' || !Number.isInteger(generation) || generation < 0) {
    return null;
  }
  return { draftId, generation };
}

/**
 * Validates one stored value. Anything that is not exactly this schema is `corrupt`.
 * Stale status is not stored: it is recomputed by the reducer from the restored source and profile.
 */
export function validateRecord(raw: unknown, ctx: ValidationContext): ValidationResult {
  try {
    if (!isObj(raw)) return { status: 'corrupt' };
    if (raw.schemaVersion !== DRAFT_SCHEMA_VERSION) return { status: 'corrupt' };
    const draftId = str(raw.draftId, 200);
    const generation = int(raw.generation, 1);
    const savedAt = int(raw.savedAt);
    const expiresAt = int(raw.expiresAt);
    if (expiresAt !== savedAt + DRAFT_TTL_MS || savedAt > ctx.now + CLOCK_SKEW_MS) return { status: 'corrupt' };
    if (ctx.now >= expiresAt) return { status: 'expired' };

    if (!isObj(raw.draft)) return { status: 'corrupt' };
    const rawDraft = raw.draft;
    const draftSource = readSource(rawDraft.draftSource);
    const profileId = oneOf(rawDraft.profileId, PROFILE_IDS);
    const profileVersion = ctx.profileVersion(profileId);
    if (profileVersion === null) return { status: 'corrupt' };

    let analysis: NonNullable<RestorableDraft['analysis']> | null = null;
    let versionOk = true;
    if (rawDraft.analysis !== null) {
      const parsed = readAnalysis(rawDraft.analysis, ctx);
      analysis = parsed.analysis;
      versionOk = parsed.versionOk;
    }
    if (analysis === null && draftSource.length === 0) return { status: 'corrupt' };

    const record: StoredDraftRecord = {
      schemaVersion: DRAFT_SCHEMA_VERSION,
      draftId,
      generation,
      savedAt,
      expiresAt,
      draft: { draftSource, profileId, analysis: null },
    };
    const summary: DraftSummary = {
      savedAt,
      expiresAt,
      decisionCount: analysis ? analysis.orderedIds.length : 0,
      reviewed: analysis !== null && versionOk,
    };
    if (analysis !== null && !versionOk) {
      return {
        status: 'profile_version_mismatch',
        record,
        summary,
        restorable: {
          draftSource: draftSource.length > 0 ? draftSource : analysis.analyzedSource,
          profileId,
          profileVersion,
          analysis: null,
        },
      };
    }
    return { status: 'valid', record, summary, restorable: { draftSource, profileId, profileVersion, analysis } };
  } catch (e) {
    if (e instanceof Reject) return { status: 'corrupt' };
    throw e;
  }
}
