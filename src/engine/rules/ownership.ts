import { normalizeToken } from '../../domain/evidence';
import type { CandidateFinding, ReviewProfile } from '../../domain/types';
import { topicPhaseOf } from '../../domain/phase';
import { getClauseSpans } from './clauseSpans';
import type { Clause } from './polarity';
import { getCompiledProfileSets } from './profileCache';

export { findAssetObjectSpans, type AssetObjectSpan } from './clauseSpans';

/**
 * Extract responsibility bindings (actor + action + asset) and explicit acceptance criteria.
 * Speaker-prefixed lines (e.g. "Client: I will send..." / "Agency: I will send...") are flagged
 * unclear so conflicting forwarded voices are never silently merged.
 */
export function extractOwnershipCandidates(
  clause: Clause,
  profile: ReviewProfile,
  revision: number,
  skipUntrusted: boolean,
  /** Stop after this many candidates; the caller discards anything beyond its budget. */
  maxCandidates = Number.POSITIVE_INFINITY,
): CandidateFinding[] {
  const candidates: CandidateFinding[] = [];
  if (skipUntrusted || clause.polarity === 'excluded') return candidates;

  const dict = profile.dictionaries;
  const sets = getCompiledProfileSets(profile);
  const norm = normalizeToken(clause.text);

  // Forwarded speaker attribution — never merge across speakers or auto-confirm.
  if (clause.speakerPrefix) {
    let asset = 'asset';
    for (const ak of sets.assetKeysSorted) {
      if (norm.includes(normalizeToken(ak))) {
        asset = dict.assetTerms[ak] ?? ak;
        break;
      }
    }
    candidates.push({
      topic: { field: 'ownership', subject: asset, phase: topicPhaseOf(clause.phase) },
      kind: 'unclear',
      value: clause.text,
      reason: `Forwarded speaker label "${clause.speakerPrefix}:" detected. Confirm who owns "${asset}" before approving.`,
      reasonCode: 'SPEAKER_AMBIGUITY',
      refs: [{ revision, start: clause.start, end: clause.end }],
      category: 'dependencies',
      questionTemplate: `Who will supply the ${asset} — the client or the agency?`,
      sourceOrder: clause.start,
    });
    return candidates;
  }

  // Acceptance criteria statement (e.g. "I will approve when the SVG matches my artwork")
  if (sets.acceptanceNorms.some((t) => norm.includes(t))) {
    candidates.push({
      topic: { field: 'acceptance', subject: 'project', phase: 'launch' },
      kind: 'confirmed',
      scope: 'included',
      value: clause.text,
      reason: 'Explicit acceptance or approval condition stated.',
      reasonCode: 'ACCEPTANCE_CRITERIA',
      explanation: `Defines how the client will approve the final deliverable.`,
      refs: [{ revision, start: clause.start, end: clause.end }],
      category: 'acceptance',
      sourceOrder: clause.start,
    });
  }

  // Direct responsibility or existing-asset statement: actor + action + coordinated assets
  for (const span of getClauseSpans(clause, profile).assets) {
    if (candidates.length >= maxCandidates) break;
    const canonicalAsset = span.asset;
    let value: string;
    let reasonCode: string;
    if (span.actor === 'Existing') {
      value = `Client already has ${canonicalAsset}`;
      reasonCode = 'EXISTING_ASSET';
    } else {
      const verb = span.verb;
      const actionLabel =
        verb === 'create'
          ? 'creates'
          : verb === 'build'
            ? 'builds'
            : verb === 'design'
              ? 'designs'
              : verb === 'edit' || verb === 'retouch'
                ? 'edits'
                : 'supplies';
      value = `${span.actor} ${actionLabel} ${canonicalAsset}`;
      reasonCode = 'ACTOR_ASSET_OWNERSHIP';
    }

    candidates.push({
      topic: { field: 'ownership', subject: canonicalAsset, phase: topicPhaseOf(clause.phase) },
      kind: 'confirmed',
      scope: 'included',
      value,
      reason:
        span.actor === 'Existing'
          ? `The client already has "${canonicalAsset}"; it is a supplied dependency, not work to create.`
          : `Direct responsibility binding: "${span.actor}" owns "${canonicalAsset}".`,
      reasonCode,
      explanation: `Bound strictly to "${canonicalAsset}" — does not assign ownership of other assets.`,
      refs: [{ revision, start: span.headStart, end: span.end }],
      category: 'dependencies',
      sourceOrder: span.headStart,
    });
  }

  return candidates;
}
