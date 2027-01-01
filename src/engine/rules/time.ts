import { isValidCalendarDate, normalizeToken } from '../../domain/evidence';
import { topicPhaseOf } from '../../domain/phase';
import {
  CURRENCY_CODE_SRC,
  CURRENCY_SYMBOL_SRC,
  NUMBER_WORD_ALT,
  SCALE_WORDS_SRC,
  normalizeCurrency,
  parseAmountValue,
} from '../../domain/quantities';
import type { CandidateFinding, Diagnostic, ReviewProfile } from '../../domain/types';
import { IntervalSet } from './intervals';
import type { Clause } from './polarity';
import { getCompiledProfileSets } from './profileCache';

const MONTHS: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

const FULL_DATE_RE =
  /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+(\d{4})\b/gi;
const ISO_DATE_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const SLASH_DATE_RE = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g;

// Scale words that may follow an amount. Matched as part of the amount so "1.5 lakh" is never read as "1.5".
const SCALE_WORDS = SCALE_WORDS_SRC;
// Full numeric token supporting ungrouped (50000), western (1,250,000), Indian (1,50,000) grouping,
// decimals, and an optional scale word. A comma or decimal point followed by a digit can never end the match.
const NUM_PATTERN = String.raw`(?:\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*(?:${SCALE_WORDS})(?![A-Za-z0-9]))?`;
// Currency aliases come from the shared table so "Rs.", "rupees" and "INR" mean the same thing in every layer.
const CURRENCY_CODE = CURRENCY_CODE_SRC;
const CURRENCY_SYM = CURRENCY_SYMBOL_SRC;
const QUALIFIER = String.raw`up\s+to|under|around|about|max(?:imum)?|at\s+most`;
// Month-first dates: "June 1, 2027", "Jun 1st 2027".
const MONTH_FIRST_DATE_RE =
  /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;
// Words that bound a date: "no later than 15 May 2027", "on or before ...". Kept with the date as evidence.
const DATE_BOUND_BEFORE_RE = /\b(?:no|not)\s+later\s+than\s+$|\bat\s+the\s+latest\s*(?:by\s+)?$|\bon\s+or\s+before\s+$|\bnot\s+(?:after|beyond)\s+$/i;
// Recurring period, per-unit, and tax qualifiers that belong to an amount ("per month", "plus GST", "one-time").
const AMOUNT_QUALIFIER_RE =
  /^\s*(?:(?:per|a|an|every|each|\/)\s*(?:month|year|annum|week|day|hour|page|item|unit|piece|screen|user)|(?:monthly|yearly|annually|annual|quarterly|weekly)|(?:one[- ]time|one[- ]off|upfront|fixed)|(?:plus|\+|excluding|exclusive\s+of|inclusive\s+of|including|incl|excl)\s*(?:applicable\s+)?(?:GST|VAT|taxes|tax))(?![A-Za-z0-9])/i;
const DASHES = '\\-\u2010-\u2015\u2212';
// Boundary after an amount: end, whitespace, punctuation, or a range dash. Never a digit, or "," / "." before a digit.
const AMOUNT_END = String.raw`(?=$|[\s.,;:!?)${DASHES}])(?![.,]\d)(?!\s*(?:billion|bn|trillion|tn|thousand|lakhs?|lacs?|crores?|cr|million|mn)(?![A-Za-z0-9]))`;
const AMOUNT_START = String.raw`(?<=^|[\s(,;:${DASHES}])`;

// Prefix currency: "up to INR 20,000", "INR 50000", "$5000", "₹1,50,000", "₹1.5 lakh", "USD 4.50"
const PREFIX_CURRENCY_RE = new RegExp(
  String.raw`${AMOUNT_START}(?:(${QUALIFIER})\s+)?(?:(${CURRENCY_CODE})\s*|(${CURRENCY_SYM})\s*)(${NUM_PATTERN})${AMOUNT_END}`,
  'gi',
);

// Suffix currency: "1,50,000 INR", "up to 50000 INR", "20k USD"
const SUFFIX_CURRENCY_RE = new RegExp(
  String.raw`${AMOUNT_START}(?:(${QUALIFIER})\s+)?(${NUM_PATTERN})\s*(${CURRENCY_CODE})${AMOUNT_END}`,
  'gi',
);

// Budget without currency: "Budget 20k", "Budget is 50,000", "Budget 1,50,000"
const BUDGET_NO_CURRENCY_RE = new RegExp(
  String.raw`\bbudget\s+(?:is\s+)?(?:(${QUALIFIER})\s+)?(${NUM_PATTERN})${AMOUNT_END}`,
  'gi',
);

// Currency marker followed by a number that none of the strict patterns could read (e.g. "₹1.5 billion", "INR 5x").
const UNPARSEABLE_MONEY_RE = new RegExp(
  String.raw`${AMOUNT_START}(?:(?:${CURRENCY_CODE})\s*|(?:${CURRENCY_SYM})\s*)\d[\d,.]*(?:\s*[A-Za-z]+)?`,
  'gi',
);

// Number-first amount with a scale word the strict patterns cannot read (e.g. "1.5 billion INR").
const UNPARSEABLE_SUFFIX_MONEY_RE = new RegExp(
  String.raw`${AMOUNT_START}\d[\d,.]*\s*(?:billion|bn|trillion|tn)\s*(?:${CURRENCY_CODE})(?![A-Za-z0-9])`,
  'gi',
);

// Connector between two amounts of a range: hyphen, en/em dash, "to", "and" (thin spaces count as \s).
// "and" only joins a range after "between" ("between INR 40,000 and INR 60,000"); otherwise it lists separate things.
const RANGE_CONNECTOR_RE = new RegExp(String.raw`^\s*(?:([${DASHES}])|(to)|(and))\s*`, 'i');
const BARE_AMOUNT_RE = new RegExp(String.raw`^(${NUM_PATTERN})${AMOUNT_END}`, 'i');
/**
 * "between " right before `start`, or null. Looks backwards from `start` only (never slices or rescans the whole
 * text), so finding it for every amount stays linear. `index` is where the word "between" begins.
 */
function betweenBefore(text: string, start: number): { index: number } | null {
  let j = start;
  while (j > 0 && /\s/.test(text[j - 1]!)) j--;
  if (j === start || j < 7) return null;
  if (text.slice(j - 7, j).toLowerCase() !== 'between') return null;
  if (j - 8 >= 0 && /\w/.test(text[j - 8]!)) return null;
  return { index: j - 7 };
}
// A bare second endpoint followed by one of these is a count of something else ("₹50,000 and 5 pages"), not an amount.
const NON_MONEY_UNITS = new Set([
  'page', 'pages', 'week', 'weeks', 'day', 'days', 'month', 'months', 'year', 'years', 'hour', 'hours', 'minute', 'minutes',
  'item', 'items', 'product', 'products', 'screen', 'screens', 'user', 'users', 'section', 'sections', 'photo', 'photos',
  'image', 'images', 'logo', 'logos', 'revision', 'revisions', 'round', 'rounds', 'language', 'languages', 'post', 'posts',
]);
const FOLLOWING_WORD_RE = /^\s+([A-Za-z]+)/;
const PERIOD_RE = /\b(?:per|a|an|every|each)\s+(month|year|annum|week|day|hour|quarter)\b|\/\s*(month|year|week|day|hour)\b|\b(monthly|yearly|annually|annual|quarterly|weekly)\b/i;
const PERIOD_NAMES: Record<string, string> = {
  month: 'month', monthly: 'month', year: 'year', yearly: 'year', annually: 'year', annual: 'year', annum: 'year',
  week: 'week', weekly: 'week', day: 'day', hour: 'hour', quarter: 'quarter', quarterly: 'quarter',
};

/** Billing period named by an amount's own qualifier ("per month", "yearly"), normalized; null for none. */
export function billingPeriodOf(text: string): string | null {
  const m = PERIOD_RE.exec(text);
  if (!m) return null;
  return PERIOD_NAMES[(m[1] ?? m[2] ?? m[3])!.toLowerCase()] ?? null;
}

interface MoneyPhrase {
  start: number;
  end: number;
  text: string;
  parseable: boolean;
  /** Normalized currency of the phrase ("inr"); undefined when none or when the endpoints disagree. */
  currency?: string;
  /** True when the endpoints of one range name different currencies ("USD 500 to INR 600"). */
  mixedCurrency: boolean;
  /** Billing period from the amount's own qualifier ("month" for "₹1,000 per month"). */
  period: string | null;
}

/**
 * Find whole monetary phrases (amount, scale word, comparator, and both range endpoints)
 * so that atomic numbers are never extracted from inside them. Each phrase keeps its own currency and period.
 */
function findMoneyPhrases(text: string, unitSet: ReadonlySet<string>): MoneyPhrase[] {
  interface Endpoint { start: number; end: number; num: string; currency: string | undefined }
  const endpoints: Endpoint[] = [];
  for (const [re, numGroup, codeGroup, symGroup] of [[PREFIX_CURRENCY_RE, 4, 2, 3], [SUFFIX_CURRENCY_RE, 2, 3, 0]] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const raw = m[codeGroup] ?? (symGroup ? m[symGroup] : undefined);
      endpoints.push({ start: m.index, end: m.index + m[0].length, num: m[numGroup]!, currency: raw ? normalizeCurrency(raw) : undefined });
    }
  }
  endpoints.sort((a, b) => a.start - b.start || b.end - a.end);
  // Longest endpoint per start offset (the sort puts it first), so chaining a range's second endpoint is a lookup.
  const endpointAt = new Map<number, Endpoint>();
  for (const e of endpoints) if (!endpointAt.has(e.start)) endpointAt.set(e.start, e);

  const phrases: MoneyPhrase[] = [];
  let cursor = 0;
  for (let i = 0; i < endpoints.length; i++) {
    const first = endpoints[i]!;
    if (first.start < cursor) continue;
    let end = first.end;
    let start = first.start;
    let nums = [first.num];
    const currencies: Array<string | undefined> = [first.currency];
    const between = betweenBefore(text, start);

    const rest = text.slice(end);
    const conn = RANGE_CONNECTOR_RE.exec(rest);
    // "and" is a range connector only with "between" before the first endpoint.
    if (conn && (!conn[3] || between)) {
      const afterConn = end + conn[0].length;
      const next = endpointAt.get(afterConn);
      if (next) {
        end = next.end;
        nums = [first.num, next.num];
        currencies.push(next.currency);
        cursor = next.end;
      } else {
        // "INR 40,000 - 60,000": second endpoint inherits the currency of the first
        const bare = BARE_AMOUNT_RE.exec(text.slice(afterConn));
        if (bare) {
          // "₹50,000 to 5 pages": a bare number followed by a different unit is not a second endpoint.
          const after = FOLLOWING_WORD_RE.exec(text.slice(afterConn + bare[1]!.length));
          const unit = after?.[1]?.toLowerCase();
          if (!unit || (!NON_MONEY_UNITS.has(unit) && !unitSet.has(unit))) {
            end = afterConn + bare[1]!.length;
            nums = [first.num, bare[1]!];
            currencies.push(first.currency);
          }
        }
      }
    }
    // Keep recurring periods, per-unit pricing, and tax wording with the amount instead of dropping them.
    const qualStart = end;
    let qual = AMOUNT_QUALIFIER_RE.exec(text.slice(end));
    while (qual) {
      end += qual[0].length;
      qual = AMOUNT_QUALIFIER_RE.exec(text.slice(end));
    }
    const period = billingPeriodOf(text.slice(qualStart, end));
    cursor = Math.max(cursor, end);
    if (between && nums.length === 2) start = between.index;

    const values = nums.map(parseAmountValue);
    const known = [...new Set(currencies.filter((c): c is string => c !== undefined))];
    const mixedCurrency = known.length > 1;
    let parseable = values.every((v) => v !== null);
    // Raw figures are only ordered when both endpoints share a currency; across currencies they are never compared.
    if (parseable && !mixedCurrency && values.length === 2 && (values[0] as number) > (values[1] as number)) parseable = false;
    phrases.push({
      start,
      end,
      text: text.slice(start, end),
      parseable,
      ...(known.length === 1 ? { currency: known[0]! } : {}),
      mixedCurrency,
      period,
    });
    cursor = Math.max(cursor, end);
  }

  // Anything money-like that the strict patterns skipped must be clarified, never silently shortened.
  const taken = IntervalSet.from(phrases);
  for (const re of [UNPARSEABLE_MONEY_RE, UNPARSEABLE_SUFFIX_MONEY_RE]) {
    re.lastIndex = 0;
    let um: RegExpExecArray | null;
    while ((um = re.exec(text)) !== null) {
      const s = um.index;
      const e = s + um[0].length;
      if (taken.overlaps(s, e)) continue;
      taken.add(s, e);
      phrases.push({ start: s, end: e, text: um[0].trim().replace(/[.,;:]+$/, ''), parseable: false, mixedCurrency: false, period: null });
    }
  }
  return phrases.sort((a, b) => a.start - b.start);
}

/** Global and shared: reset lastIndex before each scan. */
const RELATIVE_TIMING_RES: Array<{ re: RegExp; question: (v: string) => string }> = [
  {
    re: /\b(?:by|before|until|on|this\s+coming)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi,
    question: (v) => `Which exact date do you mean by "${v}" (which ${v.split(/\s+/).pop()})?`,
  },
  {
    re: new RegExp(String.raw`\b(?:in|within|after)\s+(?:about\s+|around\s+)?(?:\d+|a|an|${NUMBER_WORD_ALT})\s+(?:business\s+|working\s+)?(?:days?|weeks?|months?)\b`, 'gi'),
    question: (v) => `"${v}" needs a starting point. What does the interval count from, and which calendar date does it end on?`,
  },
];

const FESTIVAL_RES = ['diwali', 'christmas', 'easter', 'eid', 'holi', 'new year', 'black friday'].map(
  (fest) => new RegExp(`\\b${escapeRegExp(fest)}\\b`, 'gi'),
);

/**
 * P2-3: nonblocking warning for valid absolute dates earlier than `today` (calendar day, local time).
 * Historical briefs stay allowed: the date is never rejected or rewritten.
 */
export function detectPastDates(
  candidates: CandidateFinding[],
  source: string,
  today: Date,
  revision: number,
): Diagnostic[] {
  const todayKey = today.getFullYear() * 10_000 + (today.getMonth() + 1) * 100 + today.getDate();
  const out: Diagnostic[] = [];
  for (const c of candidates) {
    if (c.topic.field !== 'date' || c.reasonCode !== 'VALID_ABSOLUTE_DATE') continue;
    const ref = c.refs[0];
    if (!ref) continue;
    const text = source.slice(ref.start, ref.end);
    let year = 0;
    let month = 0;
    let day = 0;
    FULL_DATE_RE.lastIndex = 0;
    const full = FULL_DATE_RE.exec(text);
    if (full) {
      day = Number.parseInt(full[1]!, 10);
      month = MONTHS[full[2]!.toLowerCase()] ?? 0;
      year = Number.parseInt(full[3]!, 10);
    } else if ((MONTH_FIRST_DATE_RE.lastIndex = 0, MONTH_FIRST_DATE_RE.exec(text))) {
      MONTH_FIRST_DATE_RE.lastIndex = 0;
      const mf = MONTH_FIRST_DATE_RE.exec(text)!;
      month = MONTHS[mf[1]!.toLowerCase()] ?? 0;
      day = Number.parseInt(mf[2]!, 10);
      year = Number.parseInt(mf[3]!, 10);
    } else {
      ISO_DATE_RE.lastIndex = 0;
      const iso = ISO_DATE_RE.exec(text);
      if (!iso) continue;
      year = Number.parseInt(iso[1]!, 10);
      month = Number.parseInt(iso[2]!, 10);
      day = Number.parseInt(iso[3]!, 10);
    }
    if (!month || year * 10_000 + month * 100 + day >= todayKey) continue;
    out.push({
      code: 'PAST_DATE',
      severity: 'warning',
      message: `"${text}" is in the past. Check that the date is intended. This is a warning only and does not block the brief.`,
      span: { revision, start: ref.start, end: ref.end },
    });
  }
  return out;
}

/**
 * Extract absolute dates (strict calendar validation), ambiguous numeric dates,
 * relative timing words, flexible timing declarations, budget ceilings/amounts
 * (full Indian/Western/ungrouped numbers, prefix/suffix currency), and item prices.
 */
export function extractTimeAndCostCandidates(
  clause: Clause,
  profile: ReviewProfile,
  revision: number,
  skipUntrusted: boolean,
  /** Stop after this many candidates; the caller discards anything beyond its budget. */
  maxCandidates = Number.POSITIVE_INFINITY,
): CandidateFinding[] {
  const candidates: CandidateFinding[] = [];
  if (skipUntrusted || clause.speakerPrefix || clause.polarity === 'excluded') {
    return candidates;
  }

  const dict = profile.dictionaries;
  const sets = getCompiledProfileSets(profile);
  const clauseNorm = normalizeToken(clause.text);
  const usedRanges = new IntervalSet();
  const clauseSpan = { revision, start: clause.start, end: clause.end };
  // The clause's phase is carried through every fact built from it, so "Budget ₹20,000 in phase 2" is a phase-two fact.
  const phaseLabel = topicPhaseOf(clause.phase);

  const milestone = detectMilestone(clauseNorm, sets.assetKeyTests, dict.assetTerms);

  // 1. Explicitly flexible timing
  for (const flex of sets.flexibleTimeNorms) {
    if (clauseNorm.includes(flex)) {
      const isDesignOnly = /\bdesign\b|\bstyle\b|\blayout\b/.test(clauseNorm) && !/\bdelivery\b|\blaunch\b|\bdeadline\b/.test(clauseNorm);
      candidates.push({
        topic: {
          field: 'timing_flexible',
          subject: isDesignOnly ? 'design' : 'delivery',
          phase: 'launch',
        },
        kind: 'confirmed',
        scope: 'included',
        value: clause.text,
        reason: isDesignOnly
          ? 'Design timing is flexible; project launch/delivery date remains separate.'
          : 'Client explicitly stated timing is flexible; no fixed date is demanded.',
        reasonCode: 'FLEXIBLE_TIMING',
        explanation: isDesignOnly
          ? 'Scoped strictly to design — does not suppress launch deadline checks.'
          : 'Suppresses mandatory fixed delivery date question.',
        refs: [{ revision, start: clause.start, end: clause.end }],
        clauseSpan,
        category: 'timing',
        sourceOrder: clause.start,
      });
      return candidates;
    }
  }

  // 2. Full named dates ("15 May 2027") and month-first dates ("June 1, 2027")
  let m: RegExpExecArray | null;
  const namedDates: Array<{ text: string; index: number; day: number; month: number | undefined; year: number }> = [];
  FULL_DATE_RE.lastIndex = 0;
  while ((m = FULL_DATE_RE.exec(clause.text)) !== null) {
    if (candidates.length >= maxCandidates) return candidates;
    namedDates.push({
      text: m[0],
      index: m.index,
      day: Number.parseInt(m[1]!, 10),
      month: MONTHS[m[2]!.toLowerCase()],
      year: Number.parseInt(m[3]!, 10),
    });
  }
  MONTH_FIRST_DATE_RE.lastIndex = 0;
  while ((m = MONTH_FIRST_DATE_RE.exec(clause.text)) !== null) {
    if (candidates.length >= maxCandidates) return candidates;
    namedDates.push({
      text: m[0],
      index: m.index,
      day: Number.parseInt(m[2]!, 10),
      month: MONTHS[m[1]!.toLowerCase()],
      year: Number.parseInt(m[3]!, 10),
    });
  }
  namedDates.sort((a, b) => a.index - b.index);
  for (const nd of namedDates) {
    if (candidates.length >= maxCandidates) return candidates;
    const { day, month, year } = nd;
    const dateStart = clause.start + nd.index;
    const dateEnd = dateStart + nd.text.length;
    if (usedRanges.overlaps(dateStart, dateEnd)) continue;
    // "No later than 15 May 2027": keep the upper-bound wording with the date.
    const bound = DATE_BOUND_BEFORE_RE.exec(clause.text.slice(0, nd.index));
    const start = bound ? clause.start + bound.index : dateStart;
    const end = dateEnd;
    const shown = clause.text.slice(start - clause.start, end - clause.start);
    usedRanges.add(start, end);

    const labelPrefix = milestone.charAt(0).toUpperCase() + milestone.slice(1);
    if (month && isValidCalendarDate(year, month, day)) {
      candidates.push({
        topic: { field: 'date', subject: milestone, phase: phaseLabel },
        kind: 'confirmed',
        scope: 'included',
        value: `${labelPrefix}: ${shown}`,
        reason: `Valid calendar date (${nd.text}) bound to "${milestone}" milestone${bound ? ' as an upper bound' : ''}.`,
        reasonCode: 'VALID_ABSOLUTE_DATE',
        explanation: 'Date validated strictly by calendar components without rolling over.',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'timing',
        sourceOrder: start,
      });
    } else {
      candidates.push({
        topic: { field: 'date', subject: milestone, phase: phaseLabel },
        kind: 'unclear',
        value: nd.text,
        reason: `"${nd.text}" is not a valid calendar date. Request a corrected date — never roll over to the next month.`,
        reasonCode: 'INVALID_CALENDAR_DATE',
        refs: [{ revision, start: dateStart, end: dateEnd }],
        clauseSpan,
        category: 'timing',
        questionTemplate: `"${nd.text}" is not a valid calendar date. Which date did you mean?`,
        sourceOrder: dateStart,
      });
    }
  }

  // 3. ISO dates
  ISO_DATE_RE.lastIndex = 0;
  while ((m = ISO_DATE_RE.exec(clause.text)) !== null) {
    if (candidates.length >= maxCandidates) return candidates;
    const year = Number.parseInt(m[1]!, 10);
    const month = Number.parseInt(m[2]!, 10);
    const day = Number.parseInt(m[3]!, 10);
    const start = clause.start + m.index;
    const end = start + m[0].length;
    if (usedRanges.overlaps(start, end)) continue;
    usedRanges.add(start, end);

    const valid = isValidCalendarDate(year, month, day);
    candidates.push({
      topic: { field: 'date', subject: milestone, phase: phaseLabel },
      kind: valid ? 'confirmed' : 'unclear',
      ...(valid ? { scope: 'included' as const } : {}),
      value: m[0],
      reason: valid ? `Valid ISO date bound to "${milestone}".` : `"${m[0]}" is not a valid calendar date.`,
      reasonCode: valid ? 'VALID_ABSOLUTE_DATE' : 'INVALID_CALENDAR_DATE',
      refs: [{ revision, start, end }],
      clauseSpan,
      category: 'timing',
      ...(valid ? {} : { questionTemplate: `"${m[0]}" is not a valid calendar date. Which date did you mean?` }),
      sourceOrder: start,
    });
  }

  // 4. Ambiguous slash dates
  SLASH_DATE_RE.lastIndex = 0;
  while ((m = SLASH_DATE_RE.exec(clause.text)) !== null) {
    if (candidates.length >= maxCandidates) return candidates;
    const start = clause.start + m.index;
    const end = start + m[0].length;
    if (usedRanges.overlaps(start, end)) continue;
    usedRanges.add(start, end);

    candidates.push({
      topic: { field: 'date', subject: milestone, phase: phaseLabel },
      kind: 'unclear',
      value: m[0],
      reason: `Ambiguous numeric date "${m[0]}" — day/month order or year is unspecified.`,
      reasonCode: 'AMBIGUOUS_DATE',
      refs: [{ revision, start, end }],
      clauseSpan,
      category: 'timing',
      questionTemplate: `Could you clarify the exact date and year meant by "${m[0]}"?`,
      sourceOrder: start,
    });
  }

  // 5. Relative timing phrases
  for (const re of sets.relativeTimeRegexes) {
    re.lastIndex = 0;
    while ((m = re.exec(clause.text)) !== null) {
      if (candidates.length >= maxCandidates) return candidates;
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (usedRanges.overlaps(start, end)) continue;
      usedRanges.add(start, end);

      candidates.push({
        topic: { field: 'date', subject: milestone, phase: phaseLabel },
        kind: 'unclear',
        value: m[0],
        reason: `"${m[0]}" is a relative timing phrase and needs an exact calendar date.`,
        reasonCode: 'RELATIVE_DATE',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'timing',
        questionTemplate:
          m[0].toLowerCase() === 'quickly'
            ? milestone === 'launch' || (milestone === 'delivery' && profile.id === 'website')
              ? 'What launch date does "quickly" mean?'
              : `What date does "quickly" mean for ${milestone}?`
            : milestone === 'launch'
              ? 'Which date should the site go live?'
              : `Which exact date should ${milestone} be ready?`,
        sourceOrder: start,
      });
    }
  }

  // 5a. Relative timing without an absolute anchor: "by Friday", "due in two weeks", "Delivery in 2 weeks".
  // The wording is kept as evidence and a clarifying question is raised; no date is ever inferred from the reviewer's clock.
  for (const { re, question } of RELATIVE_TIMING_RES) {
    re.lastIndex = 0;
    while ((m = re.exec(clause.text)) !== null) {
      if (candidates.length >= maxCandidates) return candidates;
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (usedRanges.overlaps(start, end)) continue;
      usedRanges.add(start, end);

      candidates.push({
        topic: { field: 'date', subject: milestone, phase: phaseLabel },
        kind: 'unclear',
        value: m[0],
        reason: `"${m[0]}" is relative timing with no fixed starting point. It is kept as stated and needs an exact calendar date.`,
        reasonCode: 'RELATIVE_TIMING_PHRASE',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'timing',
        questionTemplate: question(m[0]),
        sourceOrder: start,
      });
    }
  }

  // 5b. Unresolved festival dates
  for (const re of FESTIVAL_RES) {
    re.lastIndex = 0;
    while ((m = re.exec(clause.text)) !== null) {
      if (candidates.length >= maxCandidates) return candidates;
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (usedRanges.overlaps(start, end)) continue;
      usedRanges.add(start, end);

      candidates.push({
        topic: { field: 'date', subject: milestone, phase: phaseLabel },
        kind: 'unclear',
        value: m[0],
        reason: `"${m[0]}" does not specify an exact year or calendar date.`,
        reasonCode: 'FESTIVAL_DATE_UNCLEAR',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'timing',
        questionTemplate: `Which exact calendar date do you need for "${m[0]}"?`,
        sourceOrder: start,
      });
    }
  }

  const isItemPriceContext = /\bprice\b|\bcost\s+per\b|\beach\b/i.test(clause.text) && !/\bbudget\b|\bwebsite\s+costs\b|\bsite\s+costs\b/i.test(clause.text);

  // 6. Whole monetary phrases ("INR 50000", "₹1.5 lakh", "₹30,000–₹50,000", "₹20k-₹30k", "1,50,000 INR").
  // The full phrase is matched first so no atomic number inside it is extracted on its own.
  const moneyPhrases = findMoneyPhrases(clause.text, sets.unitSet);
  const moneyContext = buildMoneyContext(clause.text, isItemPriceContext);
  let previousPhraseEnd = 0;
  for (let pi = 0; pi < moneyPhrases.length; pi++) {
    if (candidates.length >= maxCandidates) return candidates;
    const phrase = moneyPhrases[pi]!;
    const nextPhraseStart = moneyPhrases[pi + 1]?.start ?? clause.text.length;
    const prevEnd = previousPhraseEnd;
    previousPhraseEnd = Math.max(previousPhraseEnd, phrase.end);
    const start = clause.start + phrase.start;
    const end = clause.start + phrase.end;
    if (usedRanges.overlaps(start, end)) continue;
    usedRanges.add(start, end);

    if (!phrase.parseable) {
      candidates.push({
        topic: { field: 'budget', subject: 'amount', phase: phaseLabel },
        kind: 'unclear',
        value: phrase.text,
        reason: `The amount "${phrase.text}" could not be read safely. Ask for the exact figure instead of guessing.`,
        reasonCode: 'UNPARSEABLE_AMOUNT',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'scope',
        questionTemplate: `What exact amount and currency did you mean by "${phrase.text}"?`,
        sourceOrder: start,
      });
      continue;
    }

    if (phrase.mixedCurrency) {
      candidates.push({
        topic: { field: 'budget', subject: 'currency', phase: phaseLabel },
        kind: 'unclear',
        value: phrase.text,
        reason: `"${phrase.text}" names more than one currency in a single range. The figures are never compared across currencies, so the reviewer must say which currency applies.`,
        reasonCode: 'MIXED_CURRENCY_RANGE',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'scope',
        questionTemplate: `Which currency applies to "${phrase.text}"?`,
        sourceOrder: start,
      });
      continue;
    }

    const kindOfAmount = classifyAmount(clause.text, phrase, prevEnd, nextPhraseStart, moneyContext);
    if (kindOfAmount === 'unrelated') {
      candidates.push({
        topic: { field: 'budget', subject: 'amount', phase: phaseLabel },
        kind: 'unclear',
        value: phrase.text,
        reason: `"${phrase.text}" is not tied to what the client will spend on this project, so it is not treated as the budget.`,
        reasonCode: 'AMOUNT_NOT_TIED_TO_BUDGET',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'scope',
        questionTemplate: `Is "${phrase.text}" the budget for this project, or a different amount?`,
        sourceOrder: start,
      });
      continue;
    }
    if (kindOfAmount === 'historic' || kindOfAmount === 'prior_budget') {
      const prior = kindOfAmount === 'prior_budget';
      candidates.push({
        topic: { field: 'price', subject: 'reference_amount', phase: phaseLabel },
        kind: 'confirmed',
        scope: 'included',
        value: prior ? `Previous budget (context only): ${phrase.text}` : `Other amount (not the project budget): ${phrase.text}`,
        reason: prior
          ? 'A past budget is kept as context. The current budget is the amount stated for now.'
          : 'Past or unrelated amount kept separate from the project budget.',
        reasonCode: prior ? 'PRIOR_BUDGET' : 'HISTORIC_AMOUNT',
        explanation: prior
          ? `"${phrase.text}" was an earlier budget, so it never becomes the current budget.`
          : `"${phrase.text}" describes something other than project spend, so it never becomes the budget.`,
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'scope',
        sourceOrder: start,
      });
      continue;
    }
    if (kindOfAmount === 'recurring') {
      candidates.push({
        topic: { field: 'price', subject: 'recurring_cost', phase: phaseLabel },
        kind: 'confirmed',
        scope: 'included',
        value: `Recurring cost: ${phrase.text}`,
        reason: 'A recurring charge such as hosting is kept separate from the one-off project budget.',
        reasonCode: 'RECURRING_COST',
        explanation: `"${phrase.text}" repeats${phrase.period ? ` per ${phrase.period}` : ''}, so it is not the project fee.`,
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'scope',
        sourceOrder: start,
      });
      continue;
    }

    const isBudget = kindOfAmount === 'budget';
    candidates.push({
      topic: {
        field: isBudget ? 'budget' : 'price',
        subject: isBudget ? 'project' : 'item_price',
        phase: phaseLabel,
      },
      kind: 'confirmed',
      scope: 'included',
      value: isBudget ? `Budget: ${phrase.text}` : `Item price: ${phrase.text}`,
      reason: isBudget
        ? 'Preserves full amount, currency, and comparison qualifier without inventing an exact fee.'
        : 'Item display price kept separate from the project budget.',
      reasonCode: isBudget ? 'BUDGET_WITH_CURRENCY' : 'ITEM_PRICE',
      explanation: isBudget
        ? `Preserved verbatim as "${phrase.text}".`
        : `Treated as content price "${phrase.text}", not the project budget.`,
      refs: [{ revision, start, end }],
      clauseSpan,
      category: 'scope',
      sourceOrder: start,
    });
  }

  // 7. Budget without currency ("Budget 20k", "Budget is 50,000", "Budget 1,50,000")
  BUDGET_NO_CURRENCY_RE.lastIndex = 0;
  while ((m = BUDGET_NO_CURRENCY_RE.exec(clause.text)) !== null) {
    if (candidates.length >= maxCandidates) return candidates;
    const amount = m[2]!;
    const amountOffset = m[0].lastIndexOf(amount);
    const start = clause.start + m.index + amountOffset;
    const end = start + amount.length;
    if (usedRanges.overlaps(start, end)) continue;
    usedRanges.add(start, end);

    candidates.push({
      topic: { field: 'budget', subject: 'currency', phase: phaseLabel },
      kind: 'unclear',
      value: amount,
      reason: `Budget figure "${amount}" has no currency specified. Never infer currency from browser locale.`,
      reasonCode: 'UNSPECIFIED_CURRENCY',
      refs: [{ revision, start, end }],
      clauseSpan,
      category: 'scope',
      questionTemplate: `Which currency applies to the "${amount}" budget?`,
      sourceOrder: start,
    });
  }

  return candidates;
}

const BUDGET_WORD_RE = /\b(?:budget|afford|invest(?:ment)?|allocat\w+|(?:can|will|could|would|willing\s+to|ready\s+to|plan\s+to)\s+(?:pay|spend)|spend(?:ing)?\s+(?:up\s+to|about|around)?)\b/i;
const PROJECT_NOUN = String.raw`(?:web\s*site|site|project|build|redesign|app|job|work|brochure|logo\s+design)`;
const PROJECT_COST_RE = new RegExp(String.raw`\b${PROJECT_NOUN}\s+(?:will\s+|would\s+)?costs?\b|\b(?:pay|paying)\s+(?:you|us|up\s+to)\b`, 'i');
const FOR_PROJECT_AFTER_RE = new RegExp(String.raw`^\s*(?:total\s+)?for\s+(?:the\s+|this\s+|a\s+|our\s+|my\s+)?${PROJECT_NOUN}\b`, 'i');
const PROJECT_OR_BUILD_VERB_RE = new RegExp(String.raw`\b${PROJECT_NOUN}\b|\b(?:build|make|create|design|develop|redesign)\b`, 'i');
const HISTORIC_RE = /\b(?:sold|sells?|selling|earned|revenue|profit|made|last\s+(?:year|month|quarter)|previous(?:ly)?|paid|spent|used\s+to|was|were|had|ticket|tickets)\b/i;
const MONEY_RANGE_RE = /\d[\d,.]*\s*(?:lakhs?|lacs?|crores?|cr|thousand|million|mn|k|m)?\s*(?:[-\u2010-\u2015\u2212]|\bto\b|\band\b)\s*[^\d]{0,4}\d/i;
const QUALIFIER_BEFORE_RE = /\b(?:up\s+to|under|around|about|max(?:imum)?|at\s+most)\s*$/i;
// Charges that repeat and are billed apart from the project fee.
const RECURRING_NOUN_RE = /\b(?:hosting|domain|maintenance|subscription|support|retainer|licen[cs]es?|ssl|servers?|upkeep|renewals?|cloud)\b/i;
const PAST_BUDGET_RE = /\b(?:was|were|used\s+to\s+be)\b/i;
const PAST_AFTER_RE = /^\s*(?:from\s+|in\s+)?(?:last\s+(?:year|month|quarter)|previously|earlier|before)\b/i;
// Words that start a new statement inside a clause; an amount is described only by the words after the last one.
const LOCAL_BOUNDARY_RE = /[,;:]|\b(?:and|but|while|whereas|plus|also|now|currently|then)\b/gi;
const LOCAL_WINDOW = 160;

type AmountKind = 'budget' | 'item_price' | 'historic' | 'prior_budget' | 'recurring' | 'unrelated';

interface MoneyContext {
  /** Clause-wide signals, computed once; they are only a default when an amount's own phrase gives no signal. */
  hasBudgetWord: boolean;
  hasProjectCost: boolean;
  hasHistoric: boolean;
  isItemPriceContext: boolean;
  hasCostWord: boolean;
}

function buildMoneyContext(clauseText: string, isItemPriceContext: boolean): MoneyContext {
  return {
    hasBudgetWord: BUDGET_WORD_RE.test(clauseText),
    hasProjectCost: PROJECT_COST_RE.test(clauseText) && !/\b(?:sold|earned|revenue|last\s+(?:year|month)|previously)\b/i.test(clauseText),
    hasHistoric: HISTORIC_RE.test(clauseText),
    isItemPriceContext,
    hasCostWord: /\bcosts?\b|\bpriced?\b|\bcharges?\b/i.test(clauseText),
  };
}

/** Words after the last statement boundary (comma, "and", "now" ...) before the amount, never reaching the previous amount. */
function localBefore(clauseText: string, from: number, phraseStart: number): string {
  const text = clauseText.slice(Math.max(from, phraseStart - LOCAL_WINDOW), phraseStart);
  let cut = 0;
  LOCAL_BOUNDARY_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LOCAL_BOUNDARY_RE.exec(text)) !== null) cut = m.index + m[0].length;
  return text.slice(cut);
}

/**
 * Decide what a parsed amount is, from its own phrase first. The wording right around the amount (its qualifier,
 * the noun before it, a past-tense cue) decides before any clause-wide default, so one sentence can hold a project
 * budget, a recurring hosting charge, and a past figure without them taking each other's role (P1-3).
 */
function classifyAmount(
  clauseText: string,
  phrase: MoneyPhrase,
  prevEnd: number,
  nextStart: number,
  ctx: MoneyContext,
): AmountKind {
  const before = clauseText.slice(Math.max(0, phrase.start - LOCAL_WINDOW), phrase.start);
  const local = localBefore(clauseText, prevEnd, phrase.start);
  const localAfter = clauseText.slice(phrase.end, Math.min(nextStart, phrase.end + 80)).split(/[,;]/)[0] ?? '';
  const localHasBudget = BUDGET_WORD_RE.test(local);

  // Past figures: "Budget was ₹5,000", "₹5,000 last year". A past budget is context; other past figures are unrelated amounts.
  const pastBudget = (localHasBudget && PAST_BUDGET_RE.test(local)) || (PAST_AFTER_RE.test(localAfter) && (localHasBudget || ctx.hasBudgetWord));
  if (pastBudget) return 'prior_budget';
  if (HISTORIC_RE.test(local) && !localHasBudget) return 'historic';
  if (PAST_AFTER_RE.test(localAfter)) return 'historic';

  // Recurring charges ("hosting costs ₹1,000 per month") are not the one-off project fee.
  const recurringPeriod = phrase.period !== null && phrase.period !== 'hour' && phrase.period !== 'day';
  if (!localHasBudget && (RECURRING_NOUN_RE.test(local) || RECURRING_NOUN_RE.test(localAfter.replace(/^\s*(?:per|a|every)\s+\w+/i, '')) || recurringPeriod)) {
    return 'recurring';
  }

  if (localHasBudget || ctx.hasBudgetWord) return 'budget';
  const after = clauseText.slice(phrase.end, phrase.end + LOCAL_WINDOW);
  if (FOR_PROJECT_AFTER_RE.test(after)) return 'budget';
  if (ctx.hasProjectCost) return 'budget';
  if (/\bfor\s*$/i.test(before) && PROJECT_OR_BUILD_VERB_RE.test(before)) return 'budget';
  if (ctx.hasHistoric) return 'historic';
  if (ctx.isItemPriceContext || ctx.hasCostWord) return 'item_price';
  // A stated range of money with no sales or item context reads as a spending range ("Between INR 40,000 and INR 60,000").
  if (MONEY_RANGE_RE.test(phrase.text)) return 'budget';
  if (QUALIFIER_BEFORE_RE.test(before)) return 'budget';
  return 'unrelated';
}

function detectMilestone(
  clauseNorm: string,
  assetKeyTests: ReadonlyArray<{ key: string; re: RegExp }>,
  assetTerms: Record<string, string>,
): string {
  if (/\bdraft\b|\bmockup\b|\bprototype\b|\bfirst\s+look\b/.test(clauseNorm)) return 'draft';
  if (/\blaunch\b|\bgo[- ]live\b|\brelease\b/.test(clauseNorm)) return 'launch';

  for (const { key, re } of assetKeyTests) {
    if (re.test(clauseNorm)) {
      if (!/\bdeliver\b|\bbuild\b|\bcreate\b|\bdesign\b|\bsite\b|\bwebsite\b|\bbrochure\b|\bproject\b/.test(clauseNorm)) {
        return assetTerms[key] ?? key;
      }
    }
  }
  return 'delivery';
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
