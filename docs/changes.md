# BriefReady Hybrid Migration Changes (Round 2)

## P0 Fixes Verified Before Adding AI

1. **Mid-clause & contraction negation (`src/engine/rules/polarity.ts`)**: Negation is now bound across the clause (not just leading tokens), stopping at contrast (`but`, `however`, `;`). `"For launch we absolutely do not want a map."` and `"We don’t need a map."` correctly exclude `map` instead of committing it.
2. **Profile staleness (`src/review/reducer.ts`)**: Saved `analyzedProfileId` and `analyzedProfileVersion` separately from active selections. Switching `Website → General` immediately marks outputs stale and blocks copying until re-review or cancel (which restores all three snapshot axes).
3. **Asset deadline vs project objective (`src/engine/rules/time.ts`, `src/engine/analyze.ts`)**: `"The photos are due by 9 May 2027."` binds the date to the `photos` asset and keeps the missing project-objective (`deliverable`) gap open.
4. **Delayed clipboard write generation guard (`src/features/preview/PreviewPane.tsx`)**: Replaced closure comparison with `copyGenerationRef` invalidated on output, mode, session, revision, profile, and staleness changes.
5. **Explicit consent & honest privacy disclosures**: Local-only remains the default with zero outbound requests; AI-assisted mode requires per-review consent disclosing `BriefReady server → Groq → Gemini → OpenRouter and its selected model provider`.

## Hybrid AI Backend & Verifier

- Added `shared/analysis.ts`, `api/analyze.ts`, `server/ai/{config,prompt,schema,policy,router}.ts`, and `server/ai/providers/{groq,gemini,openrouter}.ts`.
- Added `.env.example`, `tsconfig.server.json`, and updated `.gitignore` to ignore `.env.*` (while keeping `.env.example`).
- Added `src/engine/hybrid/{anchor,reconcile,diff}.ts`, `src/adapters/analysisClient.ts`, and `src/app/useAnalysisRun.ts`.

## Performance Improvements

- `src/engine/group.ts`: O(k + r) duplicate reference merging with `Map` + `Set<spanKey>` instead of O(r²) clone + scan.
- `src/engine/rules/profileCache.ts`: compiles sorted phrase lists, `Set`s, and regexes once per validated `(profile.id, profile.version)`.
- `src/engine/analyze.ts`: accurate 401st-hit truncation detection; split `collectCandidates()` and `finalizeAnalysis()`.

## Editorial Three-View UI Redesign

- Replaced the single long page with the warm-paper editorial **01 Request → 02 Review → 03 Output** workspace (`#F6F5F0`, `#FFFEFB`, `#242723`, `#AC4127`, `#206044`, `#FFE59C`, Georgia serif + system sans + monospace micro-labels).
- Compact decision rows with one expanded inspector and advanced actions tucked into the `•••` menu.
- Split `DecisionsPane` into `DecisionRow`, `DecisionInspector`, `PairActions`, `EditFinding`, and `StagedSuggestionsBar`.
- Added `ConsentModal`, `PrivacyModal`, and mobile (< 840px) list → full-screen detail navigation with `Return to all decisions`.
- Respected `prefers-reduced-motion` in scroll helpers.

## Known Limitations

- Local rules target short English project and website requests; mixed-language or complex prose discloses limited coverage and supports manual tagging.
- Server-side AI requires configuring `GROQ_API_KEY`, `GEMINI_API_KEY`, and/or `OPENROUTER_API_KEY` (plus `OPENROUTER_MODEL`) in Vercel environment variables; without keys, the endpoint returns `unconfigured` and the app continues locally.
- Drafts live only in the current tab (no database or `localStorage` persistence).
- Per-instance in-memory daily cap is defense-in-depth alongside Vercel edge WAF rate limiting.
