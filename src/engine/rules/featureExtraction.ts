import type { FeaturePhrase, PhraseStance, ReviewProfile } from '../../domain/types';
import { getClauseSpans } from './clauseSpans';
import type { Clause } from './polarity';
import { getCompiledProfileSets } from './profileCache';

/**
 * Conservative extraction of requested items that no specialized rule recognised ("dark mode", "table reservation
 * widget"). Grammar lives here; vocabulary (request verbs, known features) comes from the profile. Every phrase is a
 * range into the original clause, so nothing is rewritten and offsets stay exact. A phrase is a review prompt, never a
 * decision, and its stance is never stronger than its clause: questions, uncertain, conditional and excluded wording
 * can only produce "unclear" or "excluded" stances.
 */

const STRONG_CUE_SRC = [
  String.raw`includ(?:e|es|ed|ing)`,
  String.raw`integrat(?:e|es|ed|ing)(?:\s+with)?`,
  String.raw`(?:must|should|needs?\s+to|has\s+to|have\s+to|got\s+to)\s+have`,
  String.raw`add(?:ing)?`,
  String.raw`(?:allow|let)s?\s+(?:our\s+|the\s+|my\s+)?(?:customers?|users?|clients?|visitors?|people|members|guests|students|patients)\s+to`,
].join('|');
/** Group 1 is a strong cue, group 2 the weak cue "with". */
const CUE_RE = new RegExp(String.raw`\b(?:(${STRONG_CUE_SRC})|(with))\b`, 'gi');

/** Where a captured phrase ends: sentence punctuation, a new subject, contrast, a deadline, a price, or a phase word. */
const STOP_RE = new RegExp(
  [
    String.raw`[.;:!?\n\r]`,
    String.raw`\s[–—-]\s`,
    String.raw`\s(?:but|however|although|though|because|since|which|who|whom|whose|that|if|unless|when|while|by|before|until|till|after|during|within|we|you|i|they|please|thanks|thank|budget|soon|later|asap|first|too|as\s+well|at\s+launch|for\s+launch|in\s+phase|in\s+the\s+first)\b`,
    String.raw`\s(?:on|at|from)\s+(?:the\s+)?\d`,
    String.raw`\s[₹$€£]`,
    String.raw`,\s*(?:and\s+)?(?:we|you|i|they|it|please|but)\b`,
  ].join('|'),
  'i',
);

const SEPARATOR_RE = /\s*,\s*(?:and\s+)?|\s+(?:and|&)\s+/gi;
const LEADING_DETERMINER_RE = /^(?:(?:a|an|the|some|any|our|my|your|more|another|also)\s+)+/i;
const DETERMINER_START_RE = /^(?:a|an|the|some|any|our|my|more|another)\s/i;
const TRAILING_FILLER_RE = /(?:[\s,]+(?:too|etc|please|as well|and so on|and more|and everything))+$/i;
const REJECT_FIRST_WORD = new Set([
  'you', 'us', 'me', 'him', 'her', 'them', 'it', 'this', 'that', 'these', 'those', 'everything', 'anything',
  'nothing', 'something', 'all', 'to', 'no', 'not', 'any', 'whatever', 'what', 'how', 'why', 'where', 'who',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november',
  'december', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'today', 'tomorrow',
]);
const GREETING_OR_FILLER = new Set([
  'hi', 'hello', 'hey', 'dear', 'thanks', 'thank', 'regards', 'cheers', 'best', 'sincerely', 'please', 'ok', 'okay',
  'yes', 'sure', 'bye', 'good', 'kind', 'warm',
]);
/** A word right before "with" that makes it a non-requirement ("talk with", "work with"). */
const WEAK_BLOCKERS = new Set([
  'talk', 'talking', 'work', 'working', 'meet', 'meeting', 'call', 'calling', 'chat', 'speak', 'help', 'happy',
  'comfortable', 'familiar', 'along', 'deal', 'dealing', 'agree', 'compatible', 'contact', 'touch', 'charge',
  'charged', 'paid', 'pay', 'start', 'started',
]);
const SITE_WORD_RE = /\b(?:web\s*site|site|page|pages|app|store|shop|portal|platform|landing|brochure|dashboard|system|tool)\b/i;
const LIST_PREFIX_RE = /^[ \t]*(?:[-*•–—]|\d+[.)])[ \t]+$/;

const THREE_LETTERS_RE = /\p{L}{3,}/u;
const MAX_WORDS = 8;
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

interface Part {
  start: number;
  end: number;
}

function wordCount(text: string): number {
  let n = 0;
  WORD_RE.lastIndex = 0;
  while (WORD_RE.exec(text) !== null) n++;
  return n;
}

function stanceOf(clause: Clause): { stance: PhraseStance; why: string | null } {
  if (clause.polarity === 'excluded') return { stance: 'excluded', why: 'The wording says it is left out, so confirm the exclusion before it enters the brief.' };
  if (clause.inquiry) return { stance: 'unclear', why: 'Phrased as a question, so it is not a commitment.' };
  if (clause.uncertain) return { stance: 'unclear', why: 'Uncertain or optional wording, so it is not a commitment.' };
  if (clause.conditional) return { stance: 'unclear', why: 'Conditional wording, so it is not a commitment.' };
  if (clause.speakerPrefix) return { stance: 'unclear', why: 'Said by a named speaker in a forwarded conversation, so ownership is unconfirmed.' };
  return { stance: 'included', why: null };
}

/** Trim determiners and trailing filler off [start, end) of `text`, returning null when nothing meaningful is left. */
function trimPart(text: string, start: number, end: number): Part | null {
  let s = start;
  let e = end;
  while (e > s && /[\s,.;:!?"'’”)]/.test(text[e - 1]!)) e--;
  while (s < e && /[\s("'“‘]/.test(text[s]!)) s++;
  if (e <= s) return null;
  let slice = text.slice(s, e);
  const lead = LEADING_DETERMINER_RE.exec(slice);
  if (lead) {
    s += lead[0].length;
    slice = text.slice(s, e);
  }
  const trail = TRAILING_FILLER_RE.exec(slice);
  if (trail) {
    e -= trail[0].length;
    slice = text.slice(s, e);
  }
  if (e <= s) return null;
  // Bound the phrase at MAX_WORDS words so a run-on capture stays small and reviewable.
  let count = 0;
  let cut = -1;
  WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WORD_RE.exec(slice)) !== null) {
    count++;
    if (count === MAX_WORDS) cut = m.index + m[0].length;
  }
  if (count > MAX_WORDS && cut > 0) e = s + cut;
  return { start: s, end: e };
}

function isMeaningful(text: string, from: number, to: number): boolean {
  const slice = text.slice(from, to);
  WORD_RE.lastIndex = 0;
  const first = WORD_RE.exec(slice);
  if (!first) return false;
  const firstWord = first[0].toLowerCase();
  if (REJECT_FIRST_WORD.has(firstWord) || GREETING_OR_FILLER.has(firstWord)) return false;
  if (/^\d/.test(firstWord)) return false;
  // Needs at least one word of three letters or more (drops "it", "us", numbers and punctuation fragments).
  WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WORD_RE.exec(slice)) !== null) if (THREE_LETTERS_RE.test(m[0])) return true;
  return false;
}

/**
 * Split a captured run into independent phrases. "dark mode, a table widget and an interactive menu" splits; "CSV and
 * PDF exports" and "terms and conditions" stay whole because one side is a single bare word.
 */
function splitCoordinated(
  text: string,
  start: number,
  end: number,
  isKnownFeature: (s: string) => boolean,
): Part[] {
  const segs: Part[] = [];
  let last = start;
  const region = text.slice(start, end);
  SEPARATOR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SEPARATOR_RE.exec(region)) !== null) {
    if (m[0].length === 0) {
      SEPARATOR_RE.lastIndex++;
      continue;
    }
    segs.push({ start: last, end: start + m.index });
    last = start + m.index + m[0].length;
  }
  segs.push({ start: last, end });

  const out: Part[] = [];
  let cur = segs[0]!;
  for (let i = 1; i < segs.length; i++) {
    const right = segs[i]!;
    const leftText = text.slice(cur.start, cur.end);
    const rightText = text.slice(right.start, right.end);
    const independent =
      DETERMINER_START_RE.test(rightText) ||
      isKnownFeature(leftText) ||
      isKnownFeature(rightText) ||
      (wordCount(leftText) >= 2 && wordCount(rightText) >= 2);
    if (independent) {
      out.push(cur);
      cur = right;
    } else {
      cur = { start: cur.start, end: right.end };
    }
  }
  out.push(cur);
  return out;
}

function cueLabel(raw: string): string {
  return raw.toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Phrases the clause asks for that the caller may not have matched. `max` bounds the output (candidate budget).
 * Linear in the clause length: one cue scan, one stop scan per cue, and splitting over the captured runs only.
 */
export function extractFeaturePhrases(
  source: string,
  clause: Clause,
  profile: ReviewProfile,
  max: number,
): FeaturePhrase[] {
  if (max <= 0) return [];
  const sets = getCompiledProfileSets(profile);
  const spans = getClauseSpans(clause, profile);
  const text = clause.text;
  const base = clause.start;
  const { stance, why } = stanceOf(clause);
  const isKnownFeature = (s: string) => sets.knownFeatureTests.some((t) => t.re.test(s));
  const out: FeaturePhrase[] = [];

  const emit = (part: Part, cue: string, weak: boolean, listContext: boolean) => {
    if (out.length >= max) return;
    const trimmed = trimPart(text, part.start, part.end);
    if (!trimmed || !isMeaningful(text, trimmed.start, trimmed.end)) return;
    const start = base + trimmed.start;
    const end = base + trimmed.end;
    // Dependencies and existing assets are handled by the ownership rules, never as new work.
    if (spans.assetIndex.overlaps(start, end) || spans.possessionIndex.overlaps(start, end)) return;
    const reason =
      why ??
      (listContext
        ? 'Listed as a bullet, but no review item points at this wording.'
        : weak
          ? 'Follows "with" after a requested deliverable, but no review item points at this wording.'
          : `Follows "${cue}", but no review item points at this wording.`);
    out.push({ start, end, cue, stance, phase: clause.phase, weak, reason });
  };

  // Collect cues once, then capture after each, skipping weak cues already inside an earlier capture.
  const cues: Array<{ index: number; end: number; raw: string; weak: boolean }> = [];
  CUE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CUE_RE.exec(text)) !== null) {
    cues.push({ index: m.index, end: m.index + m[0].length, raw: m[0], weak: m[2] !== undefined });
  }

  let consumedEnd = 0;
  for (let i = 0; i < cues.length && out.length < max; i++) {
    const cue = cues[i]!;
    if (cue.index < consumedEnd) continue;
    if (cue.weak) {
      const prefix = text.slice(0, cue.index);
      const words = prefix.match(WORD_RE) ?? [];
      const prev = words[words.length - 1]?.toLowerCase();
      if (prev === undefined || WEAK_BLOCKERS.has(prev)) continue;
      const requested = clause.tokens.some((t) => t.end - base <= cue.index && sets.requestVerbSet.has(t.norm));
      if (!requested && !SITE_WORD_RE.test(prefix)) continue;
    }
    let stop = text.length;
    const rest = text.slice(cue.end);
    const hit = STOP_RE.exec(rest);
    if (hit) stop = cue.end + hit.index;
    for (let j = i + 1; j < cues.length; j++) {
      if (!cues[j]!.weak) {
        stop = Math.min(stop, cues[j]!.index);
        break;
      }
    }
    if (stop <= cue.end) continue;
    consumedEnd = stop;
    for (const part of splitCoordinated(text, cue.end, stop, isKnownFeature)) {
      emit(part, cueLabel(cue.raw), cue.weak, false);
    }
  }

  // Obvious list context: a short bullet line with no cue and no sentence structure.
  if (out.length === 0 && cues.length === 0) {
    const lineStart = Math.max(source.lastIndexOf('\n', base - 1), source.lastIndexOf('\r', base - 1)) + 1;
    if (LIST_PREFIX_RE.test(source.slice(lineStart, base)) && !STOP_RE.test(text.replace(/[.!?]+$/, ''))) {
      const firstToken = clause.tokens[0]?.norm;
      if (firstToken !== undefined && !sets.requestVerbSet.has(firstToken) && wordCount(text) <= MAX_WORDS) {
        for (const part of splitCoordinated(text, 0, text.length, isKnownFeature)) emit(part, 'list', false, true);
      }
    }
  }

  return out;
}
