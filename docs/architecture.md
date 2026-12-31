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
