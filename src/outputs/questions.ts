import type { Decision } from '../domain/types';
import type { ReviewState } from '../review/actions';
import { getGeneratedQuestionText, selectQuestionGroups } from '../review/questionGroups';

export interface DerivedQuestion {
  /** Stable group ID (the lead decision ID, or a conflict key). All actions target this ID. */
  id: string;
  /** Lead decision ID, kept for callers that key rows by decision. */
  decisionId: string;
  /** Every decision that contributes to this grouped question. */
  decisionIds: string[];
  conflict: boolean;
  category: Decision['category'];
  text: string;
  hidden: boolean;
}

export function getQuestionText(decision: Decision): string {
  // Never trim here: a controlled <input> must preserve spaces while the user types.
  if (decision.questionOverride !== undefined) return decision.questionOverride;
  return getGeneratedQuestionText(decision);
}

export function deriveQuestions(state: ReviewState): DerivedQuestion[] {
  return selectQuestionGroups(state)
    .filter((g) => !g.hidden)
    .map((g) => ({
      id: g.id,
      decisionId: g.id,
      decisionIds: g.decisionIds,
      conflict: g.conflict,
      category: g.category,
      text: g.text,
      hidden: false,
    }));
}

/** Grouped questions the reviewer hid. Their fields stay open in the brief. */
export function deriveHiddenQuestions(state: ReviewState): DerivedQuestion[] {
  return selectQuestionGroups(state)
    .filter((g) => g.hidden)
    .map((g) => ({
      id: g.id,
      decisionId: g.id,
      decisionIds: g.decisionIds,
      conflict: g.conflict,
      category: g.category,
      text: g.text,
      hidden: true,
    }));
}
