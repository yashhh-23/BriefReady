# BriefReady Hybrid Architecture (Round 2)

## Runtime Data Flow

1. **01 Request (`src/features/intake/`)** freezes the immutable textarea source (up to 10,000 Unicode code points), project profile (`website` / `general`), and analysis mode (**Local only** by default, or **AI-assisted** requiring explicit consent per review).
2. **Local engine (`src/engine/`)** runs synchronously and deterministically in the browser:
   - `collectCandidates()` runs segmentation, positional tokenization, compiled profile sets, and four rule families (`polarity`, `scope`, `time`, `ownership`).
   - `finalizeAnalysis()` runs O(k + r) `Map`/`Set` duplicate deduplication, conflict downgrading, classification, and phase/objective-aware gap detection.
   - Local results are immediately reviewable — even when remote assistance is unavailable or cancelled.
3. **Optional hybrid endpoint (`api/analyze.ts` + `server/ai/`)**:
   - Same-origin `POST /api/analyze` only (`connect-src 'self'`). Zero SDKs or API keys in the client bundle.
   - Validates Content-Type, allowed origin, 96 KiB raw body limit, strict Zod schema, and 10,000 code-point ceiling.
   - Ordered single-attempt fallback router: **Groq → Gemini → OpenRouter** with per-provider budgets (`4s`, `4s`, `3s`), hard `12s` server deadline, `Retry-After` cooldowns, HTTP-200 error-envelope inspection, and immediate terminal stops on refusals/moderation/policy blocks.
   - Client timeout: `14s` with `AbortController`.
4. **Hybrid verifier & reconciler (`src/engine/hybrid/`)**:
   - `anchor.ts` matches provider quotes **verbatim** inside the declared `segmentId` (rejecting missing quotes, wrong segments, ambiguous duplicates, and positive claims inside negated clauses; downgrading conditional/uncertain claims to `unclear`).
   - `reconcile.ts` merges corroborating provenance on agreement, flags disagreements as `unclear`, and stages proposed changes separately without mutating existing decisions or erasing human edits.
5. **Review reducer (`src/review/`)**:
   - Derives `isStale` across **all three** snapshot axes: source text, `analyzedProfileId`, and `analyzedProfileVersion`.
   - Race-guards async AI runs via `activeRunId`, `sessionId`, `revision`, profile, mode, and staleness checks.
6. **03 Output (`src/features/preview/` + `src/outputs/`)**:
   - Single plain-text formatter shared by preview and clipboard copy.
   - `copyGenerationRef` invalidates any delayed clipboard write when output text, mode, session, revision, profile, or staleness changes.

## Dependency Boundaries

Enforced via ESLint `no-restricted-imports` in `eslint.config.js`:

- `src/` must never import `server/` or `api/`.
- `shared/` stays pure (no React, Node built-ins, `server/`, `api/`, or `src/`).
- `src/domain/` imports no UI, adapters, profiles, engine, review, or outputs.
- `src/review/` and `src/outputs/` remain independent from React and browser adapters.
- `src/features/` dispatches commands and renders selectors (no raw profile JSON or rule internals).

## Operating Notes

- **Modes:** Local only never calls the network. AI-assisted sends the pasted message to `/api/analyze` after per-review consent.
- **Local development of the endpoint:** plain `vite` has no `/api/analyze` route. Use `npx vercel dev` with a `.env.local` built from `.env.example`.
- **Environment variable names:** `GROQ_API_KEY`, `GROQ_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `ALLOWED_ORIGIN`, `DAILY_AI_REQUEST_CAP` (loaded in `server/ai/config.ts`).
- **Quota limitation:** `server/ai/policy.ts` keeps the daily counter and provider cooldowns in process memory. Serverless instances do not share them and cold starts reset them, so the cap is approximate (up to the cap per warm instance). Real limits belong in Vercel WAF rate limiting and provider quotas. A shared store (Redis or Vercel KV) is not implemented.
- **Budget and fallback rules:** the daily cap is charged once before the first eligible provider attempt, so cooldown-only requests are free and return `rate_limited` with `PROVIDERS_COOLING_DOWN`. A response with claims but no verbatim quote match and no gaps triggers fallback to the next provider; an empty valid response is accepted. Oversized declared `Content-Length` cancels the unread body.
- **Past-date warning:** `analyzeRequest` accepts an optional `today` so the `PAST_DATE` diagnostic is deterministic in tests. It defaults to the current date.

## Profiles and shared contracts

- `shared/contracts.ts` has no imports and is safe for browser and server. It defines the code-point limit, gap and suggestion limits, provider order, allowed fields, phases, polarities and `PROFILE_ALLOWLIST` (profile ID to supported versions). Zod validators, provider JSON schemas and runtime checks derive from these literals.
- `src/profiles/registry.ts` lists the picker profiles and reads versions from the validated profile. Nothing else hard-codes a version.
- `server/ai/profiles.ts` holds compact server-controlled profile descriptors. The router rejects an unknown ID or version (`UNSUPPORTED_PROFILE_VERSION`, status `invalid_request`) before charging allowance or calling a provider, and the prompt includes the descriptor. A unit test compares descriptors with the bundled profiles. When a profile version changes, update the profile JSON, `PROFILE_ALLOWLIST` and the descriptor together.
- Gap questions come from the profile field (`questionTemplate`). Profile `deliverableAliases` extend deliverable recognition. Language grammar (numbers, currencies, abbreviations) stays in tested code.

## Opt-in draft recovery

`src/storage/draftSchema.ts` projects review state through an explicit field allowlist (no notes, consent, staged suggestions, undo, run IDs or derived output) and validates stored records: schema version, unique decision IDs, order references, source bounds, one evidence revision, known profile IDs, 24 hour expiry. A profile version mismatch alone yields an unreviewed-source restore. `src/storage/draftRepository.ts` serializes writes through one queue, compares the stored generation before every commit, bumps an in-memory epoch on `clear()` so queued writes cannot recreate a deleted draft, and talks to one IndexedDB store through a small `DraftBackend` interface (unit tests use an in-memory fake). Reads never create the database. `src/app/useDraftRecovery.ts` owns opt-in, the 750 ms debounce, flush on hide, status and restore; `RESTORE_DRAFT` is a pure reducer action that starts a fresh local session. `src/storage/` is imported only from `src/app/`, and `src/review/` defines the restorable shape (`restore.ts`) so it never imports storage.

## Coverage of unfamiliar requirements

`src/engine/rules/featureExtraction.ts` finds cue-led phrases per clause after the specialized rules and `analyze.ts` stores those no candidate covers in `AnalysisResult.phrases` (same 400-item budget). `src/engine/coverage.ts` merges decision evidence ranges and returns unresolved items; `selectCoverage` in `src/review/selectors.ts` memoizes it per decision map. `CoveragePanel` only dispatches `ADD_COVERAGE_ITEM` (manual decision path), `IGNORE_COVERAGE` and `RESTORE_COVERAGE`.
