import type { Decision } from '../domain/types';
import type { ReviewState } from '../review/actions';
import { selectQuestionDecisions } from '../review/selectors';

export interface DerivedQuestion {
  decisionId: string;
  category: Decision['category'];
  text: string;
  hidden: boolean;
}

const DEFAULT_PROMPTS_BY_TOPIC: Record<string, string> = {
  'deliverable|project': 'What should the final output or deliverable be?',
  'ownership|menu': 'Who will supply the menu and prices?',
  'ownership|copy': 'Who will supply the written copy for the site?',
  'ownership|photos': 'Who will supply the photos?',
  'ownership|images': 'Who will supply the images?',
  'date|launch': 'Which date should the site go live?',
  'date|delivery': 'Which date should the final deliverable be ready?',
  'acceptance|project': 'What will you check before approving it?',
  'design_direction|design': 'Can you share a design reference?',
  'page_scope|page_list': 'Which exact pages should be included at launch?',
  'budget|currency': 'Which currency applies to the stated budget?',
};

export function getQuestionText(decision: Decision): string {
  // Never trim here — controlled <input> must preserve spaces while the user types.
  if (decision.questionOverride !== undefined) {
    return decision.questionOverride;
  }
  // H04 fix: consume validated questionTemplate on BOTH unclear AND missing findings.
  if (
    (decision.finding.kind === 'unclear' || decision.finding.kind === 'missing') &&
    decision.finding.questionTemplate
  ) {
    return decision.finding.questionTemplate;
  }
  const { field, subject } = decision.finding.topic;
  const key = `${field}|${subject}`;
  if (DEFAULT_PROMPTS_BY_TOPIC[key]) {
    return DEFAULT_PROMPTS_BY_TOPIC[key];
  }
  if (field === 'ownership') {
    return `Who will supply the ${subject}?`;
  }
  if (field === 'date') {
    return `Which exact date applies to ${subject}?`;
  }
  if (decision.finding.kind === 'unclear') {
    return `Could you clarify "${decision.finding.value ?? subject}"?`;
  }
  return `Could you clarify the ${subject.replace(/_/g, ' ')}?`;
}

export function deriveQuestions(state: ReviewState): DerivedQuestion[] {
  if (state.analyzedSource === null) return [];
  return selectQuestionDecisions(state).map((d) => ({
    decisionId: d.id,
    category: d.category,
    text: getQuestionText(d),
    hidden: Boolean(d.questionHidden),
  }));
}
