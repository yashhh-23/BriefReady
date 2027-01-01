import {
  buildSourceSegments,
  HYBRID_SCHEMA_VERSION,
  MAX_GAPS,
  MAX_PROVIDER_SUGGESTIONS,
  ProviderCandidateSchema,
  ProviderGapSchema,
  ProviderStructuredOutputSchema,
  type AnalyzeRequestPayload,
  type AnalyzeResponsePayload,
  type ProviderCandidate,
  type ProviderGap,
  type ProviderName,
  type SourceSegment,
} from '../../shared/analysis.js';
import { createQuoteMatcher, type QuoteMatcher } from '../../shared/quoteMatch.js';
import type { ServerAiConfig } from './config.js';
import {
  createInMemoryPolicy,
  MIN_ATTEMPT_REMAINING_MS,
  ORDERED_PROVIDERS,
  type ProviderAttemptResult,
  type RouterPolicy,
} from './policy.js';
import { buildUserPrompt } from './prompt.js';
import { resolveProfileDescriptor } from './profiles.js';
import { callGemini } from './providers/gemini.js';
import { callGroq, type AdapterCallArgs } from './providers/groq.js';
import { callOpenRouter } from './providers/openrouter.js';

const ADAPTERS: Record<ProviderName, (args: AdapterCallArgs) => Promise<ProviderAttemptResult>> = {
  groq: callGroq,
  gemini: callGemini,
  openrouter: callOpenRouter,
};

export interface RouterDeps {
  config: ServerAiConfig;
  fetchFn?: typeof fetch;
  clock?: () => number;
  policy?: RouterPolicy;
  externalSignal?: AbortSignal;
}

/**
 * Validate provider JSON output strictly at the top-level envelope (A03):
 * - Must be an object with ONLY keys "candidates" and "gaps", both arrays.
 * - Then recover individually valid rows while explicitly marking dropped/excess rows partial (A09).
 */
function parseAndValidateOutput(rawText: string, maxSegmentId: number): {
  ok: boolean;
  candidates: ProviderCandidate[];
  gaps: ProviderGap[];
  partial: boolean;
  reasonCode?: string;
} {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'MALFORMED_PROVIDER_JSON' };
  }

  // Strict top-level envelope validation (A03)
  if (typeof parsedJson !== 'object' || parsedJson === null || Array.isArray(parsedJson)) {
    return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'INVALID_ENVELOPE' };
  }
  const obj = parsedJson as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (
    keys.length !== 2 ||
    !('candidates' in obj) ||
    !('gaps' in obj) ||
    !Array.isArray(obj.candidates) ||
    !Array.isArray(obj.gaps)
  ) {
    return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'INVALID_ENVELOPE' };
  }

  // Fast path: full strict schema parse
  const strict = ProviderStructuredOutputSchema.safeParse(parsedJson);
  if (strict.success) {
    const validCandidates = strict.data.candidates.filter((c) => c.segmentId <= maxSegmentId);
    const droppedAny = validCandidates.length < strict.data.candidates.length;
    if (droppedAny && validCandidates.length === 0 && strict.data.gaps.length === 0) {
      return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'EMPTY_AFTER_REJECTION' };
    }
    return {
      ok: true,
      candidates: validCandidates,
      gaps: strict.data.gaps,
      partial: droppedAny,
    };
  }

  // Partial recovery strictly inside a valid top-level envelope (A03 & A09)
  const keptCandidates: ProviderCandidate[] = [];
  const keptGaps: ProviderGap[] = [];
  let dropped = false;

  if (obj.candidates.length > MAX_PROVIDER_SUGGESTIONS) dropped = true;
  if (obj.gaps.length > MAX_GAPS) dropped = true;

  for (const row of obj.candidates.slice(0, MAX_PROVIDER_SUGGESTIONS)) {
    const r = ProviderCandidateSchema.safeParse(row);
    if (r.success && r.data.segmentId <= maxSegmentId) {
      keptCandidates.push(r.data);
    } else {
      dropped = true;
    }
  }
  for (const row of obj.gaps.slice(0, MAX_GAPS)) {
    const g = ProviderGapSchema.safeParse(row);
    if (g.success) {
      keptGaps.push(g.data);
    } else {
      dropped = true;
    }
  }

  if (keptCandidates.length === 0 && keptGaps.length === 0 && dropped) {
    return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'EMPTY_AFTER_REJECTION' };
  }

  return {
    ok: true,
    candidates: keptCandidates,
    gaps: keptGaps,
    partial: dropped,
  };
}

/**
 * Same rule as the browser anchor (shared/quoteMatch): the quote must resolve to exactly one place inside
 * its declared segment, exactly or after the allowed normalization. Ambiguous and absent quotes do not count.
 */
function hasVerbatimQuote(
  matcher: QuoteMatcher,
  segmentsById: ReadonlyMap<number, SourceSegment>,
  candidate: ProviderCandidate,
): boolean {
  const seg = segmentsById.get(candidate.segmentId);
  return Boolean(seg && matcher.match(seg, candidate.quote).status === 'found');
}

/**
 * Strict ordered fallback router: Groq -> Gemini -> OpenRouter.
 */
export async function routeHybridAnalysis(
  payload: AnalyzeRequestPayload,
  deps: RouterDeps,
): Promise<AnalyzeResponsePayload> {
  const clock = deps.clock ?? (() => Date.now());
  const fetchFn = deps.fetchFn ?? fetch;
  const policy = deps.policy ?? createInMemoryPolicy(deps.config.dailyRequestCap);

  // Reject an unknown profile version before any provider call or allowance charge.
  const profile = resolveProfileDescriptor(payload.profileId, payload.profileVersion);
  if (!profile) {
    return {
      requestId: payload.requestId,
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'invalid_request',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['UNSUPPORTED_PROFILE_VERSION'],
      partialCoverage: false,
    };
  }

  const enabledProviders = ORDERED_PROVIDERS.filter((p) => deps.config.providers[p].enabled);
  if (enabledProviders.length === 0) {
    return {
      requestId: payload.requestId,
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'unconfigured',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['NO_PROVIDER_CONFIGURED'],
      partialCoverage: false,
    };
  }

  const segments = buildSourceSegments(payload.source);
  const segmentsById = new Map(segments.map((seg) => [seg.segmentId, seg] as const));
  // One matcher per request: normalized segment text is built at most once and discarded with the request.
  const quoteMatcher = createQuoteMatcher();
  const maxSegmentId = segments.length > 0 ? segments.length - 1 : 0;
  const userPrompt = buildUserPrompt(profile, segments);
  const deadlineMs = clock() + policy.hardDeadlineMs;
  const diagnostics: string[] = [];
  let budgetCharged = false;
  let attempted = false;

  for (const providerName of ORDERED_PROVIDERS) {
    if (deps.externalSignal?.aborted) {
      diagnostics.push('CLIENT_ABORTED');
      break;
    }

    const cfg = deps.config.providers[providerName];
    if (!cfg.enabled) {
      diagnostics.push(`${providerName.toUpperCase()}_UNCONFIGURED`);
      continue;
    }

    const now = clock();
    if (policy.isCoolingDown(providerName, now)) {
      diagnostics.push(`${providerName.toUpperCase()}_COOLDOWN`);
      continue;
    }

    const remaining = deadlineMs - now;
    if (remaining < MIN_ATTEMPT_REMAINING_MS) {
      diagnostics.push('DEADLINE_EXHAUSTED');
      break;
    }

    // B1: charge the daily budget once, right before the first real provider attempt.
    // Requests that only hit cooldowns never consume allowance.
    if (!budgetCharged) {
      if (!policy.consumeBudget(clock())) {
        return {
          requestId: payload.requestId,
          schemaVersion: HYBRID_SCHEMA_VERSION,
          status: 'rate_limited',
          provider: null,
          candidates: [],
          gaps: [],
          diagnostics: ['APP_DAILY_CAP_REACHED'],
          partialCoverage: false,
        };
      }
      budgetCharged = true;
    }
    attempted = true;
    diagnostics.push(`${providerName.toUpperCase()}_ATTEMPTED`);

    const attemptTimeout = Math.min(policy.budgetsMs[providerName], remaining);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), attemptTimeout);
    const onExternalAbort = () => controller.abort();
    deps.externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    let result: ProviderAttemptResult;
    try {
      result = await ADAPTERS[providerName]({
        config: cfg,
        userPrompt,
        signal: controller.signal,
        fetchFn,
        clock,
      });
    } finally {
      clearTimeout(timer);
      deps.externalSignal?.removeEventListener('abort', onExternalAbort);
    }

    // Check if the caller cancelled while this attempt was running.
    if (deps.externalSignal?.aborted) {
      diagnostics.push('CLIENT_ABORTED');
      break;
    }

    if (!result.ok) {
      if (result.reasonCode) diagnostics.push(result.reasonCode);
      if (result.reasonCode?.includes('RATE_LIMIT')) {
        policy.recordCooldown(providerName, clock(), result.retryAfterMs);
      }
      if (result.failureKind === 'terminal_policy') {
        return {
          requestId: payload.requestId,
          schemaVersion: HYBRID_SCHEMA_VERSION,
          status: 'policy_blocked',
          provider: null,
          candidates: [],
          gaps: [],
          diagnostics,
          partialCoverage: false,
        };
      }
      continue;
    }

    const validated = parseAndValidateOutput(result.rawText ?? '', maxSegmentId);
    if (!validated.ok) {
      if (validated.reasonCode) diagnostics.push(`${providerName.toUpperCase()}_${validated.reasonCode}`);
      continue;
    }

    // B2: a response whose every claim fails verbatim quote matching and that has no gaps is
    // unusable. Try the next provider. An intentionally empty valid response still succeeds.
    if (
      validated.candidates.length > 0 &&
      validated.gaps.length === 0 &&
      !validated.candidates.some((c) => hasVerbatimQuote(quoteMatcher, segmentsById, c))
    ) {
      diagnostics.push(`${providerName.toUpperCase()}_UNSUPPORTED_QUOTES`);
      continue;
    }

    if (validated.partial) {
      diagnostics.push(`${providerName.toUpperCase()}_PARTIAL_ROWS_DROPPED`);
    }

    return {
      requestId: payload.requestId,
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: validated.partial ? 'partial' : 'ok',
      provider: providerName,
      candidates: validated.candidates,
      gaps: validated.gaps,
      diagnostics,
      partialCoverage: validated.partial,
    };
  }

  // B1: every configured provider is cooling down and nothing was attempted. Report a
  // temporary rate-limit state instead of generic unavailability.
  if (!attempted && enabledProviders.every((p) => diagnostics.includes(`${p.toUpperCase()}_COOLDOWN`))) {
    return {
      requestId: payload.requestId,
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'rate_limited',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['PROVIDERS_COOLING_DOWN', ...diagnostics],
      partialCoverage: false,
    };
  }

  return {
    requestId: payload.requestId,
    schemaVersion: HYBRID_SCHEMA_VERSION,
    status: 'unavailable',
    provider: null,
    candidates: [],
    gaps: [],
    diagnostics,
    partialCoverage: false,
  };
}
