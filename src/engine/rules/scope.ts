import { normalizeToken } from '../../domain/evidence';
import { NUMBER_WORD_ALT, isUnsupportedNumberWord, parseNumberText } from '../../domain/quantities';
import type { CandidateFinding, ReviewProfile, Token } from '../../domain/types';
import { getClauseSpans } from './clauseSpans';
import { IntervalSet } from './intervals';
import type { Clause } from './polarity';
import { getCompiledProfileSets } from './profileCache';

export { findPossessionSpans, type PossessionSpan } from './clauseSpans';

function parseNum(tok: Token): number | null {
  return parseNumberText(/^\d+$/.test(tok.raw) ? tok.raw : tok.norm);
}

/** A written number joined to its unit by a hyphen, such as "three-page". */
const HYPHEN_COUNT_RE = new RegExp(`^(${NUMBER_WORD_ALT})-([a-z]+)$`);
const NUM_ALT = `\\d+|${NUMBER_WORD_ALT}`;
/** Global and shared: reset lastIndex before each scan. */
const DASH_RANGE_RE = new RegExp(`(?<![\\d/-])(${NUM_ALT})\\s*[-\u2010-\u2015\u2212]\\s*(${NUM_ALT})\\s+([A-Za-z]+)`, 'gi');

/** Reason code of the question raised for an owned object that nothing asks to include. */
export const EXISTING_ASSET_ASK = 'EXISTING_ASSET_INCLUSION_UNCLEAR';
/** Inclusion wording that refers back to an owned object ("... and want it displayed"). */
const INCLUDE_OWNED_RE = /\b(?:want|need|like|would\s+like|please)\b[^.!?]*\b(?:it|them)\b|\b(?:display|show|include|add|feature|put|place|use|keep|list)\s+(?:it|them)\b/i;
/** A clause that only asks for an already-mentioned object to be shown ("Please display it."). */
export const INCLUDE_PRONOUN_RE = /^\W*(?:(?:please|also|and)\s+)*(?:display|show|include|add|feature|put|place|use|keep|list)\s+(?:it|them|that|this)\b/i;

export interface PageList {
  stated: number;
  names: string[];
}

const KNOWN_PAGE_NAMES = new Set([
  'home', 'homepage', 'about', 'contact', 'services', 'pricing', 'blog', 'gallery', 'faq', 'menu', 'shop',
  'store', 'team', 'portfolio', 'products', 'testimonials', 'careers', 'news', 'events', 'booking',
]);
const PAGE_LIST_INTRO_RE =
  /^\s*(?:(?:for|on|in)\s+(?:an?|the|our|my)\s+(?:(?:web)?site|app)\s*)?(?::|-|–|—|including|namely|such\s+as|are|being)\s*(.+?)\s*[.!?]*\s*$/i;

/**
 * Names after a stated page count ("3 pages for a website: Home, About and Contact"). Conservative: every item must be
 * one to three letters-only words that are capitalised or a common page name, otherwise no list is reported.
 */
export function extractPageNames(afterCount: string): string[] | null {
  const m = PAGE_LIST_INTRO_RE.exec(afterCount);
  if (!m) return null;
  const items = m[1]!.split(/\s*(?:,|&|;|\band\b|\bplus\b)\s*/i).map((x) => x.trim()).filter(Boolean);
  if (items.length === 0) return null;
  const names: string[] = [];
  for (const item of items) {
    const words = item.split(/\s+/);
    if (words.length > 3 || !words.every((w) => /^[A-Za-z][A-Za-z'-]*$/.test(w))) return null;
    const known = KNOWN_PAGE_NAMES.has(normalizeToken(item));
    if (!known && !/^[A-Z]/.test(item)) return null;
    const key = normalizeToken(item);
    if (!names.some((n) => normalizeToken(n) === key)) names.push(item);
  }
  return names;
}

/**
 * Extract deliverables, named features, literal markup, single-page hints,
 * quantity ranges/ceilings/counts, and vague subjective adjectives.
 */
export function extractScopeCandidates(
  clause: Clause,
  profile: ReviewProfile,
  revision: number,
  skipUntrusted: boolean,
  /** Candidate objects past this count would be discarded by the caller, so they are not kept. Flags are still computed. */
  maxCandidates = Number.POSITIVE_INFINITY,
): {
  candidates: CandidateFinding[];
  isSinglePage: boolean;
  isSiteRequest: boolean;
  isNonSiteRequest: boolean;
  hasMenu: boolean;
  hasCopy: boolean;
  hasPhotos: boolean;
  /** Pages named after a stated page count ("3 pages: Home, About and Contact"). */
  pageList?: PageList;
} {
  const candidates: CandidateFinding[] = [];
  const emit = (c: CandidateFinding): void => {
    if (candidates.length < maxCandidates) candidates.push(c);
  };
  const sets = getCompiledProfileSets(profile);
  const tokens = clause.tokens;
  const clauseNorm = normalizeToken(clause.text);
  const phaseLabel = clause.phase === 'phase_two' ? 'phase_two' : 'launch';
  const clauseSpan = { revision, start: clause.start, end: clause.end };

  let isSinglePage = sets.singlePageNorms.some((t) => clauseNorm.includes(t));
  let isSiteRequest = sets.siteIndicatorNorms.some((t) => clauseNorm.includes(t));
  let isNonSiteRequest = sets.nonSiteIndicatorRegexes.some((entry) => entry.re.test(clauseNorm));
  let hasMenu = false;
  let hasCopy = false;
  let hasPhotos = false;
  let pageList: PageList | undefined;

  if (skipUntrusted || clause.speakerPrefix) {
    return { candidates, isSinglePage, isSiteRequest, isNonSiteRequest, hasMenu, hasCopy, hasPhotos };
  }

  // 1. Vague subjective adjectives (e.g. "modern", "nice") -> always unclear needing reference
  for (const tok of tokens) {
    if (sets.vagueSet.has(tok.norm)) {
      emit({
        topic: { field: 'design_direction', subject: 'design', phase: 'launch' },
        kind: 'unclear',
        value: tok.raw,
        reason: `"${tok.raw}" is subjective and needs a concrete reference or example before design begins.`,
        reasonCode: 'VAGUE_STYLE_ADJECTIVE',
        refs: [{ revision, start: tok.start, end: tok.end }],
        clauseSpan,
        category: 'preferences',
        questionTemplate: 'Which website best shows the style you have in mind?',
        sourceOrder: tok.start,
      });
    }
  }

  // If clause is excluded, conditional, or uncertain, polarity rule already owns it —
  // do NOT emit positive deliverables or features from it!
  if (clause.polarity === 'excluded' || clause.conditional || clause.uncertain) {
    return { candidates, isSinglePage, isSiteRequest, isNonSiteRequest, hasMenu, hasCopy, hasPhotos };
  }

  // 2. Literal HTML-like markup (e.g. <b>SALE</b>) — safely preserved as literal text requirement
  for (const tok of tokens) {
    if (tok.raw.startsWith('<') && tok.raw.includes('>')) {
      emit({
        topic: { field: 'feature', subject: `literal_${tok.norm}`, phase: phaseLabel },
        kind: 'confirmed',
        scope: 'included',
        value: `Display literal text ${tok.raw}`,
        reason: 'Literal markup text requested; render strictly as escaped plain text.',
        reasonCode: 'LITERAL_TEXT_REQUIREMENT',
        explanation: 'Treated as literal display text — never interpreted as HTML.',
        refs: [{ revision, start: tok.start, end: tok.end }],
        category: 'scope',
        sourceOrder: tok.start,
      });
    }
  }

  // 3. Quantity rules: ranges ("3 to 5 pages"), ceilings ("up to 5 pages"), exact counts ("three pages", "five pages")
  const unitSet = sets.unitSet;
  let matchedQuantitySpan: { start: number; end: number } | null = null;

  // Dash ranges ("3-5 pages", "3–5 pages") are normalised exactly like "3 to 5 pages"; the tokenizer reads "3-5" as one token.
  const dashRangeSpans = new IntervalSet();
  const dashRangeRe = DASH_RANGE_RE;
  dashRangeRe.lastIndex = 0;
  let dm: RegExpExecArray | null;
  while ((dm = dashRangeRe.exec(clause.text)) !== null) {
    const unit = normalizeToken(dm[3]!);
    if (!unitSet.has(unit)) continue;
    const absStart0 = clause.start + dm.index;
    if (isUnsupportedNumberWord(dm[1]!, dm[2]!) && /^[A-Za-z]+\s*[-\u2010-\u2015\u2212]\s*[A-Za-z]+/.test(dm[0])) {
      // "twenty-five pages" is one written number, not the range 20 to 5.
      dashRangeSpans.add(absStart0, absStart0 + dm[0].length);
      emit(unsupportedQuantity(clause, absStart0, absStart0 + dm[0].length, unit, phaseLabel, revision, clauseSpan));
      continue;
    }
    const lo = parseNumberText(normalizeToken(dm[1]!))!;
    const hi = parseNumberText(normalizeToken(dm[2]!))!;
    const absStart = clause.start + dm.index;
    const absEnd = absStart + dm[0].length;
    if (lo > hi) {
      dashRangeSpans.add(absStart, absEnd);
      emit({
        topic: { field: 'page_count', subject: 'site', phase: phaseLabel },
        kind: 'unclear',
        value: dm[0],
        reason: `"${dm[0]}" lists the larger number first, so the range cannot be read safely.`,
        reasonCode: 'QUANTITY_RANGE_REVERSED',
        refs: [{ revision, start: absStart, end: absEnd }],
        clauseSpan,
        category: 'scope',
        questionTemplate: `How many ${unit} do you want? "${dm[0]}" could not be read as a range.`,
        sourceOrder: absStart,
      });
      continue;
    }
    const rangeText = dm[0];
    dashRangeSpans.add(absStart, absEnd);
    matchedQuantitySpan = { start: absStart, end: absEnd };
    const isPages = unit.startsWith('page');
    if (isPages) isSiteRequest = true;
    emit({
      topic: { field: isPages ? 'page_count' : 'quantity', subject: isPages ? 'site' : unit, phase: phaseLabel },
      kind: 'confirmed',
      scope: 'included',
      value: clause.phase === 'phase_two' ? `Phase two: ${rangeText}` : rangeText,
      reason: `Range preserved (${lo}–${hi} ${unit}); never reduced to a fixed count.`,
      reasonCode: 'QUANTITY_RANGE',
      explanation: `Preserves the range "${rangeText}" without committing to the upper bound.`,
      refs: [{ revision, start: absStart, end: absEnd }],
      category: 'scope',
      sourceOrder: absStart,
    });
  }

  for (let i = 0; i < tokens.length; i++) {
    const t0 = tokens[i];
    if (!t0) continue;
    if (dashRangeSpans.overlaps(t0.start, t0.end)) continue;

    // Written numbers the parser does not read ("thirty pages", "twenty five pages") stay visible for clarification
    // instead of being dropped or read as only their last word.
    if (isUnsupportedNumberWord(t0.norm, tokens[i + 1]?.norm)) {
      const compound = t0.norm === 'twenty';
      const unitTok = tokens[compound ? i + 2 : i + 1];
      if (unitTok && unitSet.has(unitTok.norm)) {
        emit(unsupportedQuantity(clause, t0.start, unitTok.end, unitTok.norm, phaseLabel, revision, clauseSpan));
        i += compound ? 2 : 1;
        continue;
      }
    }

    // Range: "<num> to <num> <unit>"
    const n1 = parseNum(t0);
    const tTo = tokens[i + 1];
    const t2 = tokens[i + 2];
    const tUnit = tokens[i + 3];
    if (n1 !== null && tTo && (tTo.norm === 'to' || tTo.raw === '-') && t2 && tUnit && unitSet.has(tUnit.norm)) {
      const n2 = parseNum(t2);
      if (n2 !== null) {
        const rangeText = sliceRange(clause, t0.start, tUnit.end);
        matchedQuantitySpan = { start: t0.start, end: tUnit.end };
        const isPages = tUnit.norm.startsWith('page');
        if (isPages) isSiteRequest = true;
        emit({
          topic: {
            field: isPages ? 'page_count' : 'quantity',
            subject: isPages ? 'site' : tUnit.norm,
            phase: phaseLabel,
          },
          kind: 'confirmed',
          scope: 'included',
          value: clause.phase === 'phase_two' ? `Phase two: ${rangeText}` : rangeText,
          reason: `Range preserved (${n1}–${n2} ${tUnit.norm}); never reduced to a fixed count.`,
          reasonCode: 'QUANTITY_RANGE',
          explanation: `Preserves the range "${rangeText}" without committing to the upper bound.`,
          refs: [{ revision, start: t0.start, end: tUnit.end }],
          category: 'scope',
          sourceOrder: t0.start,
        });
        i += 3;
        continue;
      }
    }

    // Ceiling: "up to <num> <unit>"
    if (t0.norm === 'up' && tokens[i + 1]?.norm === 'to' && tokens[i + 2] && tokens[i + 3]) {
      const tn = tokens[i + 2]!;
      const tu = tokens[i + 3]!;
      if (parseNum(tn) !== null && unitSet.has(tu.norm)) {
        const ceilText = sliceRange(clause, t0.start, tu.end);
        matchedQuantitySpan = { start: t0.start, end: tu.end };
        const isPages = tu.norm.startsWith('page');
        if (isPages) isSiteRequest = true;
        emit({
          topic: {
            field: isPages ? 'page_count' : 'quantity',
            subject: isPages ? 'site' : tu.norm,
            phase: phaseLabel,
          },
          kind: 'confirmed',
          scope: 'included',
          value: clause.phase === 'phase_two' ? `Phase two: ${ceilText}` : ceilText,
          reason: `Maximum ceiling preserved ("${ceilText}"); not an exact commitment.`,
          reasonCode: 'QUANTITY_CEILING',
          explanation: `Upper bound preserved as "${ceilText}".`,
          refs: [{ revision, start: t0.start, end: tu.end }],
          category: 'scope',
          sourceOrder: t0.start,
        });
        i += 3;
        continue;
      }
    }

    // Single count + unit: "three pages", "five pages", "one SVG logo"
    // The tokenizer reads a written-number compound such as "three-page" as one word token. "one-page" stays with the
    // single-page deliverable rule.
    const hyphenated = HYPHEN_COUNT_RE.exec(t0.norm);
    const hyphenCount = hyphenated ? parseNumberText(hyphenated[1]!) : null;
    const tNext: Token | undefined =
      hyphenCount !== null && hyphenCount > 1 && hyphenated && unitSet.has(hyphenated[2]!) ? t0 : tokens[i + 1];
    const count = hyphenCount !== null && tNext === t0 ? hyphenCount : n1;
    const unitNorm = tNext === t0 && hyphenated ? hyphenated[2]! : tNext?.norm;
    if (count !== null && tNext && unitNorm !== undefined && unitSet.has(unitNorm)) {
      const countText = sliceRange(clause, t0.start, tNext.end);
      matchedQuantitySpan = { start: t0.start, end: tNext.end };
      const isPages = unitNorm.startsWith('page');
      if (isPages) {
        isSiteRequest = true;
        if (count === 1) isSinglePage = true;
        if (clause.phase !== 'phase_two' && count > 1) {
          const names = extractPageNames(clause.text.slice(tNext.end - clause.start));
          if (names) pageList = { stated: count, names };
        }
        const refStart = clause.phase === 'phase_two' ? clause.start : t0.start;
        const refEnd = clause.phase === 'phase_two' ? clause.end : tNext.end;
        const val = clause.phase === 'phase_two' ? `Phase two expands to ${countText}` : `${countText} (${phaseLabel})`;
        emit({
          topic: { field: 'page_count', subject: 'site', phase: phaseLabel },
          kind: 'confirmed',
          scope: 'included',
          value: val,
          reason: `Page count bound to ${phaseLabel === 'phase_two' ? 'phase two' : 'launch'} scope.`,
          reasonCode: 'PAGE_COUNT',
          explanation: `Scoped to ${phaseLabel === 'phase_two' ? 'phase two' : 'launch'} so separate phases never merge or sum.`,
          refs: [{ revision, start: refStart, end: refEnd }],
          category: 'scope',
          sourceOrder: refStart,
        });
      }
    }
  }

  // 4. Primary deliverables (one-page site, landing page, portfolio site, menu page, logo, brochure, SVG/PNG files)
  const deliverablePatterns: Array<{ re: RegExp; subject: string; label: string; isSite?: boolean; single?: boolean; nonSite?: boolean }> = [
    // Profile-specific aliases ("online store", "annual report") come first so they win over generic words.
    ...sets.deliverableAliasPatterns.map((a) => ({
      re: a.re,
      subject: a.subject,
      label: a.label,
      ...(a.site ? { isSite: true } : { nonSite: true }),
    })),
    { re: /\bone[- ]page\s+(?:web)?site\b/gi, subject: 'site', label: 'one-page site', isSite: true, single: true },
    { re: /\bsingle[- ]page\s+(?:web)?site\b/gi, subject: 'site', label: 'single-page site', isSite: true, single: true },
    { re: /\blanding\s+page\b/gi, subject: 'site', label: 'landing page', isSite: true, single: true },
    { re: /\bportfolio\s+site\b/gi, subject: 'site', label: 'portfolio site', isSite: true },
    { re: /\bmenu\s+page\b/gi, subject: 'menu_page', label: 'menu page', isSite: true },
    { re: /\bfaq\s+page\b/gi, subject: 'faq_page', label: 'FAQ page', isSite: true },
    { re: /\bwebsite\b/gi, subject: 'site', label: 'website', isSite: true },
    { re: /\bsite\b/gi, subject: 'site', label: 'site', isSite: true },
    { re: /\bone\s+svg\s+logo\b/gi, subject: 'logo', label: 'one SVG logo', nonSite: true },
    { re: /\blogo\b/gi, subject: 'logo', label: 'logo', nonSite: true },
    { re: /\bbrochure\b/gi, subject: 'brochure', label: 'brochure', nonSite: true },
    { re: /\bposter\b/gi, subject: 'poster', label: 'poster', nonSite: true },
    { re: /\bflyer\b/gi, subject: 'flyer', label: 'flyer', nonSite: true },
    { re: /\bsvg\b/gi, subject: 'format_svg', label: 'SVG file', nonSite: true },
    { re: /\bpng\b/gi, subject: 'format_png', label: 'PNG file', nonSite: true },
  ];

  // Assets the client supplies or already has ("We will provide the logo and photos", "We already have a logo")
  // are dependencies, not work to create, so they never become deliverables (P1-2).
  const { assetIndex, possessionIndex, absentIndex, ownedIndex } = getClauseSpans(clause, profile);
  const usedDeliverableRanges = new IntervalSet();
  const includesOwned = INCLUDE_OWNED_RE.test(clause.text);
  for (const pat of deliverablePatterns) {
    pat.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pat.re.exec(clause.text)) !== null) {
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (usedDeliverableRanges.overlaps(start, end)) continue;
      if (pat.nonSite && assetIndex.overlaps(start, end)) continue;
      // "We already have a website": existing state, not a requested deliverable (F3).
      if (possessionIndex.overlaps(start, end)) continue;
      // Avoid emitting "site" deliverable inside a page_count phrase like "Build a site with 3 to 5 pages" only if overlapping count
      if (matchedQuantitySpan && start >= matchedQuantitySpan.start && end <= matchedQuantitySpan.end) continue;
      // Avoid emitting "logo" twice when "one SVG logo" matched
      usedDeliverableRanges.add(start, end);
      if (pat.isSite) isSiteRequest = true;
      if (pat.single) isSinglePage = true;
      if (pat.nonSite) isNonSiteRequest = true;
      if (pat.subject === 'menu_page') hasMenu = true;

      // Avoid emitting "site" deliverable when a sentence says "Launch the site on 29 February" without request verb?
      // Still useful as confirmed deliverable reference for BR-13!
      emit({
        topic: {
          field: 'deliverable',
          subject: pat.subject,
          phase: phaseLabel,
        },
        kind: 'confirmed',
        scope: 'included',
        value: m[0],
        reason: `Deliverable phrase identified in clause.`,
        reasonCode: 'DELIVERABLE_MATCH',
        explanation: `Exact quote "${m[0]}" names a deliverable in ${phaseLabel === 'phase_two' ? 'phase two' : 'launch'} scope.`,
        refs: [{ revision, start, end }],
        category: 'scope',
        sourceOrder: start,
      });
    }
  }

  // 5. Known features (menu, map, booking form, contact form, etc.) — pre-compiled longest match first
  const usedFeatureRanges = new IntervalSet();
  for (const { canonical, re } of sets.knownFeatureRegexes) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(clause.text)) !== null) {
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (usedFeatureRanges.overlaps(start, end)) continue;
      if (usedDeliverableRanges.overlaps(start, end)) continue;
      // "We don't have a blog": the client lacks it, which is not a request for it.
      if (absentIndex.overlaps(start, end)) continue;
      usedFeatureRanges.add(start, end);

      // "We have a logo and a menu": the menu exists already. It becomes a feature only with its own inclusion wording
      // ("... and want it displayed"); otherwise the reviewer is asked whether it should appear.
      if (!includesOwned && ownedIndex.overlaps(start, end)) {
        emit({
          topic: { field: 'feature', subject: canonical, phase: phaseLabel },
          kind: 'unclear',
          value: canonical,
          reason: `The client already has the ${canonical}. It is not added as new work unless it should appear on the site.`,
          reasonCode: EXISTING_ASSET_ASK,
          refs: [{ revision, start, end }],
          clauseSpan,
          category: 'scope',
          questionTemplate: `You said you already have the ${canonical}. Should it appear on the new site?`,
          sourceOrder: start,
        });
        continue;
      }

      if (canonical === 'menu') hasMenu = true;

      emit({
        topic: {
          field: 'feature',
          subject: canonical,
          phase: phaseLabel,
        },
        kind: 'confirmed',
        scope: 'included',
        value: canonical,
        reason: clause.idiomNotOnly
          ? 'Recognised "not only … but also …" idiom; kept included rather than excluded.'
          : 'Named feature extracted from request clause.',
        reasonCode: clause.idiomNotOnly ? 'IDIOM_NOT_ONLY_INCLUDED' : 'FEATURE_MATCH',
        explanation: clause.idiomNotOnly
          ? `Kept "${canonical}" included because of the "not only … but also" idiom — please verify.`
          : `Exact quote "${m[0]}" names a requested feature.`,
        refs: [{ revision, start, end }],
        clauseSpan,
        category: 'scope',
        sourceOrder: start,
      });
    }
  }

  // 6. Conservative verb/object rule: "Create a wedding invitation suite" names something to make that no pattern knows.
  // The object is anchored to the real words and kept for review, never treated as a recognised deliverable.
  if (!candidates.some((c) => NAMED_SCOPE_FIELDS.has(c.topic.field)) && !clause.inquiry) {
    const obj = findUnfamiliarObject(clause);
    if (obj && !assetIndex.overlaps(obj.start, obj.end) && !possessionIndex.overlaps(obj.start, obj.end)) {
      const text = sliceRange(clause, obj.start, obj.end);
      emit({
        topic: { field: 'deliverable', subject: normalizeToken(text).replace(/\s+/g, '_'), phase: phaseLabel },
        kind: 'unclear',
        value: text,
        reason: `"${text}" looks like something to produce, but it is not a deliverable type this profile recognises.`,
        reasonCode: 'DELIVERABLE_UNFAMILIAR',
        refs: [{ revision, start: obj.start, end: obj.end }],
        clauseSpan,
        category: 'scope',
        questionTemplate: `You asked for "${text}". Is that the main deliverable, and what should it include?`,
        sourceOrder: obj.start,
      });
    }
  }

  // Track assets mentioned for downstream gap checks (does NOT settle ownership!).
  if (/\bcopy\b/i.test(clause.text)) hasCopy = true;
  if (/\bphotos?\b/i.test(clause.text)) hasPhotos = true;

  return {
    candidates,
    isSinglePage,
    isSiteRequest,
    isNonSiteRequest,
    hasMenu,
    hasCopy,
    hasPhotos,
    ...(pageList ? { pageList } : {}),
  };
}

const NAMED_SCOPE_FIELDS: ReadonlySet<string> = new Set(['feature', 'deliverable', 'page_count']);
const OBJECT_VERBS = new Set(['build', 'create', 'design', 'make', 'develop', 'produce']);
const OBJECT_STOP_WORDS = new Set([
  'for', 'with', 'that', 'which', 'to', 'and', 'or', 'in', 'on', 'by', 'from', 'using', 'about', 'of', 'so', 'but',
  'as', 'at', 'before', 'after', 'when', 'if', 'where', 'because', 'like', 'into', 'than', 'then', 'please',
]);
const OBJECT_REJECT_FIRST = new Set(['lot', 'bit', 'change', 'changes', 'decision', 'difference', 'sense', 'note', 'start', 'few', 'little', 'list']);

function findUnfamiliarObject(clause: Clause): { start: number; end: number } | null {
  const re = /\b(build|create|design|make|develop|produce)\s+(?:an?|the|our|my|some)\s+((?:[A-Za-z][A-Za-z-]*)(?:\s+[A-Za-z][A-Za-z-]*){0,3})/i;
  const m = re.exec(clause.text);
  if (!m || !OBJECT_VERBS.has(m[1]!.toLowerCase())) return null;
  const words = m[2]!.split(/\s+/);
  const kept: string[] = [];
  for (const w of words) {
    if (OBJECT_STOP_WORDS.has(w.toLowerCase())) break;
    kept.push(w);
  }
  if (kept.length === 0 || OBJECT_REJECT_FIRST.has(kept[0]!.toLowerCase())) return null;
  const objectText = kept.join(' ');
  const offsetInMatch = m[0].length - m[2]!.length;
  const start = clause.start + m.index + offsetInMatch;
  return { start, end: start + objectText.length };
}

function unsupportedQuantity(
  clause: Clause,
  start: number,
  end: number,
  unit: string,
  phaseLabel: 'launch' | 'phase_two',
  revision: number,
  clauseSpan: { revision: number; start: number; end: number },
): CandidateFinding {
  const text = sliceRange(clause, start, end);
  const isPages = unit.startsWith('page');
  return {
    topic: { field: isPages ? 'page_count' : 'quantity', subject: isPages ? 'site' : unit, phase: phaseLabel },
    kind: 'unclear',
    value: text,
    reason: `"${text}" uses a written number the tool does not read, so the quantity is kept for clarification.`,
    reasonCode: 'QUANTITY_UNSUPPORTED',
    refs: [{ revision, start, end }],
    clauseSpan,
    category: 'scope',
    questionTemplate: `How many ${unit} do you need? "${text}" could not be read as a number. Please give it in digits.`,
    sourceOrder: start,
  };
}

function sliceRange(clause: Clause, absStart: number, absEnd: number): string {
  return clause.text.slice(absStart - clause.start, absEnd - clause.start);
}
