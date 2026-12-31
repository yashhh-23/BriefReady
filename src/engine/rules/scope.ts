import { normalizeToken } from '../../domain/evidence';
import { NUMBER_WORD_ALT, isUnsupportedNumberWord, parseNumberText } from '../../domain/quantities';
import type { CandidateFinding, ReviewProfile, Token } from '../../domain/types';
import { isNegatedPossession, type Clause } from './polarity';
import { findAssetObjectSpans } from './ownership';
import { getCompiledProfileSets } from './profileCache';

function parseNum(tok: Token): number | null {
  return parseNumberText(/^\d+$/.test(tok.raw) ? tok.raw : tok.norm);
}

const SITE_OBJECT =
  'one[- ]page\\s+(?:web)?site|single[- ]page\\s+(?:web)?site|landing\\s+page|portfolio\\s+site|website|site|brochure|poster|flyer';
const POSSESSION_PREFIX =
  "(?:(?:do\\s*n['\\u2019]?t|do\\s+not|don['\\u2019]t|dont|never)\\s+(?:currently\\s+|yet\\s+)?(?:have|own|got)|(?:already\\s+)?(?:have|own|got|['\\u2019]ve(?:\\s+got)?)(?:\\s+already)?|have\\s+no)";
const POSSESSION_DETERMINERS = '(?:an?\\s+|the\\s+|our\\s+|my\\s+|any\\s+|existing\\s+|current\\s+|proper\\s+)*';
const POSSESSION_OBJECT_RE = new RegExp(
  `\\b(?:we|i)\\s+${POSSESSION_PREFIX}\\s+${POSSESSION_DETERMINERS}(${SITE_OBJECT})\\b`,
  'gi',
);
/**
 * Negated possession of any object ("We don't have a blog", "we have no login"): up to three words,
 * ended by a conjunction or preposition so "We don't have a blog and need a site" keeps the request intact.
 */
const ABSENT_WORD = "(?!(?:and|or|but|so|to|for|because|yet|since|with|that|which|if|then|also|please|now|anymore)\\b)[a-z][a-z'-]*";
const ABSENT_OBJECT_RE = new RegExp(
  `\\b(?:we|i)\\s+(?:(?:do\\s*n['\\u2019]?t|do\\s+not|don['\\u2019]t|dont|never)\\s+(?:currently\\s+|yet\\s+)?(?:have|own|got)|have\\s+no)\\s+${POSSESSION_DETERMINERS}(${ABSENT_WORD}(?:\\s+${ABSENT_WORD}){0,2})`,
  'gi',
);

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

export interface PossessionSpan {
  start: number;
  end: number;
  /** Deliverable the client has or lacks ("website"). */
  object: string;
  /** True for "we don't have a website"; false for "we already have a website". */
  absent: boolean;
}

/**
 * Current-state statements about a deliverable ("We already have a website", "We don't have a website").
 * They explain the situation and are never a request for, or exclusion of, that deliverable (F3).
 */
export function findPossessionSpans(text: string, offset: number): PossessionSpan[] {
  const out: PossessionSpan[] = [];
  for (const re of [POSSESSION_OBJECT_RE, ABSENT_OBJECT_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const start = offset + m.index;
      const end = start + m[0].length;
      if (out.some((o) => start < o.end && end > o.start)) continue;
      out.push({
        start,
        end,
        object: normalizeToken(m[1]!).replace(/\s+/g, ' '),
        absent: isNegatedPossession(m[0]),
      });
    }
  }
  return out;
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
      candidates.push({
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
      candidates.push({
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
  const dashRangeSpans: Array<{ start: number; end: number }> = [];
  const numAlt = `\\d+|${NUMBER_WORD_ALT}`;
  const dashRangeRe = new RegExp(`(?<![\\d/-])(${numAlt})\\s*[-\u2010-\u2015\u2212]\\s*(${numAlt})\\s+([A-Za-z]+)`, 'gi');
  let dm: RegExpExecArray | null;
  while ((dm = dashRangeRe.exec(clause.text)) !== null) {
    const unit = normalizeToken(dm[3]!);
    if (!unitSet.has(unit)) continue;
    const absStart0 = clause.start + dm.index;
    if (isUnsupportedNumberWord(dm[1]!, dm[2]!) && /^[A-Za-z]+\s*[-\u2010-\u2015\u2212]\s*[A-Za-z]+/.test(dm[0])) {
      // "twenty-five pages" is one written number, not the range 20 to 5.
      dashRangeSpans.push({ start: absStart0, end: absStart0 + dm[0].length });
      candidates.push(unsupportedQuantity(clause, absStart0, absStart0 + dm[0].length, unit, phaseLabel, revision, clauseSpan));
      continue;
    }
    const lo = parseNumberText(normalizeToken(dm[1]!))!;
    const hi = parseNumberText(normalizeToken(dm[2]!))!;
    const absStart = clause.start + dm.index;
    const absEnd = absStart + dm[0].length;
    if (lo > hi) {
      dashRangeSpans.push({ start: absStart, end: absEnd });
      candidates.push({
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
    dashRangeSpans.push({ start: absStart, end: absEnd });
    matchedQuantitySpan = { start: absStart, end: absEnd };
    const isPages = unit.startsWith('page');
    if (isPages) isSiteRequest = true;
    candidates.push({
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
    if (overlapsAny(t0.start, t0.end, dashRangeSpans)) continue;

    // Written numbers the parser does not read ("thirty pages", "twenty five pages") stay visible for clarification
    // instead of being dropped or read as only their last word.
    if (isUnsupportedNumberWord(t0.norm, tokens[i + 1]?.norm)) {
      const compound = t0.norm === 'twenty';
      const unitTok = tokens[compound ? i + 2 : i + 1];
      if (unitTok && unitSet.has(unitTok.norm)) {
        candidates.push(unsupportedQuantity(clause, t0.start, unitTok.end, unitTok.norm, phaseLabel, revision, clauseSpan));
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
        candidates.push({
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
        candidates.push({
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
    const tNext = tokens[i + 1];
    if (n1 !== null && tNext && unitSet.has(tNext.norm)) {
      const countText = sliceRange(clause, t0.start, tNext.end);
      matchedQuantitySpan = { start: t0.start, end: tNext.end };
      const isPages = tNext.norm.startsWith('page');
      if (isPages) {
        isSiteRequest = true;
        if (n1 === 1) isSinglePage = true;
        if (clause.phase !== 'phase_two' && n1 !== null && n1 > 1) {
          const names = extractPageNames(clause.text.slice(tNext.end - clause.start));
          if (names) pageList = { stated: n1, names };
        }
        const refStart = clause.phase === 'phase_two' ? clause.start : t0.start;
        const refEnd = clause.phase === 'phase_two' ? clause.end : tNext.end;
        const val = clause.phase === 'phase_two' ? `Phase two expands to ${countText}` : `${countText} (${phaseLabel})`;
        candidates.push({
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
  const assetObjectSpans = findAssetObjectSpans(clause.text, clause.start, profile.dictionaries);
  const usedDeliverableRanges: Array<{ start: number; end: number }> = [];
  const possessionSpans = findPossessionSpans(clause.text, clause.start);
  // The same owned-object spans decide for deliverables and features: a thing the client already has is context, not work.
  const ownedSpans = assetObjectSpans.filter((a) => a.actor === 'Existing');
  const includesOwned = INCLUDE_OWNED_RE.test(clause.text);
  for (const pat of deliverablePatterns) {
    pat.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pat.re.exec(clause.text)) !== null) {
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (overlapsAny(start, end, usedDeliverableRanges)) continue;
      if (pat.nonSite && overlapsAny(start, end, assetObjectSpans)) continue;
      // "We already have a website": existing state, not a requested deliverable (F3).
      if (overlapsAny(start, end, possessionSpans)) continue;
      // Avoid emitting "site" deliverable inside a page_count phrase like "Build a site with 3 to 5 pages" only if overlapping count
      if (matchedQuantitySpan && start >= matchedQuantitySpan.start && end <= matchedQuantitySpan.end) continue;
      // Avoid emitting "logo" twice when "one SVG logo" matched
      usedDeliverableRanges.push({ start, end });
      if (pat.isSite) isSiteRequest = true;
      if (pat.single) isSinglePage = true;
      if (pat.nonSite) isNonSiteRequest = true;
      if (pat.subject === 'menu_page') hasMenu = true;

      // Avoid emitting "site" deliverable when a sentence says "Launch the site on 29 February" without request verb?
      // Still useful as confirmed deliverable reference for BR-13!
      candidates.push({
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
  const usedFeatureRanges: Array<{ start: number; end: number }> = [];
  for (const { canonical, re } of sets.knownFeatureRegexes) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(clause.text)) !== null) {
      const start = clause.start + m.index;
      const end = start + m[0].length;
      if (overlapsAny(start, end, usedFeatureRanges)) continue;
      if (overlapsAny(start, end, usedDeliverableRanges)) continue;
      // "We don't have a blog": the client lacks it, which is not a request for it.
      if (overlapsAny(start, end, possessionSpans.filter((p) => p.absent))) continue;
      usedFeatureRanges.push({ start, end });

      // "We have a logo and a menu": the menu exists already. It becomes a feature only with its own inclusion wording
      // ("... and want it displayed"); otherwise the reviewer is asked whether it should appear.
      if (!includesOwned && overlapsAny(start, end, ownedSpans)) {
        candidates.push({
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

      candidates.push({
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
  if (!candidates.some((c) => ['feature', 'deliverable', 'page_count'].includes(c.topic.field)) && !clause.inquiry) {
    const obj = findUnfamiliarObject(clause);
    if (obj && !overlapsAny(obj.start, obj.end, assetObjectSpans) && !overlapsAny(obj.start, obj.end, possessionSpans)) {
      const text = sliceRange(clause, obj.start, obj.end);
      candidates.push({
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

function overlapsAny(start: number, end: number, ranges: Array<{ start: number; end: number }>): boolean {
  return ranges.some((r) => start < r.end && end > r.start);
}
