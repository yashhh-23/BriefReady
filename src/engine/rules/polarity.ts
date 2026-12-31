import { normalizeToken } from '../../domain/evidence';
import type { CandidateFinding, ReviewProfile, SentenceSegment, Token } from '../../domain/types';
import { getCompiledProfileSets } from './profileCache';

export interface Clause {
  text: string;
  start: number;
  end: number;
  tokens: Token[];
  sentenceIndex: number;
  polarity: 'included' | 'excluded';
  conditional: boolean;
  uncertain: boolean;
  idiomNotOnly: boolean;
  phase: 'launch' | 'phase_two' | 'later';
  speakerPrefix?: string;
}

const CONTRACTION_NEGATIONS = new Set([
  "don't",
  "doesn't",
  "didn't",
  "won't",
  "wouldn't",
  "can't",
  "cannot",
  "shouldn't",
  "couldn't",
  "isn't",
  "aren't",
  "never",
]);

const AUX_NEGATION_PREV = new Set(['do', 'does', 'did', 'will', 'would', 'can', 'should', 'could', 'is', 'are', 'must', 'have']);

/**
 * Find the token index of a binding negative expression anywhere in the clause
 * (e.g. "For launch we absolutely do not want a map.", "We don't need a map.",
 * "No payments at launch", "Without login").
 * Returns -1 when no negation applies (or inside the "not only ... but also" idiom
 * or flexible timing phrases like "no rush").
 */
export function findNegationTokenIndex(
  group: Token[],
  exclusionSet: Set<string>,
  idiomNotOnly: boolean,
  hasFlexible: boolean,
): number {
  if (idiomNotOnly || hasFlexible) return -1;

  for (let i = 0; i < group.length; i++) {
    const t = group[i]!;
    if (CONTRACTION_NEGATIONS.has(t.norm)) return i;
    if (t.norm === 'not') {
      const prev = group[i - 1]?.norm;
      if (prev && AUX_NEGATION_PREV.has(prev)) return i - 1;
      return i;
    }
    if (t.norm === 'do' && group[i + 1]?.norm === 'not') return i;
    if (t.norm === 'will' && group[i + 1]?.norm === 'not') return i;
    if (t.norm === 'no' || t.norm === 'without' || t.norm === 'exclude' || t.norm === 'excluding' || t.norm === 'skip' || t.norm === 'omit' || t.norm === 'avoid') {
      return i;
    }
    if (i <= 2 && exclusionSet.has(t.norm)) {
      return i;
    }
  }
  return -1;
}

/**
 * Evaluate clause-level polarity, contrast splits, conditional/uncertain qualifiers,
 * "not only ... but also" idiom, phase boundaries, and forwarded speaker labels.
 */
export function splitIntoClauses(
  segment: SentenceSegment,
  tokens: Token[],
  sentenceIndex: number,
  profile: ReviewProfile,
  revision: number,
): {
  clauses: Clause[];
  candidates: CandidateFinding[];
  hasPromptInjection: boolean;
  nonEnglishHits: number;
  hasSpeakerLabel: boolean;
} {
  const dict = profile.dictionaries;
  const sets = getCompiledProfileSets(profile);
  const normText = normalizeToken(segment.text);

  // Detect prompt-injection / instruction-like text (treated strictly as untrusted content).
  const hasPromptInjection = sets.promptInjectionNorms.some((h) => normText.includes(h));

  // Detect non-English/mixed-language hints.
  let nonEnglishHits = 0;
  for (const tok of tokens) {
    if (sets.nonEnglishSet.has(tok.norm)) {
      nonEnglishHits++;
    }
  }

  // Detect forwarded speaker labels like "Client:" or "Agency:"
  const speakerMatch = /^\s*([A-Za-z][A-Za-z ]{1,18}):\s+/.exec(segment.text);
  let speakerPrefix: string | undefined;
  if (speakerMatch && speakerMatch[1]) {
    const labelNorm = normalizeToken(speakerMatch[1].trim());
    if (sets.speakerLabelSet.has(labelNorm)) {
      speakerPrefix = speakerMatch[1].trim();
    }
  }

  // Detect "not only ... but also ..." idiom so the first item is never excluded.
  const idiomNotOnly = /\bnot\s+only\b/.test(normText) && /\bbut\s+also\b/.test(normText);

  // Split tokens into clauses on contrast words (unless inside "not only ... but also") and semicolons.
  const rawClauseGroups: Token[][] = [];
  let current: Token[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const isContrast = sets.contrastSet.has(tok.norm);
    const isButAlso = tok.norm === 'but' && tokens[i + 1]?.norm === 'also';

    if (isContrast && !isButAlso && !idiomNotOnly && current.length > 0) {
      rawClauseGroups.push(current);
      current = [];
      continue;
    }
    if (tok.norm === ';' && current.length > 0) {
      rawClauseGroups.push(current);
      current = [];
      continue;
    }
    current.push(tok);
  }
  if (current.length > 0) {
    rawClauseGroups.push(current);
  }

  const clauses: Clause[] = [];
  const candidates: CandidateFinding[] = [];

  for (const group of rawClauseGroups) {
    const first = group[0];
    const last = group[group.length - 1];
    if (!first || !last) continue;

    const cStart = first.start;
    let cEnd = last.end;
    if (/^[.,;!?]$/.test(last.raw) && group.length > 1) {
      const prev = group[group.length - 2];
      if (prev) cEnd = prev.end;
    }

    const offsetBase = segment.start;
    const clauseText = segment.text.slice(cStart - offsetBase, cEnd - offsetBase);
    const clauseNorm = normalizeToken(clauseText);

    const hasFlexible = sets.flexibleTimeNorms.some((t) => clauseNorm.includes(t));
    const negIndex = findNegationTokenIndex(group, sets.exclusionSet, idiomNotOnly, hasFlexible);
    const hasExclusion = negIndex >= 0;

    // Conditional check (e.g. "if budget allows", "unless...")
    const conditional = group.some((t) => sets.conditionalSet.has(t.norm));

    // Uncertain / optional check (e.g. "maybe", "later", "might", "tbd")
    const uncertain = group.some((t) => sets.uncertainSet.has(t.norm));

    // Phase boundary check
    let phase: 'launch' | 'phase_two' | 'later' = 'launch';
    if (sets.phaseTwoNorms.some((t) => clauseNorm.includes(t))) {
      phase = 'phase_two';
    } else if (group.some((t) => t.norm === 'later')) {
      phase = 'later';
    }

    const clauseObj: Clause = {
      text: clauseText,
      start: cStart,
      end: cEnd,
      tokens: group,
      sentenceIndex,
      polarity: hasExclusion ? 'excluded' : 'included',
      conditional,
      uncertain,
      idiomNotOnly,
      phase,
      ...(speakerPrefix ? { speakerPrefix } : {}),
    };
    clauses.push(clauseObj);

    // Emit explicit exclusions directly as confirmed exclusions so they never become tasks.
    if (hasExclusion && !uncertain && !conditional && !speakerPrefix && !hasPromptInjection) {
      let subject = 'scope_item';
      const afterNegNorm = normalizeToken(
        group
          .slice(negIndex)
          .map((t) => t.raw)
          .join(' '),
      );
      for (const fk of sets.knownFeatureKeysSorted) {
        if (afterNegNorm.includes(normalizeToken(fk))) {
          subject = dict.knownFeatures[fk] ?? fk;
          break;
        }
      }
      if (subject === 'scope_item') {
        for (const fk of sets.knownFeatureKeysSorted) {
          if (clauseNorm.includes(normalizeToken(fk))) {
            subject = dict.knownFeatures[fk] ?? fk;
            break;
          }
        }
      }
      // Fallback: grab noun phrase right after negation verb/marker
      if (subject === 'scope_item') {
        const stopWords = new Set(['at', 'launch', 'in', 'a', 'an', 'the', 'any', 'do', 'not', 'want', 'need', 'include', 'have']);
        const rest = group
          .slice(negIndex + 1)
          .filter((t) => !/^[.,;!?]$/.test(t.raw) && !stopWords.has(t.norm))
          .map((t) => t.raw)
          .join(' ')
          .trim();
        if (rest) subject = normalizeToken(rest);
      }

      candidates.push({
        topic: {
          field: 'exclusion',
          subject,
          phase: phase === 'phase_two' ? 'phase_two' : 'launch',
        },
        kind: 'confirmed',
        scope: 'excluded',
        value: `Excluded: ${clauseText}`,
        reason: 'Explicit exclusion detected locally in this clause.',
        reasonCode: 'EXPLICIT_EXCLUSION',
        explanation: `Explicit negation keeps "${subject}" out of confirmed scope.`,
        refs: [{ revision, start: cStart, end: cEnd }],
        category: 'scope',
        sourceOrder: cStart,
      });
    }

    // Emit conditional or uncertain feature/phase additions as unclear (never committed!).
    if (!hasExclusion && (conditional || uncertain) && !speakerPrefix && !hasPromptInjection) {
      let subject = 'optional_item';
      for (const fk of sets.knownFeatureKeysSorted) {
        if (clauseNorm.includes(normalizeToken(fk))) {
          subject = dict.knownFeatures[fk] ?? fk;
          break;
        }
      }
      // Also detect specific named third-party services (e.g. Razorpay, Stripe, PayPal)
      let displaySubject = subject.replace(/_/g, ' ');
      if (subject === 'optional_item') {
        const serviceMatch = /\b(razorpay|stripe|paypal|shopify|wordpress|slack|whatsapp|crm)\b/i.exec(clauseText);
        if (serviceMatch && serviceMatch[1]) {
          subject = serviceMatch[1].toLowerCase();
          displaySubject = serviceMatch[1];
        }
      }
      if (subject === 'optional_item' && clauseNorm.includes('later')) {
        subject = 'future_phase_item';
        displaySubject = 'future phase item';
      }

      const reasonCode = conditional ? 'CONDITIONAL_SCOPE' : 'UNCERTAIN_PHASE';
      const reason = conditional
        ? 'Conditional wording (e.g. "if", "unless") means this is not a confirmed launch task.'
        : 'Uncertain or deferred wording (e.g. "maybe", "later") requires confirmation before committing.';

      candidates.push({
        topic: {
          field: 'optional_scope',
          subject,
          phase: phase === 'later' ? 'later' : phase,
        },
        kind: 'unclear',
        value: clauseText,
        reason,
        reasonCode,
        refs: [{ revision, start: cStart, end: cEnd }],
        category: 'scope',
        questionTemplate: conditional
          ? `Should "${clauseText}" be included in this release or kept optional?`
          : `Should "${displaySubject}" be planned for phase two or left out of scope?`,
        sourceOrder: cStart,
      });
    }
  }

  return {
    clauses,
    candidates,
    hasPromptInjection,
    nonEnglishHits,
    hasSpeakerLabel: Boolean(speakerPrefix),
  };
}
