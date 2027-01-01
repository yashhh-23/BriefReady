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

## Round 2 QA fixes

- **P0 (commit 40f590b):** whole monetary phrases (lakh/crore/k/m, ranges) parsed before atomic numbers; exclusions classified per clause (`out of scope`, `excluded`, `except`, trailing `no X`); edits, splits, merges, and AI values must be grounded in the source token by token or are withheld from bulk confirm and export.
- **P1 (commit b6b9ce0):** inquiries and optional items stay unresolved; existing or client-supplied assets are dependencies, not deliverables; unrelated amounts are not budgets; ranges are one fact; AI suggestions reconcile with existing rows by canonical subject and phase; exclusion claims need negative evidence; cross-field conflicts are caught before export; phase is kept in every output; `3-5 pages` is parsed; relative timing is kept as evidence; the partial-coverage warning shows beside active suggestions.
- **P2-1:** a deferred "it" (`Maybe add it later.`) resolves to the feature only when exactly one feature appears in the preceding sentence. Otherwise the question quotes the client's words instead of "future phase item".
- **P2-2:** several unresolved dates for one milestone yield one question listing every date and inviting another answer (`src/outputs/questions.ts`).
- **P2-3:** a valid absolute date before today raises a nonblocking `PAST_DATE` warning (`detectPastDates` in `src/engine/rules/time.ts`). `analyzeRequest` takes an injectable `today`.
- **P2-4:** README and docs rewritten for local-only vs AI-assisted modes, env var names, provider order, `vercel dev`, and current test commands and counts.
- **P2-5:** documented that `server/ai/policy.ts` quotas and cooldowns are per instance and in memory. No shared store was added.
- Latency logging was not added.

## Round 3 backend (B1-B3)

- **B1:** `server/ai/router.ts` charges the daily cap once before the first eligible provider attempt. When every configured provider is cooling down, it returns `rate_limited` with `PROVIDERS_COOLING_DOWN` and the client shows a temporary rate-limit message. Quota and cooldown state stay per instance.
- **B2:** a provider response whose claims all lack a verbatim quote in their segment, with no gaps, falls through to the next provider. Empty valid responses are still accepted. The browser anchor check is unchanged.
- **B3:** `readBoundedText` cancels the unread body on a declared oversize `Content-Length`, ignoring cancel errors.

## Round 3 cleanup

- Removed unused code: `isSameSpan`, `trimTrailingPunctuation`, `formatDecisionStatusWord`, `getAllProfiles`, and two unused response types.
- Dropped `export` from helpers and constants used only inside their own file.
- Merged two identical subject normalizers into `canonicalSubject` in `src/domain/evidence.ts`.
- No behavior change. Details in the task's `cleanup-report.md`.

## Optimized fixings: evidence and manual tags (audit 1.1, 1.2)

- `isGroundedInRefs` no longer treats a value made only of weak words ("custom interactive site") as supported. Those words need a literal or stem match in the quote.
- Manual tags are `reviewerAdded`: the original quote stays as the evidence, they are skipped by bulk confirm, and each needs its own Accept. The wording is checked with the same validator and the row explanation says when it goes beyond the quote.
- Manual tags inherit the phase from overlapping decisions or phase cues in the selection or clause. The tag form has a phase override. Mixed phases create an open question. Subjects keep the full normalized label, and a duplicate attaches the quote to the existing row (the UI asks first).

## Optimized fixings: money, phases, numbers, owned objects (audit 1.3, 1.6, 1.7, 1.8, 1.4 cache)

- `src/domain/quantities.ts` is the one number parser and currency table. Scope rules, time rules, the evidence validator and hybrid matching all use it. "eleven" now reads like "11" (words go up to twenty); "thirty pages" or "twenty five pages" are kept as a question (`QUANTITY_UNSUPPORTED`). "Rs.", "rupees" and "INR" all normalize to `inr`. `$` normalizes to `usd` for matching only and the original wording is always kept.
- Amounts are classified from their own phrase first. "and" joins a range only after "between", and a bare second endpoint followed by pages, weeks and similar units is refused. A range with two currencies asks which applies (`MIXED_CURRENCY_RANGE`). Recurring charges such as hosting are `RECURRING_COST`, separate from the project fee. "Budget was X last year, now Y" keeps X as `PRIOR_BUDGET` context and Y as the budget.
- Budgets compete only within the same phase, currency and billing period.
- The clause phase now reaches budgets, prices, dates and ownership facts. `src/domain/phase.ts` holds the phase cues shared by the engine, the manual-tag path and display.
- An object the client already has ("We have a logo and a menu") is not also a feature. The reviewer is asked whether it should appear, unless inclusion wording follows ("Please display it.").
- Compiled profile tables are cached by profile object (WeakMap). `loadProfile` validates and freezes each bundled profile once; a changed profile must be a new object.

## Optimized fixings: profiles, deliverables, shared contracts (audit 1.4, 1.5, section 2)

- Missing gaps carry the matched profile field's `question` as `questionTemplate`, so "Design a logo." under General asks "What will you check before approving the final work?" and a changed in-memory profile question shows in the client text. The fallback table in `questionGroups.ts` and reviewer overrides still apply.
- Vocabulary: `currencies`, `abbreviations` and `launchTerms` were never read at runtime, so they are removed from the profile schema and both profiles. Currency grammar stays in `src/domain/quantities.ts`, sentence abbreviations in `src/adapters/segmentation.ts`, and phase cues in `src/domain/phase.ts`, all in tested code. `phaseTwoTerms` and the other dictionaries remain profile settings.
- Deliverables: profiles have `deliverableAliases` ("online store", "annual report", "business card" and similar). A conservative rule for "build/create/design/make/develop/produce a ..." with an object no pattern knows keeps the object as an unclear deliverable (`DELIVERABLE_UNFAMILIAR`), anchored to the real words, and asks about it. It never applies when a known deliverable, feature or owned object is in the clause.
- Page lists: "3 pages for a website: Home, About and Contact" raises no page gap. Two names for three pages ask for the remaining page. Names must be capitalised or common page names, otherwise the list is ignored and the old question stays.
- Shared contracts: `shared/contracts.ts` holds the 10,000 code-point limit, the gap and suggestion limits, provider names, fields, phases, polarities and the profile allowlist. `shared/analysis.ts`, `src/domain/types.ts`, `server/ai/schema.ts`, `server/ai/policy.ts` and the router derive from it.
- Profile versions come from the validated profile through `src/profiles/registry.ts` (picker entries, sample profile, assisted request). The server resolves `profileId` and `profileVersion` against the allowlist (`server/ai/profiles.ts`). An unsupported version returns `invalid_request` with `UNSUPPORTED_PROFILE_VERSION` before any provider call or allowance charge. The prompt now carries a compact server-controlled profile description and states that the reviewer approves each suggestion.
- `playwright.config.ts` derives the base URL, health URL and command from one host and port.
- Golden fixture regenerated on purpose: profile questions now appear as `questionTemplate` and in generated text (website deliverable "What should the final output or website be?", general acceptance "...approving the final work?"), X-pages loses its page gap, X-store and X-report gain recognised deliverables.

## Optimized-fixings: performance (FEAT-005)

Output is unchanged: `tests/fixtures/golden-analysis.json` was not regenerated. Before and after numbers are in `.agents/tasks/task-optimized-fixings/perf.md`.

- **Clause splitting (`src/engine/rules/polarity.ts`)**: `splitEmbeddedNegations` works on index ranges over one precomputed table (next embedded exclusion, next hedge, earliest completed negative cue, postfix cues), so it is O(T) and copies each token into one piece. The earlier version copied both sides at every comma or "and" (5,993,001 token references at 10,000 characters of money text, now 0).
- **Money phrases (`src/engine/rules/time.ts`)**: range endpoints are looked up in a map keyed by start offset (longest endpoint wins when starts coincide), "between" is found by looking backwards from the amount, and overlap tests use `IntervalSet` (`src/engine/rules/intervals.ts`, binary search over a sorted union) instead of scanning every earlier range.
- **Shared clause spans (`src/engine/rules/clauseSpans.ts`)**: possession and asset-object spans are found once per clause (weakly memoized on the clause object) and shared by `scope.ts`, `ownership.ts` and `analyze.ts`. `findAssetObjectSpans` now takes the profile and uses sticky compiled patterns instead of slicing text.
- **Compiled patterns (`profileCache.ts`)**: known-feature tests, asset keys, relative timing terms and asset-object patterns are compiled once per profile object. Module-level constants replace regexes that were built per clause or per amount. Stateful (global or sticky) patterns reset `lastIndex` before use.
- **Bounded extraction (`src/engine/analyze.ts`)**: each rule receives the remaining budget (400 + 1 minus candidates so far) and stops building candidates after the first excess match. Exactly 400 matches stay whole; 401 sets `truncatedMatches` and the `MATCH_LIMIT_REACHED` warning. A clause that can resolve "it" (and so remove an earlier question) is not capped. Polarity candidates are still emitted first in each sentence, so a negation is not pushed out by positive matches in the same sentence.
- **Timing (`src/domain/types.ts`)**: `AnalysisResult.durationMs` now ends after grouping, classification and gap detection; the new optional `collectionMs` reports the collection phase alone.
- **Question groups (`src/review/questionGroups.ts`, `src/outputs/questions.ts`)**: one visible/hidden partition (`selectQuestionPartition`) is memoized on the decision map, decision order, question order and analyzed source, held in a `WeakMap` so no client text outlives its state. `PreviewPane`, `QuestionsEditor`, `outputs/format.ts`, `outputs/questions.ts` and the reducer's `MOVE_QUESTION` read it. Arrays returned by these selectors are shared and must not be modified. Grouping uses a `Set` per group, a prebuilt order index and one grouping key per milestone.
- **Tests**: `tests/integration/perf_work.test.ts` asserts work counts (token copies, array scans, constructed regular expressions) with generous linear bounds, the 400 versus 401 boundary, negation order, the timing fields, and group memo reuse. `tests/perf/bench.ts` now measures grouping cold.

## Round 2 reliability: unfamiliar requirements and coverage (FEAT-002)

The golden fixture `tests/fixtures/golden-analysis.json` is unchanged: phrases are a separate `AnalysisResult.phrases` list and add no decisions, so every existing decision, question and output is identical.

- **Extraction (`src/engine/rules/featureExtraction.ts`)**: after the specialized rules run on a clause, request cues ("include", "integrate", "must have", "add", "allow customers to ...") capture a bounded phrase (at most 8 words) up to punctuation, a new subject, contrast, a deadline, a price or a phase word. "with" is a weak cue and counts only after a request verb or a site word, and never after words like "talk" or "work". Coordinated items split only when independent: a determiner starts the next item, a known feature is involved, or both sides have two or more words. "terms and conditions" and "CSV and PDF exports" stay whole. A short bullet line with no cue counts as a list item. Phrases overlapping asset, ownership or possession spans ("We already have a logo") are dropped, and prompt-injection sentences are skipped before extraction.
- **Stance**: a phrase is never stronger than its clause. Questions, uncertain, optional, conditional and speaker-labelled clauses give an `unclear` stance; negated clauses give `excluded`. Only a plain request gives `included`, and even then the phrase is a review prompt, not a decision.
- **Budget (`src/engine/analyze.ts`)**: phrases that no candidate of the same sentence already covers count against the same 400-item cap as candidates. 400 stay whole; 401 sets `truncatedMatches` and `MATCH_LIMIT_REACHED`. The extractor stops at the remaining budget, and cue, stop and word patterns are module constants (no per-clause regex construction, which `tests/integration/perf_work.test.ts` checks).
- **Coverage (`src/engine/coverage.ts`, `selectCoverage` in `src/review/selectors.ts`)**: evidence ranges of all decisions are sorted and merged once, then phrases (sorted by start) are checked in one scan. A phrase counts as covered when any evidence range overlaps it, so "menu" covers "interactive menu" while a sentence-level match no longer hides "dark mode" in the same sentence. Identical wording in the same phase and stance becomes one item with its other occurrences. IDs are `cov-<revision>-<start>-<end>`; the label is read from the source when selected. The result is recomputed from current decisions, so adding, tagging, dismissing or applying an AI suggestion updates it. Phrases are stored in review state (`coveragePhrases`) and reset by every analysis.
- **Review (`src/features/source/CoveragePanel.tsx`, `SourcePane.tsx`)**: "N possible requirements need review" (no accuracy percentage) with Add, Mark unclear, Exclude, Ignore and View source. `ADD_COVERAGE_ITEM` goes through the existing manual path (`ADD_MANUAL_DECISION`), so additions are reviewer-added, need their own confirmation and stay outside bulk approval. The default status follows the phrase stance, so a question can only become an open question. If an equivalent row exists, the quote is attached after confirmation. `IGNORE_COVERAGE` and `RESTORE_COVERAGE` only change `ignoredCoverageIds`; an ignored phrase never creates a decision, so it cannot reach any output, and it can be restored until the next analysis.
- **Tests**: `tests/integration/feature_coverage.test.ts` (acceptance table, bullets, emoji before evidence with exact UTF-16 offsets, repeated phrases, 400 versus 401, manual correction after a partial match, AI suggestion recompute) and `tests/e2e/coverage.spec.ts`.
- **Known limits**: grammar is English only. Questions and uncertain clauses are already held as unclear decisions by the polarity rules, so their phrases are usually covered and only appear in the panel when no decision points at them. The existing "Unclassified text" list is unchanged and can show the same sentence as a phrase.

## Round 2 reliability: combined related questions (FEAT-003)

- **Semantic identity (`src/review/questionGroups.ts`)**: competing unresolved dates, page counts and budgets share one question. The key is field, canonical subject and phase, plus currency and billing period for money. It never reads reviewer text, so editing, hiding or moving a question cannot change membership. The group ID is still the first member's decision ID and every member ID is kept. "Three pages at launch. Five pages at launch." gives one "Which page count applies" question and neither count is confirmed; "Three pages at launch, five in phase two" stays separate because the phases differ.
- **Money**: budgets in one currency and period that disagree become one "Which budget applies" question. Budgets in different currencies in the same phase and period become one "Which currency applies, and what is the amount?" question. Amounts are never converted or compared across currencies. Recurring hosting is a different field and never joins a budget group. A range is a single decision, so it is one fact. Values that differ only by grouping commas or spacing are listed once.
- **Overlapping custom questions**: if members of one group carry different reviewer-written questions, both are kept (joined in the group text) and `overlap` is set. The editor shows a note. Editing the group replaces the text for every member and clears the overlap.
- **Golden fixture** `tests/fixtures/golden-analysis.json` regenerated on purpose. Every question group gains `"overlap": false`. Three groups changed: BR-08 (competing launch page counts) ("Should launch include ..." twice) is now one page-count question, X-rs ("Rs. 50,000 or 50000 rupees") is now one budget question, and X-same-phase-budget is now one budget question. No decision, span or gap changed. The "Rs. 50,000 / 50000 rupees" pair still lists both spellings because the engine treats them as competing values.
- **Tests**: `tests/integration/qa_round3_questions.test.ts` and `tests/e2e/questions.spec.ts` check the actual clipboard after edit, hide and restore. `audit_money_phase.test.ts` expects the combined budget wording.

## Round 2 reliability: reversible reanalysis (FEAT-004)

The golden fixture `tests/fixtures/golden-analysis.json` is unchanged: the engine output is identical.

- **Snapshot (`src/review/snapshot.ts`)**: `takeReviewSnapshot` copies an explicit list of fields: analysed source, profile ID and version, revision, next decision sequence, ordered decisions (with private notes), question order, output mode, diagnostics, unclassified text, coverage phrases and ignored coverage IDs, and the analysis flags and timing. View, selection, errors, AI state, consent, the draft textarea and any earlier undo record are not included, so no undo chain can form. `coveragePhrases` and `ignoredCoverageIds` are kept because coverage items point at spans of that exact source; ignored IDs only mean something within that revision.
- **Atomic replacement**: a successful `ANALYZE_COMMIT` over an existing analysis stores the previous snapshot in `state.undo` in the same reducer transition that installs the new review. A failed analysis only sets an error, so both the edited text and the earlier review (and any existing undo) stay. A second rerun replaces the undo level, so there is one level.
- **Unchanged reruns**: `isUnchangedReanalysis` (used by `ReviewProvider.runAnalysis`) keeps the current review, approvals and notes when the message, project type and profile version match and nothing is stale.
- **Stale counts**: the stale banner states how many approvals and edited or hidden questions a rerun resets (`countResetByReanalysis`; grouped questions count once). Cancel change is unchanged.
- **Undo (`UNDO_REANALYSIS`, `UndoReviewBar`)**: restores the source, project type, decisions, question order, output mode and diagnostics together, clears the selected highlight, active run and staged suggestions, and clears the undo level. It moves to a new `sessionId`, so a late AI result or stale dispatch for the undone review is ignored even when the restored revision number is reused by a later rerun. `ReviewProvider.undoReanalysis` aborts the AI run first. If the review was edited after the rerun (`hasEditsSinceReanalysis`) or the draft differs, the user must confirm. New request clears undo. The undo record is never persisted.
- **Tests**: `tests/integration/reversible_reanalysis.test.ts` (identical rerun, profile change, analysis error, two reruns, delayed AI after undo and after reset, restored spans selecting the original quotes, projection fields, notes only in the memory snapshot) and the deadline-only flow in `tests/e2e/journey.spec.ts`.
- **Draft recovery note**: the saved draft must use its own allowlist, not this snapshot (it includes notes). It should not persist `undo`, and should persist `coveragePhrases` only with the same revision; otherwise it should recompute them by re-analysis and drop `ignoredCoverageIds`.

## Round 2 reliability: opt-in device draft recovery (FEAT-005)

Shipped enabled as an opt-in control: nothing is stored and no database is created until the person ticks **Save drafts on this device**. The golden fixture is unchanged.

- **Saved fields** (`src/storage/draftSchema.ts`, explicit allowlist both when writing and when reading back): draft and analysed message, project type and profile version, revision, next decision sequence, ordered decisions (finding, evidence spans, status, edited wording, question override, hidden flag, flags, category, origin), question order, output mode, diagnostics, unclassified spans (text is re-sliced from the source), coverage prompts with ignored IDs (always stored with their own revision). **Never saved**: private notes, consent, staged AI suggestions, undo snapshots (the undo type carries notes and is not reused), active run IDs, banners, selection, stale flags, keys, network state.
- **Validation**: schema version, savedAt and expiresAt (exactly 24 h apart, not from the future), unique decision IDs, order and question-order references, source within 10,000 code points, every span in bounds and on the record's revision, known enums and profile IDs. Corrupt and expired records are rejected and deleted when the app opens. If only the analysed profile version differs from the bundled one, the message is offered back as an unreviewed draft. Stale status is recomputed by the reducer.
- **Write path** (`src/storage/draftRepository.ts`, `src/app/useDraftRecovery.ts`): 750 ms debounce, one serialized queue, generation compared inside the write transaction, flush on `visibilitychange` and `pagehide`. `clear()` bumps an epoch so a queued older write is skipped and a running one is deleted right after. "Saved on this device" appears only after the transaction completes. A failed write keeps the review in memory and offers **Retry saving**. If another tab holds a newer generation, or deleted the draft, nothing is written until the person picks **Replace saved draft** or **Stop saving in this tab**.
- **Restore** (`RESTORE_DRAFT`, pure): the banner states when the draft was saved and the item count, never message text. Restore aborts any running AI request first, then starts a fresh session in local mode with no consent, suggestions or undo, and sends nothing. **Delete and start fresh** removes the record and leaves saving off.
- **Deletion**: unticking the box, deleting, or starting a new request cancels the pending debounce and deletes the record. A failed delete is reported as "may still be on this device" with a retry.
- **Copy**: the Privacy dialog, the local-mode line on the intake screen and the README describe the shipped behavior.
- **Tests**: `tests/unit/storage/draftSchema.test.ts`, `tests/unit/storage/draftRepository.test.ts` (in-memory backend) and `tests/e2e/draft-recovery.spec.ts` against real Chromium IndexedDB: opt-out, opt-in, refresh, closed tab, hidden questions, notes omitted, deletion during the debounce, unavailable storage and retry, two tabs, deleted in another tab, malformed, expired, profile version change, and restoring during a pending AI run with the AI call count unchanged.
- **Deferred**: restoring the other tab's newer draft in place from the conflict banner (the person can reload to get the restore offer); saving across more than one draft.

## Round 2 reliability: AI request reliability and shared quote matching (FEAT-006)

The golden fixture `tests/fixtures/golden-analysis.json` is unchanged.

- **In-flight guard and cancellation**: the assisted run now lives in `src/app/analysisRunner.ts`. A second click with the same session, revision, profile ID and version and consent sends no request; a different key supersedes the old run. The guard is released only by the run that owns it. Results are checked against the run's identity before staging, so a late response after cancel, supersede, unmount, clear, undo, restore, source change, profile change or local-only selection is dropped silently, with no fallback request.
- **Shared quote matching**: `shared/quoteMatch.ts` replaces `String.includes` on the server and `indexOf` in the browser. Exact unique match in the declared segment first; otherwise NFC, whitespace collapse and curly-quote variants, mapped back to the original text. Ambiguous quotes need review (not staged), absent and out-of-segment quotes are rejected, nothing is fuzzy. Effects: a quote that differs from the source only by spacing or quote style is now accepted and the reviewer sees the original words; a quote that occurs twice is now unsupported on the server too, so the router tries the next provider instead of returning a response the browser would reject.
- **Stricter, not looser**: a `launch` claim in a clause with phase wording ("phase two", "later", "after launch") is rejected as `PHASE_CONFLICT` (before, it was staged as unclear with phase `launch`). No evidence check was relaxed.
- **Staged suggestions**: the bar shows verified and rejected counts, one plain reason per rejection code and a View source button. Rejected claims are never staged, so they never reach apply or bulk confirm.
- **Metrics**: assisted-run duration, status, validation time, accepted and rejected counts and fallback use (browser, in memory, 20 newest) and a JSON log line per request on the server. Neither holds message text, quotes, notes or keys.
- **Tests**: `tests/unit/shared/quoteMatch.test.ts`, `tests/unit/app/analysisRunner.test.ts`, `tests/unit/app/assistedMetrics.test.ts`, `tests/unit/review/ai_staging.test.ts`, `tests/unit/server/outcomes.test.ts` (one test per row of the plan's outcome table), `tests/unit/server/metrics.test.ts`, `tests/integration/ai_regression_pairs.test.ts` and an e2e case for the counts and reasons.
- **Deferred on purpose**: (1) the 5/4/3 s provider budgets with 13 s server and 15 s client deadlines, and (2) the output-token experiments at 800, 1,400 and 2,000 tokens. Both need measured latency and truncation data from real providers, and this sandbox has none, so any change would be a guess. Budgets stay at 4/4/3 s, 12 s server and 14 s client, and the 2,400-token ceiling stays; `server/ai/prompt.ts` is unchanged. Source text is not truncated to save latency. Revisit when production timing data exists (the new metrics are the input for that decision).


## Round 2 reliability: final acceptance, performance and release notes (FEAT-007)

### Fixes found by the restaurant acceptance scenario and the equivalent-amount review
- **"three-page website"**: the tokenizer reads a written number joined to its unit by a hyphen as one word, so the page count was never detected and no page-name question was asked. `scope.ts` now reads `<number word>-<unit>` (for example "three-page") as a page count, which also raises "Which exact pages should be included at launch?". "one-page" stays with the single-page deliverable rule. Digit forms ("3-page") already worked.
- **Equivalent amounts are not competing budgets**: "Rs. 50,000" and "50000 rupees" (same currency, period and value) used to produce "Which budget applies: ... or ...?" between two spellings of one amount. `amountIdentity` in `src/domain/quantities.ts` gives one identity per currency and value ("1.5 lakh" equals "1,50,000" equals "150000"). `groupCandidates` merges equivalent budget candidates into one finding that keeps every quote, so they no longer compete. The question grouping applies the same identity (for decisions added by other paths), and two spellings of one amount stay one question worded for the first. Different amounts, different currencies and different billing periods still compete as before.
- Restaurant scenario tests: `tests/integration/restaurant_acceptance.test.ts` (Website and General profiles, every row of the plan's table, no duplicate questions) and `tests/e2e/restaurant.spec.ts` (both profiles, source highlights, coverage prompts, questions output). No earlier test was changed or weakened. Dark mode and the table reservation widget surface as possible requirements in the coverage panel; "menu" and "map" are confirmed features with evidence; no map provider is named anywhere.

### Intentional golden fixture changes (all rounds, this release)
`tests/fixtures/golden-analysis.json` changed in two feature commits and once here:
1. FEAT-003 (combined questions): `overlap:false` added to every question group; merged groups for BR-08, X-rs and X-same-phase-budget (explained in that section above).
2. FEAT-007 (this commit): case **X-rs** only. The two budget decisions "Rs. 50,000" and "50000 rupees" are now one `AMOUNT_NOT_TIED_TO_BUDGET` decision (id `d-1-2`) quoting "Rs. 50,000" and holding both evidence spans (`spanQuotes` lists both); later decision IDs shift down by one (`d-1-3` is the launch date gap, `d-1-4` acceptance). The question group changed from "Which budget applies: ... or ...?" to "Is \"Rs. 50,000\" the budget for this project, or a different amount?". No other case changed.

### Performance (`npm run perf`, run alone; Node on the sandbox, 15 runs after one warm-up)
Targets: under 100 ms ordinary local analysis, under 300 ms reference stress case, interactive review within 500 ms. These are targets, not guarantees. Timing and work counts are printed in two tables because timing is noisy and counts are exact. Allocation proxies are token-array slices, token references copied, and array scans (all 0 on the 10,000 character inputs; the small cases copy a handful of tokens).

| case | before median / p95 ms (FEAT-001 baseline) | after median / p95 ms |
|---|---|---|
| money "₹1 to ₹2, " x2500 | 2.85 / 7.43 | 3.30 / 7.86 |
| money x5000 | 5.53 / 6.92 | 4.95 / 7.74 |
| money x10000 (reference stress) | 8.16 / 9.32 | 8.42 / 16.15 |
| site+map x10000 | 5.86 / 8.69 | 6.31 / 9.12 |
| "map " x10000 | 2.83 / 5.02 | 3.44 / 4.60 |
| single letter x10000 | 1.16 / 1.29 | 1.09 / 1.17 |
| grouping 51 / 101 / 201 / 401 decisions | 0.13/0.28, 0.17/1.94, 0.24/0.27, 0.59/0.83 | 0.15/0.24, 0.21/0.26, 0.36/0.40, 0.71/1.64 |
| cafe example (142 chars) | not measured | 0.32 / 0.44 |
| restaurant case, Website / General | not measured | 0.74 / 0.87, 0.61 / 1.11 |
| repeated phrase 10,000 chars | not measured (ad hoc about 25-45 ms in FEAT-002) | 6.45 / 10.60 |
| dense currency ranges 10,000 chars | not measured | 9.13 / 16.36 |
| 400 competing dates (9,065 chars, 401 decisions) | not measured | 8.86 / 12.80 |
| feature list 10,000 chars | not measured | 4.87 / 7.94 |
| "with" cue phrases 10,000 chars | not measured | 3.12 / 4.19 |
| interactive review (commit, questions, coverage, two outputs): restaurant | not measured | 0.18 / 0.28 |
| interactive review: phrases 10,000 / features 10,000 / 400 dates | not measured | 0.18/0.36, 0.03/0.07, 1.42/2.16 |

Every case is far inside the targets (worst analysis median 9.13 ms, worst p95 16.36 ms; worst interactive review p95 2.16 ms). The earlier rows moved within run-to-run noise, so the new feature extraction, coverage and question-grouping work added no measurable cost. A larger "before" run for the new cases is not possible because those paths did not exist at the baseline commit. Work counts for the new cases are recorded by `tests/integration/perf_work.test.ts` bounds and by the bench output.

### Keyboard, dialog focus and mobile checks (`tests/e2e/accessibility.spec.ts`)
Checked in Chromium: no horizontal overflow at 320 and 390 px in the request, review list, review item, review source, all output modes and the privacy dialog; the privacy and consent dialogs take focus on open, keep Tab and Shift+Tab inside, close on Escape and return focus to the control that opened them; analyze and view output work by keyboard alone. No defect was found, so no layout or focus code changed. The Privacy link is only shown in the request view by design.

### Copy
Em dashes were removed from the privacy dialog, review banners, question editor and inspector text. The README privacy and recovery text was checked against shipped behavior and the verification summary was brought up to date. Engine reason strings that contain em dashes are stored in the golden fixture and were left alone.

### Features shipped in this release (Round 2 reliability)
Unfamiliar requirement coverage and manual follow-up (FEAT-002); combined related questions (FEAT-003); whole-review undo and reversible re-analysis (FEAT-004); opt-in device draft recovery (FEAT-005); AI request lifecycle, shared quote matching, verified and rejected counts, metrics (FEAT-006); restaurant acceptance, equivalent amounts, hyphenated page counts, perf bench, accessibility checks and docs (FEAT-007).

### Review fixes (Round 2)
- Evidence check restored: an AI claim's `value` is grounded in the quoted span alone (plus the closed `field` name). The model-chosen `subject` no longer counts as support, so `quote: "map"`, `subject`/`value` "Stripe checkout" is rejected as `UNSUPPORTED_QUOTE_VALUE`. Regression tests fail if `anchor.ts` is reverted.
- `PHASE_CONFLICT` only looks at the sub-clause around the quote (bounded by commas, semicolons, colons and "and/but/then/while"), so "We want a blog now and will review feedback later." keeps the blog claim. A later cue in the quote's own sub-clause still rejects a launch claim.
- Phase-two wording accepts "phase-two", "phase-2" and "second-phase" for `phase_two` claims.
- Opting in to saving while a stored draft was not restored still asks before the first save replaces it, because that draft may be another tab's live draft (the two-tab e2e depends on this). The prompt now says the saved draft is "from another tab or an earlier visit" instead of blaming another tab.
- `fallbackUsed` (server log and client metric) is true only when another provider was actually attempted first. The router records `<PROVIDER>_ATTEMPTED` diagnostics; an unconfigured or cooling-down Groq is no longer counted as a fallback.
- Golden fixtures: unchanged.

### Review fixes (Round 2, v2)
- Closed the phase deferral gap left by the sub-clause narrowing. A launch claim is now rejected as `PHASE_CONFLICT` when the deferral cue sits in a cue-only fragment after a boundary ("Payments, later.", "Add a blog: phase two.", "Add a blog, but later.") or ends a bare coordinated list ("Build the blog and payments later."). A fragment with its own verb ("and will review feedback later", ", and we will revisit pricing later") is a separate statement, so "We want a blog now and will review feedback later." still anchors. Rejection was chosen over an `unclear` downgrade because the anchorer has no such outcome; a rejected claim is simply not staged and the local engine still sees the text.
- Tests in `ai_regression_pairs.test.ts` cover the trailing and coordinated cases and fail if `anchor.ts` is reverted.
- Not changed: a response from an older server without `*_ATTEMPTED` diagnostics reports `fallbackUsed: false`. This only affects mixed-version deploys and the metric is diagnostic, so no compatibility shim was added.

### Deferred and why
- 5/4/3 s provider budgets with 13 s server and 15 s client deadlines, and 800/1,400/2,000 output-token experiments: they need real provider latency and truncation data and the sandbox has none. Current 4/4/3 s, 12 s, 14 s and 2,400 tokens stay.
- Side-by-side resolver for competing values: the combined question and the pair-dispute flow cover the need; a visual resolver would be a new UI surface without evidence it is needed.
- Loading another tab's newer draft in place, and multiple saved drafts (FEAT-005).
- Non-English grammar for feature phrases (English only; mixed-language input still discloses limited coverage).
- Currency conversion: amounts are compared for identity only, never converted.
