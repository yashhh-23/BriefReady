import { isValidCalendarDate, normalizeToken } from '../../domain/evidence';
import type { CandidateFinding, ReviewProfile } from '../../domain/types';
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

// Full numeric token supporting ungrouped (50000), western (1,250,000), and Indian (1,50,000) grouping (B01 & H11).
const NUM_PATTERN = String.raw`(?:\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*[kKmM])?`;
const CURRENCY_CODE = String.raw`INR|USD|EUR|GBP|AUD|CAD|JPY|SGD|AED`;
const CURRENCY_SYM = String.raw`₹|\$|€|£`;
const QUALIFIER = String.raw`up\s+to|under|around|about|max(?:imum)?|at\s+most`;

// Prefix currency: "up to INR 20,000", "INR 50000", "$5000", "₹1,50,000", "USD 4.50"
const PREFIX_CURRENCY_RE = new RegExp(
  String.raw`(?:(?<=^|[\s(,;:])(?:(${QUALIFIER})\s+)?(?:(${CURRENCY_CODE})\s*|(${CURRENCY_SYM})\s*)(${NUM_PATTERN}))(?=$|[\s.,;:!?)])`,
  'gi',
);

// Suffix currency: "1,50,000 INR", "up to 50000 INR", "20k USD"
const SUFFIX_CURRENCY_RE = new RegExp(
  String.raw`(?:(?<=^|[\s(,;:])(?:(${QUALIFIER})\s+)?(${NUM_PATTERN})\s*(${CURRENCY_CODE}))(?=$|[\s.,;:!?)])`,
  'gi',
);

// Budget without currency: "Budget 20k", "Budget is 50,000", "Budget 1,50,000"
const BUDGET_NO_CURRENCY_RE = new RegExp(
  String.raw`\bbudget\s+(?:is\s+)?(?:(${QUALIFIER})\s+)?(${NUM_PATTERN})(?=$|[\s.,;:!?)])`,
  'gi',
);

const FESTIVAL_TERMS = ['diwali', 'christmas', 'easter', 'eid', 'holi', 'new year', 'black friday'];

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

  // 2. Full named dates
  FULL_DATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FULL_DATE_RE.exec(clause.text)) !== null) {
    const day = Number.parseInt(m[1]!, 10);
    const month = MONTHS[m[2]!.toLowerCase()];
    const year = Number.parseInt(m[3]!, 10);
    const start = clause.start + m.index;
    const end = start + m[0].length;
    usedRanges.push({ start, end });

    const labelPrefix = milestone.charAt(0).toUpperCase() + milestone.slice(1);
    if (month && isValidCalendarDate(year, month, day)) {
      candidates.push({
        topic: { field: 'date', subject: milestone, phase: clause.phase === 'phase_two' ? 'phase_two' : 'launch' },
        kind: 'confirmed',
        scope: 'included',
        value: `${labelPrefix}: ${m[0]}`,
        reason: `Valid calendar date (${m[0]}) bound to "${milestone}" milestone.`,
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
        value: m[0],
        reason: `"${m[0]}" is not a valid calendar date. Request a corrected date — never roll over to the next month.`,
        reasonCode: 'INVALID_CALENDAR_DATE',
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'timing',
        questionTemplate: `"${m[0]}" is not a valid calendar date. Which date did you mean?`,
        sourceOrder: start,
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

  // 6a. Prefix currency amounts ("INR 50000", "up to INR 20,000", "$5000", "₹1,50,000", "USD 4.50")
  PREFIX_CURRENCY_RE.lastIndex = 0;
  while ((m = PREFIX_CURRENCY_RE.exec(clause.text)) !== null) {
    const matchedText = m[0].trim();
    const start = clause.start + m.index;
    const end = start + matchedText.length;
    if (overlapsAny(start, end, usedRanges)) continue;
    usedRanges.push({ start, end });

    const isBudget = !isItemPriceContext;
    candidates.push({
      topic: {
        field: isBudget ? 'budget' : 'price',
        subject: isBudget ? 'project' : 'item_price',
        phase: 'launch',
      },
      kind: 'confirmed',
      scope: 'included',
      value: isBudget ? `Budget: ${matchedText}` : `Item price: ${matchedText}`,
      reason: isBudget
        ? 'Preserves full amount, currency, and comparison qualifier without inventing an exact fee.'
        : 'Item display price kept separate from the project budget.',
      reasonCode: isBudget ? 'BUDGET_WITH_CURRENCY' : 'ITEM_PRICE',
      explanation: isBudget
        ? `Preserved verbatim as "${matchedText}".`
        : `Treated as content price "${matchedText}", not the project budget.`,
      refs: [{ revision, start, end }],
      clauseSpan,
      category: 'scope',
      sourceOrder: start,
    });
  }

  // 6b. Suffix currency amounts ("1,50,000 INR", "up to 50000 INR", "20k USD")
  SUFFIX_CURRENCY_RE.lastIndex = 0;
  while ((m = SUFFIX_CURRENCY_RE.exec(clause.text)) !== null) {
    const matchedText = m[0].trim();
    const start = clause.start + m.index;
    const end = start + matchedText.length;
    if (overlapsAny(start, end, usedRanges)) continue;
    usedRanges.push({ start, end });

    const isBudget = !isItemPriceContext;
    candidates.push({
      topic: {
        field: isBudget ? 'budget' : 'price',
        subject: isBudget ? 'project' : 'item_price',
        phase: 'launch',
      },
      kind: 'confirmed',
      scope: 'included',
      value: isBudget ? `Budget: ${matchedText}` : `Item price: ${matchedText}`,
      reason: isBudget
        ? 'Preserves full amount, currency, and comparison qualifier without inventing an exact fee.'
        : 'Item display price kept separate from the project budget.',
      reasonCode: isBudget ? 'BUDGET_WITH_CURRENCY' : 'ITEM_PRICE',
      explanation: isBudget
        ? `Preserved verbatim as "${matchedText}".`
        : `Treated as content price "${matchedText}", not the project budget.`,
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
