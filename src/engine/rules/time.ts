import { isValidCalendarDate, normalizeToken } from '../../domain/evidence';
import type { CandidateFinding, Diagnostic, ReviewProfile } from '../../domain/types';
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
const SCALE_WORDS = String.raw`lakhs?|lacs?|crores?|cr|thousand|million|mn|k|m`;
// Full numeric token supporting ungrouped (50000), western (1,250,000), Indian (1,50,000) grouping,
// decimals, and an optional scale word. A comma or decimal point followed by a digit can never end the match.
const NUM_PATTERN = String.raw`(?:\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*(?:${SCALE_WORDS})(?![A-Za-z0-9]))?`;
const CURRENCY_CODE = String.raw`INR|USD|EUR|GBP|AUD|CAD|JPY|SGD|AED|Rs\.?|rupees?`;
const CURRENCY_SYM = String.raw`₹|\$|€|£`;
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
const RANGE_CONNECTOR_RE = new RegExp(String.raw`^\s*(?:[${DASHES}]|to|and)\s*`, 'i');
const BARE_AMOUNT_RE = new RegExp(String.raw`^(${NUM_PATTERN})${AMOUNT_END}`, 'i');
const BETWEEN_BEFORE_RE = /\bbetween\s+$/i;

const SCALE_MULTIPLIERS: Record<string, number> = {
  k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6,
  lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7,
};

/** Numeric value of an amount token such as "1,50,000", "₹1.5 lakh" digits, "20k". Null when unreadable. */
export function parseAmountValue(token: string): number | null {
  const m = /^(\d[\d,]*(?:\.\d+)?)\s*([A-Za-z]*)$/.exec(token.trim());
  if (!m) return null;
  const n = Number.parseFloat(m[1]!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const scale = m[2]!.toLowerCase();
  if (scale === '') return n;
  const mult = SCALE_MULTIPLIERS[scale];
  return mult === undefined ? null : n * mult;
}

interface MoneyPhrase {
  start: number;
  end: number;
  text: string;
  parseable: boolean;
}

/**
 * Find whole monetary phrases (amount, scale word, comparator, and both range endpoints)
 * so that atomic numbers are never extracted from inside them.
 */
export function findMoneyPhrases(text: string): MoneyPhrase[] {
  interface Endpoint { start: number; end: number; num: string }
  const endpoints: Endpoint[] = [];
  for (const [re, numGroup] of [[PREFIX_CURRENCY_RE, 4], [SUFFIX_CURRENCY_RE, 2]] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      endpoints.push({ start: m.index, end: m.index + m[0].length, num: m[numGroup]! });
    }
  }
  endpoints.sort((a, b) => a.start - b.start || b.end - a.end);

  const phrases: MoneyPhrase[] = [];
  let cursor = 0;
  for (let i = 0; i < endpoints.length; i++) {
    const first = endpoints[i]!;
    if (first.start < cursor) continue;
    let end = first.end;
    let start = first.start;
    let nums = [first.num];

    const rest = text.slice(end);
    const conn = RANGE_CONNECTOR_RE.exec(rest);
    if (conn) {
      const afterConn = end + conn[0].length;
      const next = endpoints.find((e) => e.start === afterConn);
      if (next) {
        end = next.end;
        nums = [first.num, next.num];
        cursor = next.end;
      } else {
        // "INR 40,000 - 60,000": second endpoint inherits the currency of the first
        const bare = BARE_AMOUNT_RE.exec(text.slice(afterConn));
        if (bare) {
          end = afterConn + bare[1]!.length;
          nums = [first.num, bare[1]!];
        }
      }
    }
    // Keep recurring periods, per-unit pricing, and tax wording with the amount instead of dropping them.
    let qual = AMOUNT_QUALIFIER_RE.exec(text.slice(end));
    while (qual) {
      end += qual[0].length;
      qual = AMOUNT_QUALIFIER_RE.exec(text.slice(end));
    }
    cursor = Math.max(cursor, end);
    const between = BETWEEN_BEFORE_RE.exec(text.slice(0, start));
    if (between && nums.length === 2) start = between.index;

    const values = nums.map(parseAmountValue);
    let parseable = values.every((v) => v !== null);
    if (parseable && values.length === 2 && (values[0] as number) > (values[1] as number)) parseable = false;
    phrases.push({ start, end, text: text.slice(start, end), parseable });
    cursor = Math.max(cursor, end);
  }

  // Anything money-like that the strict patterns skipped must be clarified, never silently shortened.
  for (const re of [UNPARSEABLE_MONEY_RE, UNPARSEABLE_SUFFIX_MONEY_RE]) {
    re.lastIndex = 0;
    let um: RegExpExecArray | null;
    while ((um = re.exec(text)) !== null) {
      const s = um.index;
      const e = s + um[0].length;
      if (phrases.some((p) => s < p.end && e > p.start)) continue;
      phrases.push({ start: s, end: e, text: um[0].trim().replace(/[.,;:]+$/, ''), parseable: false });
    }
  }
  return phrases.sort((a, b) => a.start - b.start);
}

const FESTIVAL_TERMS = ['diwali', 'christmas', 'easter', 'eid', 'holi', 'new year', 'black friday'];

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
): CandidateFinding[] {
  const candidates: CandidateFinding[] = [];
  if (skipUntrusted || clause.speakerPrefix || clause.polarity === 'excluded') {
    return candidates;
  }

  const dict = profile.dictionaries;
  const sets = getCompiledProfileSets(profile);
  const clauseNorm = normalizeToken(clause.text);
  const usedRanges: Array<{ start: number; end: number }> = [];
  const clauseSpan = { revision, start: clause.start, end: clause.end };

  const milestone = detectMilestone(clauseNorm, sets.assetKeysSorted, dict.assetTerms);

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
    const { day, month, year } = nd;
    const dateStart = clause.start + nd.index;
    const dateEnd = dateStart + nd.text.length;
    if (overlapsAny(dateStart, dateEnd, usedRanges)) continue;
    // "No later than 15 May 2027": keep the upper-bound wording with the date.
    const bound = DATE_BOUND_BEFORE_RE.exec(clause.text.slice(0, nd.index));
    const start = bound ? clause.start + bound.index : dateStart;
    const end = dateEnd;
    const shown = clause.text.slice(start - clause.start, end - clause.start);
    usedRanges.push({ start, end });

    const labelPrefix = milestone.charAt(0).toUpperCase() + milestone.slice(1);
    if (month && isValidCalendarDate(year, month, day)) {
      candidates.push({
        topic: { field: 'date', subject: milestone, phase: clause.phase === 'phase_two' ? 'phase_two' : 'launch' },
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
        topic: { field: 'date', subject: milestone, phase: clause.phase === 'phase_two' ? 'phase_two' : 'launch' },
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
    const year = Number.parseInt(m[1]!, 10);
    const month = Number.parseInt(m[2]!, 10);
    const day = Number.parseInt(m[3]!, 10);
    const start = clause.start + m.index;
    const end = start + m[0].length;
    if (overlapsAny(start, end, usedRanges)) continue;
    usedRanges.push({ start, end });

    const valid = isValidCalendarDate(year, month, day);
    candidates.push({
      topic: { field: 'date', subject: milestone, phase: 'launch' },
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
    const start = clause.start + m.index;
    const end = start + m[0].length;
    if (overlapsAny(start, end, usedRanges)) continue;
    usedRanges.push({ start, end });

    candidates.push({
      topic: { field: 'date', subject: milestone, phase: 'launch' },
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
  for (const term of sets.relativeTimeTermsSorted) {
    const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'gi');
    while ((m = re.exec(clause.text)) !== null) {
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (overlapsAny(start, end, usedRanges)) continue;
      usedRanges.push({ start, end });

      candidates.push({
        topic: { field: 'date', subject: milestone, phase: 'launch' },
        kind: 'unclear',
        value: m[0],
        reason: `"${m[0]}" is a relative timing phrase and needs an exact calendar date.`,
        reasonCode: 'RELATIVE_DATE',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'timing',
        questionTemplate:
          milestone === 'launch' ? 'Which date should the site go live?' : `Which exact date should ${milestone} be ready?`,
        sourceOrder: start,
      });
    }
  }

  // 5a. Relative timing without an absolute anchor: "by Friday", "due in two weeks", "Delivery in 2 weeks".
  // The wording is kept as evidence and a clarifying question is raised; no date is ever inferred from the reviewer's clock.
  const relativeTimingRes: Array<{ re: RegExp; question: (v: string) => string }> = [
    {
      re: /\b(?:by|before|until|on|this\s+coming)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi,
      question: (v) => `Which exact date do you mean by "${v}" (which ${v.split(/\s+/).pop()})?`,
    },
    {
      re: new RegExp(String.raw`\b(?:in|within|after)\s+(?:about\s+|around\s+)?(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:business\s+|working\s+)?(?:days?|weeks?|months?)\b`, 'gi'),
      question: (v) => `"${v}" needs a starting point. What does the interval count from, and which calendar date does it end on?`,
    },
  ];
  for (const { re, question } of relativeTimingRes) {
    re.lastIndex = 0;
    while ((m = re.exec(clause.text)) !== null) {
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (overlapsAny(start, end, usedRanges)) continue;
      usedRanges.push({ start, end });

      candidates.push({
        topic: { field: 'date', subject: milestone, phase: clause.phase === 'phase_two' ? 'phase_two' : 'launch' },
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
  for (const fest of FESTIVAL_TERMS) {
    const re = new RegExp(`\\b${escapeRegExp(fest)}\\b`, 'gi');
    while ((m = re.exec(clause.text)) !== null) {
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (overlapsAny(start, end, usedRanges)) continue;
      usedRanges.push({ start, end });

      candidates.push({
        topic: { field: 'date', subject: milestone, phase: 'launch' },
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
  const moneyPhrases = findMoneyPhrases(clause.text);
  for (const phrase of moneyPhrases) {
    const start = clause.start + phrase.start;
    const end = clause.start + phrase.end;
    if (overlapsAny(start, end, usedRanges)) continue;
    usedRanges.push({ start, end });

    if (!phrase.parseable) {
      candidates.push({
        topic: { field: 'budget', subject: 'amount', phase: 'launch' },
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

    const kindOfAmount = classifyAmount(clause.text, phrase.start, phrase.end, isItemPriceContext, phrase.text);
    if (kindOfAmount === 'unrelated') {
      candidates.push({
        topic: { field: 'budget', subject: 'amount', phase: 'launch' },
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
    if (kindOfAmount === 'historic') {
      candidates.push({
        topic: { field: 'price', subject: 'reference_amount', phase: 'launch' },
        kind: 'confirmed',
        scope: 'included',
        value: `Other amount (not the project budget): ${phrase.text}`,
        reason: 'Past or unrelated amount kept separate from the project budget.',
        reasonCode: 'HISTORIC_AMOUNT',
        explanation: `"${phrase.text}" describes something other than project spend, so it never becomes the budget.`,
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
        phase: 'launch',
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
    const amount = m[2]!;
    const amountOffset = m[0].lastIndexOf(amount);
    const start = clause.start + m.index + amountOffset;
    const end = start + amount.length;
    if (overlapsAny(start, end, usedRanges)) continue;
    usedRanges.push({ start, end });

    candidates.push({
      topic: { field: 'budget', subject: 'currency', phase: 'launch' },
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
const HISTORIC_RE = /\b(?:sold|sells?|selling|earned|revenue|profit|made|last\s+(?:year|month|quarter)|previous(?:ly)?|paid|spent|used\s+to|was|were|had|ticket|tickets)\b/i;
const MONEY_RANGE_RE = /\d[\d,.]*\s*(?:lakhs?|lacs?|crores?|cr|thousand|million|mn|k|m)?\s*(?:[-\u2010-\u2015\u2212]|\bto\b|\band\b)\s*[^\d]{0,4}\d/i;
const QUALIFIER_BEFORE_RE = /\b(?:up\s+to|under|around|about|max(?:imum)?|at\s+most)\s*$/i;

/**
 * Decide what a parsed amount is. Only an amount tied to project spend ("budget", "can pay", "for the website") becomes the project
 * budget (P1-3); past sales, unrelated item costs, and bare amounts stay separate or are asked about.
 */
function classifyAmount(
  clauseText: string,
  phraseStart: number,
  phraseEnd: number,
  isItemPriceContext: boolean,
  phraseText: string,
): 'budget' | 'item_price' | 'historic' | 'unrelated' {
  const before = clauseText.slice(0, phraseStart);
  // Wording since the last comma or semicolon describes this amount; past-tense cues there beat a clause-wide budget word.
  const localBefore = before.slice(Math.max(before.lastIndexOf(','), before.lastIndexOf(';')) + 1);
  if (HISTORIC_RE.test(localBefore) && !BUDGET_WORD_RE.test(localBefore)) return 'historic';
  const hasBudgetWord = BUDGET_WORD_RE.test(clauseText);
  if (hasBudgetWord && !/\b(?:last\s+(?:year|month)|previously)\b/i.test(clauseText)) return 'budget';
  const after = clauseText.slice(phraseEnd);
  if (new RegExp(String.raw`^\s*(?:total\s+)?for\s+(?:the\s+|this\s+|a\s+|our\s+|my\s+)?${PROJECT_NOUN}\b`, 'i').test(after)) return 'budget';
  if (PROJECT_COST_RE.test(clauseText) && !/\b(?:sold|earned|revenue|last\s+(?:year|month)|previously)\b/i.test(clauseText)) return 'budget';
  if (/\bfor\s*$/i.test(before) && new RegExp(String.raw`\b${PROJECT_NOUN}\b|\b(?:build|make|create|design|develop|redesign)\b`, 'i').test(before)) return 'budget';
  if (HISTORIC_RE.test(clauseText)) return 'historic';
  if (isItemPriceContext || /\bcosts?\b|\bpriced?\b|\bcharges?\b/i.test(clauseText)) return 'item_price';
  // A stated range of money with no sales or item context reads as a spending range ("Between INR 40,000 and INR 60,000").
  if (MONEY_RANGE_RE.test(phraseText)) return 'budget';
  if (QUALIFIER_BEFORE_RE.test(before)) return 'budget';
  return 'unrelated';
}

function detectMilestone(
  clauseNorm: string,
  assetKeysSorted: string[],
  assetTerms: Record<string, string>,
): string {
  if (/\bdraft\b|\bmockup\b|\bprototype\b|\bfirst\s+look\b/.test(clauseNorm)) return 'draft';
  if (/\blaunch\b|\bgo[- ]live\b|\brelease\b/.test(clauseNorm)) return 'launch';

  for (const key of assetKeysSorted) {
    if (new RegExp(`\\b${escapeRegExp(normalizeToken(key))}\\b`).test(clauseNorm)) {
      if (!/\bdeliver\b|\bbuild\b|\bcreate\b|\bdesign\b|\bsite\b|\bwebsite\b|\bbrochure\b|\bproject\b/.test(clauseNorm)) {
        return assetTerms[key] ?? key;
      }
    }
  }
  return 'delivery';
}

function overlapsAny(start: number, end: number, ranges: Array<{ start: number; end: number }>): boolean {
  return ranges.some((r) => start < r.end && end > r.start);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
