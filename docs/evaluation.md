# Evaluation & Verification Notes (Hybrid Round 2)

Current totals: 452 Vitest tests in 33 files (`npm test`) and 46 Playwright tests in 12 specs (`npm run test:e2e`). Performance numbers against the targets are in `docs/changes.md` (FEAT-007 section); `npm run perf` regenerates them and `PERF_OUT=<file>` saves the tables.

## Test Suites

- **Unit: rules, reducer, server router** (`tests/unit/`):
  - `rules/engine.test.ts`: input validation, code points, leap years, profile schema validation, polarity, timing, ownership, fallback segmenter, mixed language, prompt-injection safety.
  - `review/reducer.test.ts`: reducer guards, inline edit space preservation, clear/session isolation, dispute pairing, hidden prompts, question reordering.
  - `server/router.test.ts`: Groq OK, Groq timeout → Gemini OK, Groq 500 → Gemini 429 (`Retry-After` cooldown) → OpenRouter OK, terminal policy/refusal stop, OpenRouter HTTP-200 error envelope, unconfigured keys (0 calls), app daily cap (0 extra calls).
- **Integration** (`tests/integration/`):
  - `flow.test.ts` & `score.test.ts`: all 30 synthetic `BR-01`–`BR-30` fixtures.
  - `evidence.test.ts`: P0 mid-clause & contraction negation, profile staleness (`Website → General`), asset deadline vs project objective, and equipment rental Razorpay demo.
  - `hybrid.test.ts`: quote anchoring, wrong segment / fabricated quote / ambiguous duplicate / negated polarity rejection, conditional downgrade, provenance merging without duplication, concurrent edit preservation, and stale async run discarding.
  - `qa_blockers.test.ts` (10), `qa_round2_p0.test.ts` (22), `qa_round2_p1.test.ts` (30), `qa_round2_p2.test.ts` (9): exact QA-report inputs with paired positive and negative controls, asserted through analysis, bulk confirm, and formatted output. The P2 tests pass a fixed `today` for deterministic past-date checks.
- `restaurant_acceptance.test.ts`: plan section 10 scenario in Website and General profiles (scope, dependencies, money, timing, exclusions, clarification, no duplicate questions). `equivalent_amounts.test.ts`: equivalent amount spellings never compete.
- **Playwright E2E** (`tests/e2e/`):
  - `restaurant.spec.ts`: the restaurant scenario in both profiles with highlights, coverage prompts and questions output. `accessibility.spec.ts`: 320 and 390 px overflow checks, dialog focus trap and restore, keyboard journey.
  - `journey.spec.ts`: 3-view café flow, blocked checklist before approval, exact clipboard copy, stale guard & cancel recovery.
  - `recovery.spec.ts`: denied clipboard fallback, empty/invisible & >10,000 code-point rejection, lossless cancel on New request.
  - `privacy.spec.ts`: local-mode literal `<b>SALE</b>` rendering and zero outbound requests carrying source markers.
  - `assisted.spec.ts`: zero requests before consent or after Keep it local, fallback banner keeping local review ready, and staged proposal display.

## Round 3 Commitments (Preserved)

1. Automatic conflict grouping and resolution across equivalent values and competing quotes for the same milestone.
2. Dependency-aware question ordering and deduplication merged by resolution key.
3. Evidence-aware revision tracking preserving unaffected approvals/edits across changed sources.
