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

function stripMilestoneLabel(value: string): string {
  return value.replace(/^[A-Za-z_ ]+:\s*/, '').replace(/\s*\((?:launch|phase_two)\)\s*$/i, '');
}

/**
 * P2-2: several unresolved dates for the same milestone become one question that lists every date
 * and invites a different answer. Questions the reviewer already rewrote stay separate.
 */
function mergeCompetingDateQuestions(decisions: Decision[]): Array<{ lead: Decision; text: string }> {
  const groups = new Map<string, Decision[]>();
  for (const d of decisions) {
    const f = d.finding;
    if (f.kind !== 'unclear' || f.topic.field !== 'date' || d.questionOverride !== undefined) continue;
    const key = `${f.topic.subject}|${f.topic.phase}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const merged = new Map<string, string>();
  const dropped = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const lead = group[0]!;
    const values = [
      ...new Set(
        group.map((d) => (d.finding.kind === 'unclear' ? stripMilestoneLabel(d.finding.value ?? '') : '')).filter(Boolean),
      ),
    ];
    if (values.length < 2) continue;
    const quoted = values.map((v) => `"${v}"`);
    const list = `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`;
    const subject = lead.finding.topic.subject.replace(/_/g, ' ');
    merged.set(lead.id, `Which date applies to ${subject}: ${list}? Please give the exact date if it is a different one.`);
    for (const d of group.slice(1)) dropped.add(d.id);
  }
  return decisions
    .filter((d) => !dropped.has(d.id))
    .map((d) => ({ lead: d, text: merged.get(d.id) ?? getQuestionText(d) }));
}

export function deriveQuestions(state: ReviewState): DerivedQuestion[] {
  if (state.analyzedSource === null) return [];
  return mergeCompetingDateQuestions(selectQuestionDecisions(state)).map(({ lead, text }) => ({
    decisionId: lead.id,
    category: lead.category,
    text,
    hidden: Boolean(lead.questionHidden),
  }));
}
