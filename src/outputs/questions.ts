import type { Decision } from '../domain/types';
import type { ReviewState } from '../review/actions';
import {
  getGeneratedQuestionText,
  selectQuestionPartition,
  type QuestionGroup,
  type QuestionPartition,
} from '../review/questionGroups';

export interface DerivedQuestion {
  /** Stable group ID (the lead decision ID, or a conflict key). All actions target this ID. */
  id: string;
  /** Lead decision ID, kept for callers that key rows by decision. */
  decisionId: string;
  /** Every decision that contributes to this grouped question. */
  decisionIds: string[];
  conflict: boolean;
  /** Members carry different reviewer-written questions. The editor flags it for review. */
  overlap: boolean;
  category: Decision['category'];
  text: string;
  hidden: boolean;
}

export function getQuestionText(decision: Decision): string {
  // Never trim here: a controlled <input> must preserve spaces while the user types.
  if (decision.questionOverride !== undefined) return decision.questionOverride;
  return getGeneratedQuestionText(decision);
}

interface DerivedLists {
  visible: DerivedQuestion[];
  hidden: DerivedQuestion[];
  /** Visible questions with surrounding whitespace removed and empty ones dropped (preview, clipboard text). */
  trimmed: DerivedQuestion[];
}

/** One derivation per partition: the editor, preview and clipboard output all read the same arrays. */
const derivedCache = new WeakMap<QuestionPartition, DerivedLists>();

function toDerived(g: QuestionGroup, hidden: boolean): DerivedQuestion {
  return {
    id: g.id,
    decisionId: g.id,
    decisionIds: g.decisionIds,
    conflict: g.conflict,
    overlap: g.overlap,
    category: g.category,
    text: g.text,
    hidden,
  };
}

function derivedLists(state: ReviewState): DerivedLists {
  const partition = selectQuestionPartition(state);
  let lists = derivedCache.get(partition);
  if (!lists) {
    const visible = partition.visible.map((g) => toDerived(g, false));
    lists = {
      visible,
      hidden: partition.hidden.map((g) => toDerived(g, true)),
      trimmed: visible.map((q) => ({ ...q, text: q.text.trim() })).filter((q) => q.text.length > 0),
    };
    derivedCache.set(partition, lists);
  }
  return lists;
}

/** Visible grouped questions. The array is shared between callers: do not modify it. */
export function deriveQuestions(state: ReviewState): DerivedQuestion[] {
  return derivedLists(state).visible;
}

/** Visible questions as copied to the client (trimmed, no empty text). Shared: do not modify. */
export function deriveTrimmedQuestions(state: ReviewState): DerivedQuestion[] {
  return derivedLists(state).trimmed;
}

/** Grouped questions the reviewer hid. Their fields stay open in the brief. Shared: do not modify. */
export function deriveHiddenQuestions(state: ReviewState): DerivedQuestion[] {
  return derivedLists(state).hidden;
}
