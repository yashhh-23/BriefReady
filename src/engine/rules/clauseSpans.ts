import { normalizeToken } from '../../domain/evidence';
import type { ReviewProfile } from '../../domain/types';
import { IntervalSet } from './intervals';
import { isNegatedPossession, type Clause } from './polarity';
import { getCompiledProfileSets } from './profileCache';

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
  const taken = new IntervalSet();
  for (const re of [POSSESSION_OBJECT_RE, ABSENT_OBJECT_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const start = offset + m.index;
      const end = start + m[0].length;
      if (taken.overlaps(start, end)) continue;
      taken.add(start, end);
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


export interface AssetObjectSpan {
  start: number;
  end: number;
  /** Start of the whole statement ('We will provide ...'), used as evidence start. */
  headStart: number;
  asset: string;
  actor: 'Client' | 'Builder' | 'Existing';
  verb: string;
}

/**
 * Find asset objects named by an ownership verb ("We will provide the logo and photos") or by an
 * existing-asset statement ("We already have a logo"). Coordinated objects ("logo and photos", "logo, photos and copy")
 * under one verb are all returned. These spans are dependencies, not work to create, so deliverable matching skips them.
 * Patterns come from the compiled profile cache; sticky regexes read the text in place instead of slicing it.
 */
export function findAssetObjectSpans(text: string, offset: number, profile: ReviewProfile): AssetObjectSpan[] {
  const dict = profile.dictionaries;
  const { assetObjectPatterns: pats } = getCompiledProfileSets(profile);
  const spans: AssetObjectSpan[] = [];

  const collect = (headRe: RegExp, kind: (m: RegExpExecArray) => { actor: AssetObjectSpan['actor']; verb: string }) => {
    headRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = headRe.exec(text)) !== null) {
      const { actor, verb } = kind(m);
      let pos = m.index + m[0].length;
      pats.firstRe.lastIndex = pos;
      let cur = pats.firstRe.exec(text);
      while (cur) {
        const matchedText = cur[0];
        const rawAsset = normalizeToken(cur[1]!);
        const objStart = pos + matchedText.toLowerCase().lastIndexOf(cur[1]!.toLowerCase());
        spans.push({
          start: offset + objStart,
          end: offset + pos + matchedText.length,
          headStart: offset + m.index,
          asset: dict.assetTerms[rawAsset] ?? rawAsset,
          actor,
          verb,
        });
        pos += matchedText.length;
        pats.itemRe.lastIndex = pos;
        cur = pats.itemRe.exec(text);
        if (cur && cur[0].length === 0) break;
      }
      // Stateful head regex: the item regexes are separate objects, so its lastIndex is untouched.
    }
  };

  collect(pats.actorRe, (m) => ({
    actor: normalizeToken(m[1]!).startsWith('you') ? 'Builder' : 'Client',
    verb: normalizeToken(m[2]!),
  }));
  collect(pats.existingRe, () => ({ actor: 'Existing', verb: 'have' }));
  return spans;
}

/** Possession and asset-object spans of one clause, found once and shared by scope, ownership and the analyzer. */
export interface ClauseSpans {
  assets: AssetObjectSpan[];
  owned: AssetObjectSpan[];
  possession: PossessionSpan[];
  /** Objects the client says they lack ("we don't have a website"). */
  absentObjects: string[];
  assetIndex: IntervalSet;
  ownedIndex: IntervalSet;
  possessionIndex: IntervalSet;
  absentIndex: IntervalSet;
}

const clauseSpanCache = new WeakMap<Clause, { profile: ReviewProfile; spans: ClauseSpans }>();

/**
 * Memoized per clause object (and profile), so one analysis pass extracts these spans once per clause.
 * Keyed weakly by the clause itself: nothing outlives the analysis and no client text is retained.
 */
export function getClauseSpans(clause: Clause, profile: ReviewProfile): ClauseSpans {
  const hit = clauseSpanCache.get(clause);
  if (hit && hit.profile === profile) return hit.spans;
  const assets = findAssetObjectSpans(clause.text, clause.start, profile);
  const owned = assets.filter((a) => a.actor === 'Existing');
  const possession = findPossessionSpans(clause.text, clause.start);
  const absent = possession.filter((p) => p.absent);
  const spans: ClauseSpans = {
    assets,
    owned,
    possession,
    absentObjects: absent.map((p) => p.object),
    assetIndex: IntervalSet.from(assets),
    ownedIndex: IntervalSet.from(owned),
    possessionIndex: IntervalSet.from(possession),
    absentIndex: IntervalSet.from(absent),
  };
  clauseSpanCache.set(clause, { profile, spans });
  return spans;
}
