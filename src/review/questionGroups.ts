import { canonicalSubject } from '../domain/evidence';
import { findScopeConflicts } from '../domain/invariants';
import { amountIdentity, findCurrencies } from '../domain/quantities';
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
  /** True when members carry different reviewer-written questions. Both are kept, and the reviewer should merge them. */
  overlap: boolean;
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
function orderedOpenDecisions(state: ReviewState, inOrder: Decision[]): Decision[] {
  const base = state.questionOrder.length > 0 ? state.questionOrder : state.orderedIds;
  const seen = new Set<string>();
  const out: Decision[] = [];
  for (const id of base) {
    if (seen.has(id)) continue;
    seen.add(id);
    const d = state.byId[id];
    if (d && isOpen(d)) out.push(d);
  }
  const extras = inOrder
    .filter((d) => !seen.has(d.id) && isOpen(d))
    .sort((a, b) => CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category] || a.sourceOrder - b.sourceOrder);
  return [...out, ...extras];
}

const PERIOD_RE = /\b(?:per|a|every|each)\s+(month|year|annum|week|quarter)\b|\b(monthly|yearly|annually|quarterly|weekly)\b/i;
const COMPETING_FIELDS: ReadonlySet<string> = new Set(['date', 'page_count', 'budget']);

function phaseWords(phase: string): string {
  return phase === 'phase_two' ? 'phase two' : phase === 'later' ? 'a later phase' : 'launch';
}

function valueOf(d: Decision): string {
  return d.finding.kind === 'unclear' || d.finding.kind === 'confirmed' ? stripMilestoneLabel(d.finding.value ?? '') : '';
}

/** Currency and billing period of a monetary decision. Never converted, only compared for identity. */
function moneyIdentity(d: Decision): { currency: string; period: string } {
  const raw = d.finding.kind === 'missing' ? '' : (d.finding.value ?? '');
  return {
    currency: [...findCurrencies(raw)].sort().join('+'),
    period: PERIOD_RE.exec(raw)?.[0]?.toLowerCase() ?? '',
  };
}

function quotedList(values: string[], joiner: string): string {
  const quoted = values.map((v) => `"${v}"`);
  return quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(', ')} ${joiner} ${quoted[quoted.length - 1]}`;
}

/** Equal after removing grouping, spacing and case, so "INR 50,000" and "INR 50000" list once. */
function valueKey(v: string): string {
  return v.toLowerCase().replace(/[\s,]/g, '');
}

function distinctValues(group: Decision[], equivalentAmounts = false): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of group) {
    const v = valueOf(d);
    // Budgets of the same currency and period that state the same amount ("Rs. 50,000", "50000 rupees") are one value.
    const k = (equivalentAmounts ? amountIdentity(v) : null) ?? valueKey(v);
    if (!v || seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

interface SharedQuestion {
  text: string;
  /** Semantic identity: field, canonical subject, phase, plus currency and billing period for money. */
  key: string;
  conflict: boolean;
}

/**
 * Competing values for one semantic identity share one question. Dates, page counts and same-currency budgets
 * compete only within the same canonical subject and phase (and currency and period for money). Budgets stated in
 * different currencies are never compared: the question asks which currency applies. The key never depends on
 * reviewer text, so edits cannot change membership.
 */
function sharedQuestions(decisions: Decision[]): Map<string, SharedQuestion> {
  const out = new Map<string, SharedQuestion>();

  // Budgets with several currencies in one phase and billing period.
  const budgets = new Map<string, Decision[]>();
  for (const d of decisions) {
    if (d.review === 'dismissed' || d.finding.topic.field !== 'budget' || d.finding.kind === 'missing') continue;
    const id = moneyIdentity(d);
    if (id.currency.length === 0 || id.currency.includes('+')) continue;
    const key = `budget|${canonicalSubject(d.finding.topic.subject)}|${d.finding.topic.phase}|${id.period}`;
    const list = budgets.get(key);
    if (list) list.push(d);
    else budgets.set(key, [d]);
  }
  for (const [key, group] of budgets) {
    const currencies = new Set(group.map((d) => moneyIdentity(d).currency));
    if (currencies.size < 2) continue;
    const values = distinctValues(group);
    const shared: SharedQuestion = {
      key: `currency|${key}`,
      conflict: true,
      text: `The budget is stated in more than one currency: ${quotedList(values, 'and')}. Which currency applies, and what is the amount?`,
    };
    for (const d of group) out.set(d.id, shared);
  }

  const byKey = new Map<string, Decision[]>();
  for (const d of decisions) {
    const f = d.finding;
    if (f.kind !== 'unclear' || !COMPETING_FIELDS.has(f.topic.field) || out.has(d.id)) continue;
    let key = `${f.topic.field}|${canonicalSubject(f.topic.subject)}|${f.topic.phase}`;
    if (f.topic.field === 'budget') {
      const m = moneyIdentity(d);
      key += `|${m.currency}|${m.period}`;
    }
    const members = byKey.get(key);
    if (members) members.push(d);
    else byKey.set(key, [d]);
  }
  for (const [key, group] of byKey) {
    const isBudget = group[0]!.finding.topic.field === 'budget';
    const values = distinctValues(group, isBudget);
    if (values.length < 2) {
      // Two spellings of one amount stay one question, worded for the first.
      if (isBudget && group.length > 1) {
        const same: SharedQuestion = { key, conflict: false, text: getGeneratedQuestionText(group[0]!) };
        for (const d of group) out.set(d.id, same);
      }
      continue;
    }
    const first = group[0]!.finding;
    const phase = first.topic.phase;
    const list = quotedList(values, 'or');
    let text: string;
    if (first.topic.field === 'date') {
      text = `Which date applies to ${first.topic.subject.replace(/_/g, ' ')}: ${list}? Please give the exact date if it is a different one.`;
    } else if (first.topic.field === 'page_count') {
      const when = phase === 'launch' ? 'at launch' : `in ${phaseWords(phase)}`;
      text = `Which page count applies to the ${first.topic.subject.replace(/_/g, ' ')} ${when}: ${list}? Please give the exact count if it is a different one.`;
    } else {
      const when = phase === 'launch' ? '' : ` for ${phaseWords(phase)}`;
      text = `Which budget applies${when}: ${list}? Please give the exact amount if it is a different one.`;
    }
    const shared: SharedQuestion = { key, conflict: false, text };
    for (const d of group) out.set(d.id, shared);
  }
  return out;
}

/** Visible and hidden question groups, derived once per relevant state and shared by every consumer. */
export interface QuestionPartition {
  /** Every group in display order. */
  all: QuestionGroup[];
  visible: QuestionGroup[];
  hidden: QuestionGroup[];
}

interface PartitionEntry {
  orderedIds: string[];
  questionOrder: string[];
  analyzedSource: string | null;
  partition: QuestionPartition;
}

/**
 * Memoized by the inputs the grouping reads: the decision map (decisions, reviewer overrides and hide flags),
 * the decision order, the question order and the analyzed source. The reducer replaces `byId` on every decision
 * change, so a new map always means a new partition. Entries hang off the `byId` object, so nothing outlives the
 * state that produced it and no client text is kept in a global.
 */
const partitionCache = new WeakMap<object, PartitionEntry>();

export function selectQuestionPartition(state: ReviewState): QuestionPartition {
  const hit = partitionCache.get(state.byId);
  if (
    hit &&
    hit.orderedIds === state.orderedIds &&
    hit.questionOrder === state.questionOrder &&
    hit.analyzedSource === state.analyzedSource
  ) {
    return hit.partition;
  }
  const all = computeQuestionGroups(state);
  const visible: QuestionGroup[] = [];
  const hidden: QuestionGroup[] = [];
  for (const g of all) (g.hidden ? hidden : visible).push(g);
  const partition: QuestionPartition = { all, visible, hidden };
  partitionCache.set(state.byId, {
    orderedIds: state.orderedIds,
    questionOrder: state.questionOrder,
    analyzedSource: state.analyzedSource,
    partition,
  });
  return partition;
}

/**
 * Every grouped question, hidden or not, in display order. Grouping depends only on the generated
 * wording, never on reviewer edits, so editing or moving a group cannot split it into siblings.
 * The returned array is shared between callers: copy it before changing it.
 */
export function selectQuestionGroups(state: ReviewState): QuestionGroup[] {
  return selectQuestionPartition(state).all;
}

function computeQuestionGroups(state: ReviewState): QuestionGroup[] {
  if (state.analyzedSource === null) return [];
  const inOrder = selectDecisionsInOrder(state);
  const open = orderedOpenDecisions(state, inOrder);
  const shared = sharedQuestions(inOrder);

  interface Building extends QuestionGroup {
    rank: number;
    memberIds: Set<string>;
  }
  const groups = new Map<string, Building>();
  const add = (decisions: Decision[], generated: string, conflict: boolean, rank: number, knownKey?: string) => {
    const key = knownKey ?? generated.trim().toLowerCase();
    if (key.length === 0) return;
    const existing = groups.get(key);
    if (existing) {
      for (const d of decisions) {
        if (existing.memberIds.has(d.id)) continue;
        existing.memberIds.add(d.id);
        existing.decisionIds.push(d.id);
      }
      existing.conflict = existing.conflict || conflict;
      existing.rank = Math.min(existing.rank, rank);
      return;
    }
    groups.set(key, {
      id: decisions[0]!.id,
      decisionIds: decisions.map((d) => d.id),
      memberIds: new Set(decisions.map((d) => d.id)),
      category: decisions[0]!.category,
      text: generated,
      generatedText: generated,
      hidden: false,
      conflict,
      overlap: false,
      rank,
    });
  };

  const openIds = new Set(open.map((d) => d.id));
  open.forEach((d, idx) => {
    const sq = shared.get(d.id);
    if (sq) add([d], sq.text, sq.conflict, idx, sq.key);
    else add([d], getGeneratedQuestionText(d), false, idx);
  });

  const questionOrderIndex = new Map<string, number>();
  state.questionOrder.forEach((id, i) => {
    if (!questionOrderIndex.has(id)) questionOrderIndex.set(id, i);
  });
  inOrder.forEach((d, idx) => {
    const sq = shared.get(d.id);
    if (!sq || openIds.has(d.id)) return;
    const orderIdx = questionOrderIndex.get(d.id);
    add([d], sq.text, sq.conflict, orderIdx ?? 2_000_000 + idx, sq.key);
  });
  const conflicts = findScopeConflicts(inOrder);
  conflicts.forEach((c, idx) => {
    const members = c.decisionIds.map((id) => state.byId[id]).filter((d): d is Decision => Boolean(d));
    if (members.length === 0) return;
    let orderIdx = Number.MAX_SAFE_INTEGER;
    for (const m of members) orderIdx = Math.min(orderIdx, questionOrderIndex.get(m.id) ?? Number.MAX_SAFE_INTEGER);
    add(members, describeScopeConflict(c), true, orderIdx === Number.MAX_SAFE_INTEGER ? 1_000_000 + idx : orderIdx);
  });

  const list = [...groups.values()].sort((a, b) => a.rank - b.rank);
  return list.map(({ rank: _rank, memberIds: _memberIds, ...g }) => {
    const members = g.decisionIds.map((id) => state.byId[id]).filter((d): d is Decision => Boolean(d));
    const overrides: string[] = [];
    for (const m of members) {
      if (m.questionOverride !== undefined && !overrides.includes(m.questionOverride)) overrides.push(m.questionOverride);
    }
    // Two different reviewer-written questions are both kept and flagged instead of one silently winning.
    return {
      ...g,
      text: overrides.length > 0 ? overrides.join(' ') : g.generatedText,
      overlap: overrides.length > 1,
      hidden: members.length > 0 && members.every((m) => m.questionHidden),
    };
  });
}

export function findQuestionGroup(state: ReviewState, id: string): QuestionGroup | undefined {
  return selectQuestionGroups(state).find((g) => g.id === id || g.decisionIds.includes(id));
}
