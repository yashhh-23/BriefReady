import { normalizeToken } from '../../domain/evidence';
import type { CandidateFinding, ReviewProfile } from '../../domain/types';
import type { Clause } from './polarity';

const ACTOR_ASSET_RE =
  /\b(we(?:\s*['\u2019\u2018]\s*ll|\s+will)?|i(?:\s*['\u2019\u2018]\s*ll|\s+will)?|you(?:\s*['\u2019\u2018]\s*ll|\s+will)?|the\s+client\s+will)\s+(send|supply|provide|create|deliver|write|shoot|prepare|build|design)\s+(?:the\s+|our\s+|my\s+|your\s+)?(final\s+artwork|brand\s+assets|illustrations?|photos?|images?|menu|prices|copy|text|content|artwork|logo|videos?|fonts?)\b/gi;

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
): CandidateFinding[] {
  const candidates: CandidateFinding[] = [];
  if (skipUntrusted || clause.polarity === 'excluded') return candidates;

  const dict = profile.dictionaries;
  const norm = normalizeToken(clause.text);

  // Forwarded speaker attribution — never merge across speakers or auto-confirm.
  if (clause.speakerPrefix) {
    const assetKeys = Object.keys(dict.assetTerms).sort((a, b) => b.length - a.length);
    let asset = 'asset';
    for (const ak of assetKeys) {
      if (norm.includes(normalizeToken(ak))) {
        asset = dict.assetTerms[ak] ?? ak;
        break;
      }
    }
    candidates.push({
      topic: { field: 'ownership', subject: asset, phase: 'launch' },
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
  if (dict.acceptanceTerms.some((t) => norm.includes(normalizeToken(t)))) {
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

  // Direct responsibility statement: actor + action + asset
  ACTOR_ASSET_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ACTOR_ASSET_RE.exec(clause.text)) !== null) {
    const rawActor = normalizeToken(m[1]!);
    const verb = normalizeToken(m[2]!);
    const rawAsset = normalizeToken(m[3]!);
    const canonicalAsset = dict.assetTerms[rawAsset] ?? rawAsset;
    const isBuilder = rawActor.startsWith('you');
    const actorLabel = isBuilder ? 'Builder' : 'Client';
    const actionLabel = verb === 'create' ? 'creates' : verb === 'build' ? 'builds' : verb === 'design' ? 'designs' : 'supplies';

    const start = clause.start + m.index;
    const end = start + m[0].length;

    candidates.push({
      topic: { field: 'ownership', subject: canonicalAsset, phase: 'launch' },
      kind: 'confirmed',
      scope: 'included',
      value: `${actorLabel} ${actionLabel} ${canonicalAsset}`,
      reason: `Direct responsibility binding: "${actorLabel}" owns "${canonicalAsset}".`,
      reasonCode: 'ACTOR_ASSET_OWNERSHIP',
      explanation: `Bound strictly to "${canonicalAsset}" — does not assign ownership of other assets.`,
      refs: [{ revision, start, end }],
      category: 'dependencies',
      sourceOrder: start,
    });
  }

  return candidates;
}
