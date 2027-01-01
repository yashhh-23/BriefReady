import { normalizeToken } from '../../domain/evidence';
import type { ReviewProfile } from '../../domain/types';

const ACTOR_RE_SRC =
  String.raw`(we(?:\s*['\u2019\u2018]\s*ll|\s+will)?|i(?:\s*['\u2019\u2018]\s*ll|\s+will)?|you(?:\s*['\u2019\u2018]\s*ll|\s+will)?|the\s+client\s+will)\s+(send|supply|provide|create|deliver|write|shoot|prepare|build|design|edit|retouch)\s+`;
// "We already have a logo", "We've got the photos", "Our logo is ready": the asset exists, nobody has to make it.
const EXISTING_RE_SRC =
  String.raw`\b(?:we|i)(?:\s*['\u2019\u2018]\s*ve|\s+have|\s+already\s+have|\s+got|\s+own)(?:\s+already)?(?:\s+got)?\s+`;
const DETERMINER_SRC = String.raw`(?:the\s+|our\s+|my\s+|your\s+|an?\s+|some\s+|all\s+(?:the\s+|our\s+)?|existing\s+)*`;

/** Regexes for asset objects named by an ownership verb or an existing-asset statement. Stateful ones are reset before use. */
export interface AssetObjectPatterns {
  /** Global; reset lastIndex before each scan. */
  actorRe: RegExp;
  /** Global; reset lastIndex before each scan. */
  existingRe: RegExp;
  /** Sticky: an item at lastIndex, optionally after a list connector. */
  itemRe: RegExp;
  /** Sticky: the first item at lastIndex. */
  firstRe: RegExp;
}

export interface CompiledProfileSets {
  contrastSet: Set<string>;
  exclusionSet: Set<string>;
  conditionalSet: Set<string>;
  uncertainSet: Set<string>;
  vagueSet: Set<string>;
  /** Normalized request verbs ("build", "need"); used to decide whether a weak cue like "with" follows a request. */
  requestVerbSet: Set<string>;
  unitSet: Set<string>;
  relativeTimeTermsSorted: string[];
  flexibleTimeNorms: string[];
  singlePageNorms: string[];
  siteIndicatorNorms: string[];
  nonSiteIndicatorRegexes: Array<{ term: string; re: RegExp }>;
  knownFeatureKeysSorted: string[];
  knownFeatureRegexes: Array<{ key: string; canonical: string; re: RegExp }>;
  /** Same keys as knownFeatureKeysSorted, with stateless (non-global) case-insensitive tests and the normalized key. */
  knownFeatureTests: Array<{ key: string; canonical: string; norm: string; re: RegExp }>;
  /** Asset keys (longest first) with a stateless word-boundary test against normalized text. */
  assetKeyTests: Array<{ key: string; re: RegExp }>;
  /** Relative timing terms (longest first); global, so reset lastIndex before each scan. */
  relativeTimeRegexes: RegExp[];
  assetObjectPatterns: AssetObjectPatterns;
  deliverableAliasPatterns: Array<{ re: RegExp; subject: string; label: string; site: boolean }>;
  assetKeysSorted: string[];
  phaseTwoNorms: string[];
  acceptanceNorms: string[];
  nonEnglishSet: Set<string>;
  promptInjectionNorms: string[];
  speakerLabelSet: Set<string>;
}

/** Keyed by profile object identity, so a modified clone with the same id and version is never served stale tables. */
const cache = new WeakMap<ReviewProfile, CompiledProfileSets>();

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile immutable sorted phrase tables and Sets once per profile object.
 * Profiles are treated as immutable once analysed; change a profile by creating a new object, not by mutating one.
 * Eliminates repeated O(d log d) sorting and regex construction inside every clause.
 */
export function getCompiledProfileSets(profile: ReviewProfile): CompiledProfileSets {
  const cached = cache.get(profile);
  if (cached) return cached;

  const d = profile.dictionaries;
  const knownFeatureKeysSorted = Object.keys(d.knownFeatures).sort((a, b) => b.length - a.length);
  const assetKeysSorted = Object.keys(d.assetTerms).sort((a, b) => b.length - a.length);
  const assetList = Array.from(
    new Set(
      Object.keys(d.assetTerms)
        .concat(['final artwork', 'brand assets', 'images'])
        .sort((a, b) => b.length - a.length)
        .map((k) => escapeRegExp(k).replace(/\s+/g, '\\s+')),
    ),
  ).join('|');
  const assetItem = String.raw`${DETERMINER_SRC}(${assetList})(?![A-Za-z0-9])`;
  const compiled: CompiledProfileSets = {
    contrastSet: new Set(d.contrastTerms.map(normalizeToken)),
    exclusionSet: new Set(d.exclusionTerms.map(normalizeToken)),
    conditionalSet: new Set(d.conditionalTerms.map(normalizeToken)),
    uncertainSet: new Set(d.uncertainTerms.map(normalizeToken)),
    vagueSet: new Set(d.vagueAdjectives.map(normalizeToken)),
    requestVerbSet: new Set(d.requestVerbs.map(normalizeToken)),
    unitSet: new Set(d.units.map(normalizeToken)),
    relativeTimeTermsSorted: [...d.relativeTimeTerms].sort((a, b) => b.length - a.length),
    flexibleTimeNorms: d.flexibleTimeTerms.map(normalizeToken),
    singlePageNorms: d.singlePageTerms.map(normalizeToken),
    siteIndicatorNorms: d.siteIndicatorTerms.map(normalizeToken),
    nonSiteIndicatorRegexes: d.nonSiteIndicatorTerms.map((term) => ({
      term,
      re: new RegExp(`\\b${escapeRegExp(normalizeToken(term))}\\b`),
    })),
    knownFeatureKeysSorted,
    knownFeatureRegexes: knownFeatureKeysSorted.map((fk) => ({
      key: fk,
      canonical: d.knownFeatures[fk] ?? fk,
      re: new RegExp(`\\b${escapeRegExp(fk)}\\b`, 'gi'),
    })),
    knownFeatureTests: knownFeatureKeysSorted.map((fk) => ({
      key: fk,
      canonical: d.knownFeatures[fk] ?? fk,
      norm: normalizeToken(fk),
      re: new RegExp(`\\b${escapeRegExp(fk)}\\b`, 'i'),
    })),
    assetKeyTests: assetKeysSorted.map((key) => ({ key, re: new RegExp(`\\b${escapeRegExp(normalizeToken(key))}\\b`) })),
    relativeTimeRegexes: [...d.relativeTimeTerms]
      .sort((a, b) => b.length - a.length)
      .map((term) => new RegExp(`\\b${escapeRegExp(term)}\\b`, 'gi')),
    assetObjectPatterns: {
      actorRe: new RegExp(ACTOR_RE_SRC, 'gi'),
      existingRe: new RegExp(EXISTING_RE_SRC, 'gi'),
      itemRe: new RegExp(String.raw`\s*(?:,\s*(?:and\s+)?|\band\b\s*|&\s*)?${assetItem}`, 'iy'),
      firstRe: new RegExp(assetItem, 'iy'),
    },
    deliverableAliasPatterns: Object.keys(d.deliverableAliases)
      .sort((a, b) => b.length - a.length)
      .map((alias) => {
        const entry = d.deliverableAliases[alias]!;
        const words = normalizeToken(alias).split(/\s+/).map(escapeRegExp).join('\\s+');
        return { re: new RegExp(`\\b${words}\\b`, 'gi'), subject: entry.subject, label: alias, site: entry.site };
      }),
    assetKeysSorted,
    phaseTwoNorms: d.phaseTwoTerms.map(normalizeToken),
    acceptanceNorms: d.acceptanceTerms.map(normalizeToken),
    nonEnglishSet: new Set(d.nonEnglishHints.map(normalizeToken)),
    promptInjectionNorms: d.promptInjectionHints.map(normalizeToken),
    speakerLabelSet: new Set(d.speakerLabels.map(normalizeToken)),
  };

  cache.set(profile, compiled);
  return compiled;
}
