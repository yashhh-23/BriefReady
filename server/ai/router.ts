import {
  buildSourceSegments,
  HYBRID_SCHEMA_VERSION,
  ProviderCandidateSchema,
  ProviderGapSchema,
  ProviderStructuredOutputSchema,
  type AnalyzeRequestPayload,
  type AnalyzeResponsePayload,
  type ProviderCandidate,
  type ProviderGap,
  type ProviderName,
} from '../../shared/analysis';
import type { ServerAiConfig } from './config';
import {
  createInMemoryPolicy,
  MIN_ATTEMPT_REMAINING_MS,
  ORDERED_PROVIDERS,
  type ProviderAttemptResult,
  type RouterPolicy,
} from './policy';
import { buildUserPrompt } from './prompt';
import { callGemini } from './providers/gemini';
import { callGroq, type AdapterCallArgs } from './providers/groq';
import { callOpenRouter } from './providers/openrouter';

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
 * Validate raw JSON output from a provider, retaining individually valid rows
 * while marking rejected rows as partialCoverage.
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

  // Fast path: full strict parse
  const strict = ProviderStructuredOutputSchema.safeParse(parsedJson);
  if (strict.success) {
    const validCandidates = strict.data.candidates.filter((c) => c.segmentId <= maxSegmentId);
    return {
      ok: true,
      candidates: validCandidates,
      gaps: strict.data.gaps,
      partial: validCandidates.length < strict.data.candidates.length,
    };
  }

  // Partial recovery: validate individual rows if top-level arrays exist
  if (typeof parsedJson !== 'object' || parsedJson === null) {
    return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'SCHEMA_VALIDATION_FAILED' };
  }
  const obj = parsedJson as { candidates?: unknown; gaps?: unknown };
  if (!Array.isArray(obj.candidates) && !Array.isArray(obj.gaps)) {
    return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'SCHEMA_VALIDATION_FAILED' };
  }

  const keptCandidates: ProviderCandidate[] = [];
  const keptGaps: ProviderGap[] = [];
  let dropped = false;

  if (Array.isArray(obj.candidates)) {
    for (const row of obj.candidates.slice(0, 32)) {
      const r = ProviderCandidateSchema.safeParse(row);
      if (r.success && r.data.segmentId <= maxSegmentId) {
        keptCandidates.push(r.data);
      } else {
        dropped = true;
      }
    }
  }
  if (Array.isArray(obj.gaps)) {
    for (const row of obj.gaps.slice(0, 12)) {
      const g = ProviderGapSchema.safeParse(row);
      if (g.success) {
        keptGaps.push(g.data);
      } else {
        dropped = true;
      }
    }
  }

  if (keptCandidates.length === 0 && keptGaps.length === 0 && dropped) {
    return { ok: false, candidates: [], gaps: [], partial: false, reasonCode: 'ALL_ROWS_INVALID' };
  }

  return {
    ok: true,
    candidates: keptCandidates,
    gaps: keptGaps,
    partial: dropped,
  };
}

/**
 * Strict ordered fallback router: Groq -> Gemini -> OpenRouter.
 * Never runs parallel vendor races, never retries the same provider,
 * and stops immediately on refusal/moderation/policy blocks.
 */
export async function routeHybridAnalysis(
  payload: AnalyzeRequestPayload,
  deps: RouterDeps,
): Promise<AnalyzeResponsePayload> {
  const clock = deps.clock ?? (() => Date.now());
  const fetchFn = deps.fetchFn ?? fetch;
  const policy = deps.policy ?? createInMemoryPolicy(deps.config.dailyRequestCap);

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

  const segments = buildSourceSegments(payload.source);
  const maxSegmentId = segments.length > 0 ? segments.length - 1 : 0;
  const userPrompt = buildUserPrompt(payload.profileId, segments);
  const deadlineMs = clock() + policy.hardDeadlineMs;
  const diagnostics: string[] = [];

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

    if (!result.ok) {
      if (result.reasonCode) diagnostics.push(result.reasonCode);

      if (result.reasonCode?.includes('RATE_LIMIT')) {
        policy.recordCooldown(providerName, clock(), result.retryAfterMs);
      }

      // Terminal policy stop: NEVER reroute around a refusal, moderation, or blocked region.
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

      // Recoverable or config-specific error -> proceed to the next provider in order.
      continue;
    }

    const validated = parseAndValidateOutput(result.rawText ?? '', maxSegmentId);
    if (!validated.ok) {
      if (validated.reasonCode) diagnostics.push(`${providerName.toUpperCase()}_${validated.reasonCode}`);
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
