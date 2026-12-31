import { normalizeToken } from '../../domain/evidence';
import type { ReviewProfile } from '../../domain/types';

export interface CompiledProfileSets {
  contrastSet: Set<string>;
  exclusionSet: Set<string>;
  conditionalSet: Set<string>;
  uncertainSet: Set<string>;
  vagueSet: Set<string>;
  unitSet: Set<string>;
  relativeTimeTermsSorted: string[];
  flexibleTimeNorms: string[];
  singlePageNorms: string[];
  siteIndicatorNorms: string[];
  nonSiteIndicatorRegexes: Array<{ term: string; re: RegExp }>;
  knownFeatureKeysSorted: string[];
  knownFeatureRegexes: Array<{ key: string; canonical: string; re: RegExp }>;
  assetKeysSorted: string[];
  phaseTwoNorms: string[];
  acceptanceNorms: string[];
  nonEnglishSet: Set<string>;
  promptInjectionNorms: string[];
  speakerLabelSet: Set<string>;
}

const cache = new Map<string, CompiledProfileSets>();

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile immutable sorted phrase tables and Sets once per validated profile (id + version).
 * Eliminates repeated O(d log d) sorting and regex construction inside every clause.
 */
export function getCompiledProfileSets(profile: ReviewProfile): CompiledProfileSets {
  const key = `${profile.id}@${profile.version}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const d = profile.dictionaries;
  const knownFeatureKeysSorted = Object.keys(d.knownFeatures).sort((a, b) => b.length - a.length);
  const compiled: CompiledProfileSets = {
    contrastSet: new Set(d.contrastTerms.map(normalizeToken)),
    exclusionSet: new Set(d.exclusionTerms.map(normalizeToken)),
    conditionalSet: new Set(d.conditionalTerms.map(normalizeToken)),
    uncertainSet: new Set(d.uncertainTerms.map(normalizeToken)),
    vagueSet: new Set(d.vagueAdjectives.map(normalizeToken)),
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
    assetKeysSorted: Object.keys(d.assetTerms).sort((a, b) => b.length - a.length),
    phaseTwoNorms: d.phaseTwoTerms.map(normalizeToken),
    acceptanceNorms: d.acceptanceTerms.map(normalizeToken),
    nonEnglishSet: new Set(d.nonEnglishHints.map(normalizeToken)),
    promptInjectionNorms: d.promptInjectionHints.map(normalizeToken),
    speakerLabelSet: new Set(d.speakerLabels.map(normalizeToken)),
  };

  cache.set(key, compiled);
  return compiled;
}
