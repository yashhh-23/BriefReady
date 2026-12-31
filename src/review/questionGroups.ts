import { findScopeConflicts } from '../domain/invariants';
import type { Decision } from '../domain/types';
import type { ReviewState } from './actions';
import { describeScopeConflict, selectDecisionsInOrder } from './selectors';

/**
 * One grouped client question. Several decisions can contribute to the same question (competing
 * dates, an included-and-excluded subject, duplicate gap prompts). Hide, restore, edit and reorder
 * all act on the whole group, and the editor, preview and clipboard all read this single list.
 */
export interface QuestionGroup {
  /** Stable ID: the lead decision ID (first contributing decision in source order). */
  id: string;
  decisionIds: string[];
  category: Decision['category'];
  /** Reviewer-edited text if any, otherwise the generated text. */
  text: string;
  generatedText: string;
  hidden: boolean;
  conflict: boolean;
}

const CATEGORY_RANK: Record<Decision['category'], number> = {
  scope: 0,
  dependencies: 1,
  timing: 2,
  acceptance: 3,
  preferences: 4,
};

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

/** Generated question text, ignoring any reviewer override. */
export function getGeneratedQuestionText(decision: Decision): string {
  if (
    (decision.finding.kind === 'unclear' || decision.finding.kind === 'missing') &&
    decision.finding.questionTemplate
  ) {
    return decision.finding.questionTemplate;
  }
  const { field, subject } = decision.finding.topic;
  const key = `${field}|${subject}`;
  if (DEFAULT_PROMPTS_BY_TOPIC[key]) return DEFAULT_PROMPTS_BY_TOPIC[key];
  if (field === 'ownership') return `Who will supply the ${subject}?`;
  if (field === 'date') return `Which exact date applies to ${subject}?`;
  if (decision.finding.kind === 'unclear') {
    return `Could you clarify "${decision.finding.value ?? subject}"?`;
  }
  return `Could you clarify the ${subject.replace(/_/g, ' ')}?`;
}

function stripMilestoneLabel(value: string): string {
  return value.replace(/^[A-Za-z_ ]+:\s*/, '').replace(/\s*\((?:launch|phase_two)\)\s*$/i, '');
}

function isOpen(d: Decision): boolean {
  return d.review !== 'dismissed' && (d.finding.kind === 'missing' || d.finding.kind === 'unclear');
}

/** Open decisions in the user-controlled order (questionOrder, then any not yet listed by category and source order). */
function orderedOpenDecisions(state: ReviewState): Decision[] {
  const base = state.questionOrder.length > 0 ? state.questionOrder : state.orderedIds;
  const seen = new Set<string>();
  const out: Decision[] = [];
  for (const id of base) {
    if (seen.has(id)) continue;
    seen.add(id);
    const d = state.byId[id];
    if (d && isOpen(d)) out.push(d);
  }
  const extras = selectDecisionsInOrder(state)
    .filter((d) => !seen.has(d.id) && isOpen(d))
    .sort((a, b) => CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category] || a.sourceOrder - b.sourceOrder);
  return [...out, ...extras];
}

/** Competing unresolved dates for one milestone share a key and one combined question. */
function competingDateTexts(decisions: Decision[]): Map<string, string> {
  const byKey = new Map<string, Decision[]>();
  for (const d of decisions) {
    const f = d.finding;
    if (f.kind !== 'unclear' || f.topic.field !== 'date') continue;
    const key = `${f.topic.subject}|${f.topic.phase}`;
    byKey.set(key, [...(byKey.get(key) ?? []), d]);
  }
  const out = new Map<string, string>();
  for (const [key, group] of byKey) {
    const values = [
      ...new Set(
        group.map((d) => (d.finding.kind === 'unclear' ? stripMilestoneLabel(d.finding.value ?? '') : '')).filter(Boolean),
      ),
    ];
    if (values.length < 2) continue;
    const quoted = values.map((v) => `"${v}"`);
    const list = `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`;
    const subject = group[0]!.finding.topic.subject.replace(/_/g, ' ');
    out.set(key, `Which date applies to ${subject}: ${list}? Please give the exact date if it is a different one.`);
  }
  return out;
}

/**
 * Every grouped question, hidden or not, in display order. Grouping depends only on the generated
 * wording, never on reviewer edits, so editing or moving a group cannot split it into siblings.
 */
export function selectQuestionGroups(state: ReviewState): QuestionGroup[] {
  if (state.analyzedSource === null) return [];
  const open = orderedOpenDecisions(state);
  const dateTexts = competingDateTexts(open);

  const groups = new Map<string, QuestionGroup & { rank: number }>();
  const add = (decisions: Decision[], generated: string, conflict: boolean, rank: number) => {
    const key = generated.trim().toLowerCase();
    if (key.length === 0) return;
    const existing = groups.get(key);
    if (existing) {
      for (const d of decisions) if (!existing.decisionIds.includes(d.id)) existing.decisionIds.push(d.id);
      existing.conflict = existing.conflict || conflict;
      existing.rank = Math.min(existing.rank, rank);
      return;
    }
    groups.set(key, {
      id: decisions[0]!.id,
      decisionIds: decisions.map((d) => d.id),
      category: decisions[0]!.category,
      text: generated,
      generatedText: generated,
      hidden: false,
      conflict,
      rank,
    });
  };

  open.forEach((d, idx) => {
    const f = d.finding;
    const dateKey = f.topic.field === 'date' && f.kind === 'unclear' ? `${f.topic.subject}|${f.topic.phase}` : null;
    const generated = (dateKey && dateTexts.get(dateKey)) || getGeneratedQuestionText(d);
    add([d], generated, false, idx);
  });

  const conflicts = findScopeConflicts(selectDecisionsInOrder(state));
  conflicts.forEach((c, idx) => {
    const members = c.decisionIds.map((id) => state.byId[id]).filter((d): d is Decision => Boolean(d));
    if (members.length === 0) return;
    const orderIdx = Math.min(
      ...members.map((m) => {
        const i = state.questionOrder.indexOf(m.id);
        return i < 0 ? Number.MAX_SAFE_INTEGER : i;
      }),
    );
    add(members, describeScopeConflict(c), true, orderIdx === Number.MAX_SAFE_INTEGER ? 1_000_000 + idx : orderIdx);
  });

  const list = [...groups.values()].sort((a, b) => a.rank - b.rank);
  return list.map(({ rank: _rank, ...g }) => {
    const members = g.decisionIds.map((id) => state.byId[id]).filter((d): d is Decision => Boolean(d));
    const override = members.find((m) => m.questionOverride !== undefined)?.questionOverride;
    return {
      ...g,
      text: override ?? g.generatedText,
      hidden: members.length > 0 && members.every((m) => m.questionHidden),
    };
  });
}

export function findQuestionGroup(state: ReviewState, id: string): QuestionGroup | undefined {
  return selectQuestionGroups(state).find((g) => g.id === id || g.decisionIds.includes(id));
}
