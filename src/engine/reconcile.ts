import { normalizeToken } from '../domain/evidence';
import { topicPhaseOf } from '../domain/phase';
import type { CandidateFinding, Span } from '../domain/types';
import type { Clause } from './rules/polarity';

const NEGATED_REMOVAL_RE =
  /\b(?:do\s+not|don['\u2019]t|dont|never|should\s+not|shouldn['\u2019]t|won['\u2019]t|will\s+not)\s+(?:remove|drop|scrap|cancel|cut|scratch|delete|exclude|withdraw|ignore|disregard|forget)\b/i;

const DATE_WITHDRAWAL_RE =
  /\b(?:ignore|disregard|forget|scratch|cancel|drop|withdraw)\s+(?:that|the|this|previous|earlier|above)?\s*(?:(launch|delivery|draft|photos?|menu|copy|images?)\s+)?date\b|\bno\s+(?:(launch|delivery|draft)\s+)?date\s+(?:yet|decided|confirmed|fixed)\b|\b(?:that|the|this|previous|earlier)?\s*(?:(launch|delivery|draft|photos?|menu|copy|images?)\s+)?date\s+(?:is\s+|has\s+been\s+)?(?:now\s+)?(?:no\s+longer\s+(?:valid|fixed|confirmed|applicable|current|needed)|revoked|cancelled|canceled|withdrawn|on\s+hold|invalid|not\s+decided|undecided|tbd|not\s+confirmed)\b/i;

const BUDGET_WITHDRAWAL_RE =
  /\b(?:ignore|disregard|forget|scratch|cancel|drop|withdraw)\s+(?:that|the|this|previous|earlier|above)?\s*(?:project\s+)?budget\b|\bno\s+(?:project\s+)?budget\s+(?:yet|decided|confirmed|fixed)\b|\b(?:that|the|this|previous|earlier)?\s*(?:project\s+)?budget\s+(?:is\s+|has\s+been\s+)?(?:now\s+)?(?:on\s+hold|no\s+longer\s+(?:valid|fixed|confirmed|applicable|current|available)|revoked|cancelled|canceled|withdrawn|invalid|not\s+decided|undecided|tbd|not\s+confirmed)\b/i;

const ON_HOLD_RE = /\bon\s+hold\b/i;

const AMBIGUOUS_IGNORE_RE = /\b(?:ignore|disregard|forget|scratch|cancel)\s+(?:that|the\s+above|that\s+one|what\s+i\s+(?:just\s+)?said)\b/i;

const FEATURE_REMOVAL_RE =
  /\b(?:(?:actually[,\s]+)?(?:remove|drop|scrap|cancel|cut|scratch)|(?:we|i)\s+no\s+longer\s+(?:need|want|require))\s+(?:the\s+|our\s+|my\s+)?([a-z][a-z0-9\s-]{1,32}?)(?=\s*(?:[.,;!?]|$|instead\b|from\b|at\b|for\b|in\b|please\b))/i;

const VAGUE_DATE_CODES = new Set(['RELATIVE_DATE', 'RELATIVE_TIMING_PHRASE', 'FESTIVAL_DATE_UNCLEAR']);

function appendUniqueRef(target: CandidateFinding, span: Span): void {
  if (target.refs.some((r) => r.revision === span.revision && r.start === span.start && r.end === span.end)) return;
  target.refs = [...target.refs, span];
}

function cleanDateValue(value: string): string {
  return value.replace(/^[A-Za-z_ ]+:\s*/, '').trim();
}

function normalizeOwnershipAction(value: string): { key: string; verb: string } {
  const m = /\b(?:Client|Builder)\s+(supplies|creates|builds|designs|edits|writes|shoots|prepares)\b/i.exec(value);
  const raw = m?.[1]?.toLowerCase() ?? 'supplies';
  switch (raw) {
    case 'edits': return { key: 'edits', verb: 'edit' };
    case 'creates': return { key: 'creates', verb: 'create' };
    case 'builds': return { key: 'builds', verb: 'build' };
    case 'designs': return { key: 'designs', verb: 'design' };
    case 'writes': return { key: 'writes', verb: 'write' };
    case 'shoots': return { key: 'shoots', verb: 'shoot' };
    case 'prepares': return { key: 'prepares', verb: 'prepare' };
    default: return { key: 'supplies', verb: 'supply' };
  }
}

/**
 * Pure detection helper used by polarity.ts so negated removals ("do not remove login")
 * and pure date/budget withdrawal clauses ("no longer valid", "on hold") do not emit
 * misleading EXPLICIT_EXCLUSION findings.
 */
export function isNegatedRemovalClause(clauseText: string): boolean {
  return NEGATED_REMOVAL_RE.test(clauseText);
}

export function isWithdrawalClause(clauseText: string): boolean {
  if (NEGATED_REMOVAL_RE.test(clauseText)) return false;
  return DATE_WITHDRAWAL_RE.test(clauseText) || BUDGET_WITHDRAWAL_RE.test(clauseText) || AMBIGUOUS_IGNORE_RE.test(clauseText);
}

/**
 * Reconcile related statements in source order BEFORE `groupCandidates` merges duplicate references:
 * 1. Explicit date/budget/feature withdrawals downgrade earlier confirmed claims to `unclear` with both spans kept.
 * 2. Conflicting sole ownership (Client vs Builder on the same asset + action + phase) collapses to one open question.
 * 3. A valid exact date supersedes earlier vague timing ("ASAP") for the same milestone and phase — keeping both quotes
 *    on the confirmed date when active, or collapsing into one open question if the exact date is withdrawn.
 *
 * Expected O(n) time and O(n) space over `candidates`.
 */
export function reconcileCandidates(
  candidates: CandidateFinding[],
  clauses: readonly Clause[],
  revision: number,
): CandidateFinding[] {
  const removed = new Set<CandidateFinding>();
  const withdrawnSet = new Set<CandidateFinding>();

  // Index candidates by type in source order so lookups are O(1) per bucket.
  const datesByMilestone = new Map<string, CandidateFinding[]>();
  const exactDatesByMilestone = new Map<string, CandidateFinding[]>();
  const vagueDatesByMilestone = new Map<string, CandidateFinding[]>();
  const budgets: CandidateFinding[] = [];
  const scopeBySubject = new Map<string, CandidateFinding[]>();
  const ownershipBuckets = new Map<string, CandidateFinding[]>();

  for (const c of candidates) {
    if (c.topic.field === 'date') {
      const mKey = `${c.topic.subject}|${c.topic.phase}`;
      const list = datesByMilestone.get(mKey) ?? [];
      list.push(c);
      datesByMilestone.set(mKey, list);
      if (c.kind === 'confirmed' && c.reasonCode === 'VALID_ABSOLUTE_DATE') {
        const el = exactDatesByMilestone.get(mKey) ?? [];
        el.push(c);
        exactDatesByMilestone.set(mKey, el);
      } else if (c.kind === 'unclear' && VAGUE_DATE_CODES.has(c.reasonCode)) {
        const vl = vagueDatesByMilestone.get(mKey) ?? [];
        vl.push(c);
        vagueDatesByMilestone.set(mKey, vl);
      }
    } else if (c.topic.field === 'budget' && c.kind === 'confirmed' && c.scope === 'included') {
      budgets.push(c);
    } else if (
      (c.topic.field === 'feature' || c.topic.field === 'deliverable' || c.topic.field === 'exclusion') &&
      c.kind === 'confirmed'
    ) {
      const sKey = normalizeToken(c.topic.subject);
      const list = scopeBySubject.get(sKey) ?? [];
      list.push(c);
      scopeBySubject.set(sKey, list);
    } else if (c.topic.field === 'ownership' && c.reasonCode === 'ACTOR_ASSET_OWNERSHIP' && c.kind === 'confirmed') {
      const action = normalizeOwnershipAction(c.value);
      const oKey = `${normalizeToken(c.topic.subject)}|${action.key}|${c.topic.phase}`;
      const list = ownershipBuckets.get(oKey) ?? [];
      list.push(c);
      ownershipBuckets.set(oKey, list);
    }
  }

  // 1. Apply explicit withdrawals/removals from clauses in source order.
  for (const clause of clauses) {
    const text = clause.text;
    // Check negation attached to the action verb FIRST ("Do not remove login", "Do not cancel the launch date").
    if (NEGATED_REMOVAL_RE.test(text)) continue;
    const span: Span = { revision, start: clause.start, end: clause.end };
    const clausePhase = topicPhaseOf(clause.phase);

    const dateMatch = DATE_WITHDRAWAL_RE.exec(text);
    const budgetMatch = BUDGET_WITHDRAWAL_RE.exec(text);
    const featureMatch = !dateMatch && !budgetMatch ? FEATURE_REMOVAL_RE.exec(text) : null;
    const ambiguousMatch = !dateMatch && !budgetMatch && !featureMatch ? AMBIGUOUS_IGNORE_RE.exec(text) : null;

    if (dateMatch) {
      const namedRaw = (dateMatch[1] ?? dateMatch[2] ?? dateMatch[3] ?? dateMatch[4])?.toLowerCase();
      const targetMilestone = namedRaw ? (namedRaw.startsWith('photo') ? 'photos' : namedRaw) : null;
      const isHold = ON_HOLD_RE.test(text);
      const priorDates: CandidateFinding[] = [];
      for (const [mKey, list] of datesByMilestone) {
        const [subj] = mKey.split('|');
        if (targetMilestone && subj !== targetMilestone) continue;
        for (const d of list) {
          if (d.sourceOrder < clause.start && d.kind === 'confirmed' && d.scope === 'included') {
            priorDates.push(d);
          }
        }
      }
      if (priorDates.length > 0) {
        const ambiguousTargets = !targetMilestone && new Set(priorDates.map((d) => `${d.topic.subject}|${d.topic.phase}`)).size > 1;
        for (const d of priorDates) {
          const shown = cleanDateValue(d.value ?? '');
          const milestone = d.topic.subject;
          d.kind = 'unclear';
          delete d.scope;
          d.reasonCode = ambiguousTargets ? 'WITHDRAWN_AMBIGUOUS' : 'WITHDRAWN_DATE';
          d.reason = ambiguousTargets
            ? `"${shown}" may have been withdrawn by "${text}". Confirm whether this date still applies.`
            : isHold
              ? `"${shown}" was placed on hold ("${text}"), so confirmation is required before exporting.`
              : `"${shown}" was withdrawn later in the message ("${text}"), so launch timing is open again.`;
          d.questionTemplate = ambiguousTargets
            ? `Does "${text}" apply to the ${milestone} date ("${shown}")? Which date should apply?`
            : isHold
              ? `You mentioned "${shown}" for ${milestone} and put that date on hold. Does it still apply?`
              : milestone === 'launch'
                ? `You mentioned "${shown}" and later withdrew that date. Which date should the site go live?`
                : `You mentioned "${shown}" for ${milestone} and later withdrew that date. Which date applies?`;
          appendUniqueRef(d, span);
          withdrawnSet.add(d);
        }
        // Also collapse any earlier vague date for the same milestone into the withdrawn date so only ONE question remains.
        for (const d of priorDates) {
          const vagues = vagueDatesByMilestone.get(`${d.topic.subject}|${d.topic.phase}`) ?? [];
          for (const v of vagues) {
            if (v.sourceOrder < clause.start) {
              for (const vr of v.refs) appendUniqueRef(d, vr);
              removed.add(v);
            }
          }
        }
      }
    }

    if (budgetMatch) {
      const isHold = ON_HOLD_RE.test(text);
      const priorBudgets = budgets.filter((b) => b.sourceOrder < clause.start && b.kind === 'confirmed');
      for (const b of priorBudgets) {
        const shown = (b.value ?? '').replace(/^Budget:\s*/i, '').trim();
        b.kind = 'unclear';
        delete b.scope;
        b.reasonCode = 'WITHDRAWN_BUDGET';
        b.reason = isHold
          ? `"${shown}" was placed on hold ("${text}"), so it is blocked from confirmed details until confirmed.`
          : `"${shown}" was withdrawn later in the message ("${text}"), so the budget is open again.`;
        b.questionTemplate = isHold
          ? `You mentioned a budget of "${shown}" and put it on hold. Does that budget still apply?`
          : `You mentioned "${shown}" and later withdrew that budget. What is the budget for this project?`;
        appendUniqueRef(b, span);
        withdrawnSet.add(b);
      }
    }

    if (featureMatch) {
      const rawTarget = normalizeToken(featureMatch[1] ?? '').trim();
      if (rawTarget) {
        const hits: CandidateFinding[] = [];
        const direct = scopeBySubject.get(rawTarget) ?? [];
        hits.push(...direct);
        if (hits.length === 0) {
          for (const [sKey, list] of scopeBySubject) {
            if (rawTarget.includes(sKey) || sKey.includes(rawTarget)) hits.push(...list);
          }
        }
        const priorIncluded = hits.filter(
          (c) =>
            c.sourceOrder < clause.start &&
            c.kind === 'confirmed' &&
            c.scope === 'included' &&
            (c.topic.phase === clausePhase || !/\bphase\s*(?:two|2)\b/i.test(text)),
        );
        const selfIncluded = hits.filter(
          (c) =>
            c.sourceOrder >= clause.start &&
            c.sourceOrder < clause.end &&
            c.kind === 'confirmed' &&
            c.scope === 'included',
        );
        const priorExcluded = hits.filter(
          (c) => c.sourceOrder < clause.start && c.kind === 'confirmed' && c.scope === 'excluded',
        );
        const targets = priorIncluded.length > 0 ? priorIncluded : selfIncluded;
        if (targets.length > 0) {
          const lead = targets[0]!;
          for (const item of targets) {
            const label = item.topic.subject.replace(/_/g, ' ');
            item.kind = 'unclear';
            delete item.scope;
            item.reasonCode = 'WITHDRAWN_FEATURE';
            item.reason = `"${label}" was requested earlier and later withdrawn ("${text}"), so it is blocked from confirmed scope.`;
            item.questionTemplate = `You mentioned adding "${label}" and later asked to remove it. Should "${label}" be excluded from scope?`;
            appendUniqueRef(item, span);
            withdrawnSet.add(item);
          }
          // Never leave a positive feature emitted from inside the removal clause itself ("Actually, remove login.").
          if (priorIncluded.length > 0) {
            for (const self of selfIncluded) {
              for (const sr of self.refs) appendUniqueRef(lead, sr);
              removed.add(self);
            }
          }
          // Avoid leaving a duplicate separate exclusion for the same removal clause.
          for (const ex of priorExcluded) {
            if (ex.refs.some((r) => r.start >= clause.start && r.end <= clause.end)) {
              for (const item of targets) {
                for (const er of ex.refs) appendUniqueRef(item, er);
              }
              removed.add(ex);
            }
          }
        }
      }
    }

    if (ambiguousMatch) {
      const priorDates: CandidateFinding[] = [];
      for (const [, list] of datesByMilestone) {
        for (const d of list) {
          if (d.sourceOrder < clause.start && d.kind === 'confirmed' && d.scope === 'included') priorDates.push(d);
        }
      }
      if (priorDates.length >= 1) {
        const multiple = priorDates.length > 1;
        for (const d of priorDates) {
          const shown = cleanDateValue(d.value ?? '');
          const milestone = d.topic.subject;
          d.kind = 'unclear';
          delete d.scope;
          d.reasonCode = multiple ? 'WITHDRAWN_AMBIGUOUS' : 'WITHDRAWN_DATE';
          d.reason = multiple
            ? `"${text}" could refer to "${shown}" (${milestone}). Confirm whether this date still applies.`
            : `"${shown}" was withdrawn later in the message ("${text}").`;
          d.questionTemplate = multiple
            ? `Does "${text}" apply to the ${milestone} date ("${shown}")? Which date should apply?`
            : `You mentioned "${shown}" and later withdrew that date. Which date should apply?`;
          appendUniqueRef(d, span);
          withdrawnSet.add(d);
        }
      }
    }
  }

  // 2. Conflicting sole ownership (same asset + normalized action + phase, different actors).
  for (const [, list] of ownershipBuckets) {
    const actors = new Set(list.map((c) => (c.value.startsWith('Builder ') ? 'Builder' : 'Client')));
    if (actors.size < 2) continue;
    const lead = list[0]!;
    const asset = lead.topic.subject;
    const { verb } = normalizeOwnershipAction(lead.value);
    lead.kind = 'unclear';
    delete lead.scope;
    lead.value = `Ownership unclear: ${asset}`;
    lead.reasonCode = 'OWNERSHIP_CONFLICT';
    lead.reason = `More than one person was assigned to ${verb} "${asset}". Neither owner is confirmed automatically.`;
    lead.questionTemplate = `Who will ${verb} the ${asset}, you or the project team?`;
    for (let i = 1; i < list.length; i++) {
      const other = list[i]!;
      for (const r of other.refs) appendUniqueRef(lead, r);
      removed.add(other);
    }
  }

  // 3. Valid exact date supersedes earlier vague timing ("ASAP") AND any earlier withdrawn date
  //    for the exact same milestone and phase (R1: "12 March. Ignore that date. Launch on 22 March.").
  for (const [mKey, exactList] of exactDatesByMilestone) {
    const activeExact = exactList.filter((d) => !withdrawnSet.has(d) && d.kind === 'confirmed' && d.scope === 'included');
    if (activeExact.length !== 1) continue;
    const exact = activeExact[0]!;
    const vagues = vagueDatesByMilestone.get(mKey) ?? [];
    for (const v of vagues) {
      if (removed.has(v)) continue;
      for (const vr of v.refs) appendUniqueRef(exact, vr);
      exact.explanation = `Exact date "${cleanDateValue(exact.value ?? '')}" supersedes earlier relative timing "${v.value ?? ''}".`;
      removed.add(v);
    }
    const allMilestoneDates = datesByMilestone.get(mKey) ?? [];
    for (const old of allMilestoneDates) {
      if (old === exact || removed.has(old) || !withdrawnSet.has(old)) continue;
      if (old.sourceOrder < exact.sourceOrder) {
        for (const orRef of old.refs) appendUniqueRef(exact, orRef);
        exact.explanation = `Replacement date "${cleanDateValue(exact.value ?? '')}" supersedes withdrawn date "${cleanDateValue(old.value ?? '')}".`;
        removed.add(old);
      }
    }
  }

  return removed.size === 0 ? candidates : candidates.filter((c) => !removed.has(c));
}
