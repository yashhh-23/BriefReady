# BriefReady

**Local-first, evidence-backed freelance request reviewer and brief builder (Round 2).**

[Open Live App](https://briefready-sigma-nine.vercel.app/) · [Key Features](#key-features) · [Privacy & Security](#privacy--security-boundary) · [Getting Started](#getting-started) · [Architecture](docs/architecture.md)

BriefReady lets a freelancer paste a real client message, inspect every extracted claim against exact verbatim quotes, resolve ambiguities or exclusions, and copy a trustworthy brief, deliverables checklist, or short client reply. There is no sign-in and no database.

![BriefReady highlights ASAP in the original client request beside the evidence inspector and proposed launch-date question.](docs/images/review.png)

<details>
<summary><strong>Preview the combined brief &amp; client questions output</strong></summary>

![Combined BriefReady output showing confirmed scope, client responsibilities, exclusions, and four open client questions.](docs/images/brief.png)

</details>

## Two modes

| Mode | What runs | What leaves the browser |
| --- | --- | --- |
| **Local only** (default) | The deterministic rule engine in the browser. | Nothing. No request is made. |
| **AI-assisted** (opt-in, consent each review) | The same local engine, plus a request to the same-origin serverless function `POST /api/analyze`, which forwards the message to an AI provider. | The pasted message text goes to the BriefReady server and then to one of Groq, Gemini, or OpenRouter. |

AI suggestions are only proposals. Each one must quote the source verbatim and pass the same evidence checks as local findings before it can be applied, and it never replaces a local decision on its own. If the endpoint is unconfigured, rate limited, times out, or fails, the app keeps the local review.

---

## Key Features

- **Immutable source & UTF-16 evidence spans:** Stores the exact textarea value verbatim (up to 10,000 Unicode code points; blocks empty, whitespace-only, and invisible-only input without silent truncation). Every highlight and quote uses half-open UTF-16 `[start, end)` offsets.
- **Deterministic client-side analysis:** The local engine makes no remote calls. Uses `Intl.Segmenter` with a conservative line/punctuation fallback (`src/adapters/segmentation.ts`) and four modular rule families (`polarity`, `scope`, `time`, `ownership`) driven by Zod-validated profiles (`general.json`, `website.json`).
- **Safety-first commitments:** Every automated suggestion starts `pending`. Explicit exclusions (e.g., *"No online ordering at launch"*) are routed strictly to **Out of scope** and can never leak into the deliverable checklist. Missing fields carry a reason and **never** fabricate quotes.
- **Human-in-the-loop review workbench:**
  - Click any decision or quote chip to highlight the exact span and inspect its enclosing clause.
  - Accept, reopen, mark unclear, toggle included ↔ excluded, dismiss (reversible), split combined items, or merge duplicates.
  - Pair two competing statements (e.g., conflicting page counts or dates) and mark them **disputed** into one unclear decision.
  - Manually highlight and tag missed phrases directly from the source.
  - Edit wording inline (automatically clears approval so edits must be re-verified) and keep internal private notes that never export.
- **Editable, reorderable client questions:** Fixed Round 2 category order (`scope → dependencies → timing → acceptance → preferences`), displays first 5 with toggle to show all, inline text editing, prompt hiding (underlying field remains visibly open in the brief), and keyboard-accessible **Up / Down** reordering.
- **Single plain-text formatter & clipboard recovery:** `formatOutput()` produces byte-for-byte identical text for both the live preview and clipboard copy across 4 modes (**Brief + questions**, **Brief only**, **Checklist**, **Questions only**). If clipboard access is denied, a pre-selected plain-text `<textarea>` appears for manual copy (`Ctrl+C` / `Cmd+C`).
- **Stale-source protection:** Editing the source after analysis marks outputs stale immediately and disables copying until you either **Cancel change** (restores the snapshot) or **Re-run review** (creates a fresh revision with all items reset to `pending`).

---

## Privacy & Security Boundary

- **Local only mode is 100% browser-side.** No message, note, or answer is sent anywhere, and nothing is written to `localStorage` / `sessionStorage`. The only thing that can be stored on your device is the opt-in draft described below.
- **AI-assisted mode sends the pasted message** to `/api/analyze` and on to the first available provider. It only starts after you accept the consent dialog, and choosing "Keep it local" sends nothing. API keys exist only in server environment variables, never in the client bundle.
- **No remote fonts or third-party assets.** Uses system fonts and an inline SVG favicon.
- **Plain-text rendering only.** Pasted HTML markup (e.g., `<b>SALE</b>`) is rendered literally as escaped text; instruction-like prompt text is flagged (`PROMPT_INSTRUCTION_IGNORED`) and treated as untrusted content.
- **Content Security Policy:** Configured in both [index.html](index.html) and [vercel.json](vercel.json) (`default-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `form-action 'none'`).
- **Memory-only by default:** Drafts live only in the current browser tab. Refreshing loses unsaved work; a `beforeunload` warning and inline Clear confirmation protect against accidental loss.
- **Opt-in draft recovery (off by default):** The **Save drafts on this device** checkbox stores one draft per browser profile in IndexedDB (database `briefready-drafts`). Nothing is written, and no database is created, before you tick it. Saved: the message, the analysed message, project type and version, review decisions with their evidence ranges, approved and edited wording, hidden questions, question overrides and order, output mode, possible-requirement prompts and ignored IDs. Never saved: private notes, AI consent, AI suggestions, undo history, keys or network state. Saves run 750 ms after the last change and "Saved on this device" appears only after the storage transaction completes. A draft expires 24 hours after the last successful save and is purged when the app opens. On reopening, BriefReady offers **Restore** or **Delete and start fresh** without showing any message text. Restore always opens a local review in a fresh session, with no consent and no AI call. If the profile version changed, only the message is restored, as an unreviewed draft. Corrupt records are rejected and removed. Unticking the box, deleting, or starting a new request cancels any pending save and deletes the record; if deletion fails, the app says the draft may still be on the device. If two tabs save, a tab that has not seen the newer draft asks before replacing it. If storage is unavailable, the review stays in memory and **Retry saving** is offered. Do not enable it on a shared or public computer.

---

## Architecture & Module Boundaries

Enforced via ESLint `no-restricted-imports` rules in [eslint.config.js](eslint.config.js):

```text
src/
├── app/            App.tsx, ReviewProvider.tsx
├── domain/         types.ts, evidence.ts, invariants.ts     (no UI, browser, or profile imports)
├── profiles/       general.json, website.json, schema.ts    (Zod-validated bundled JSON)
├── engine/         analyze.ts, segment.ts, tokenize.ts,
│                   group.ts, classify.ts, gaps.ts
│   └── rules/      polarity.ts, scope.ts, time.ts, ownership.ts
├── review/         actions.ts, reducer.ts, selectors.ts     (pure state transitions, no React)
├── outputs/        brief.ts, questions.ts, format.ts        (single formatter for preview + copy)
├── features/       intake/, source/, decisions/, editor/, preview/
├── adapters/       clipboard.ts, segmentation.ts, analysisClient.ts  (isolated browser capabilities)
└── styles/         tokens.css, layout.css

api/analyze.ts      Vercel serverless function (POST /api/analyze)
server/ai/          config, policy, prompt, schema, router, providers/{groq,gemini,openrouter}
shared/analysis.ts  request/response types shared by client and server

tests/
├── fixtures/       requests.json (30 synthetic BR-01..BR-30 cases), profiles/invalid.json
├── unit/           rules/engine.test.ts, review/reducer.test.ts, server/router.test.ts
├── integration/    flow, score, evidence, hybrid, qa_blockers, qa_round2_p0, qa_round2_p1, qa_round2_p2
└── e2e/            journey, recovery, privacy, assisted (.spec.ts)

docs/               architecture.md, evaluation.md, changes.md
.github/workflows/  ci.yml
```

See [docs/architecture.md](docs/architecture.md), [docs/evaluation.md](docs/evaluation.md), and [docs/changes.md](docs/changes.md) for deeper technical notes.

---

## Getting Started

**Prerequisites:** Node.js `>= 20` (pinned to `24` in `.nvmrc`) and npm.

```bash
npm install
npm run dev         # Vite dev server (http://127.0.0.1:5173), Local only mode
```

Plain `npm run dev` serves only the static app. It has **no `/api/analyze` route**, so AI-assisted mode falls back to the local review there. To exercise the AI endpoint locally, run the app through the Vercel function runtime:

```bash
cp .env.example .env.local     # then fill in at least one provider key; never commit this file
npx vercel dev                 # serves the app and api/analyze.ts together
```

### Environment variables (server only, names only)

Defined in [.env.example](.env.example) and read by [server/ai/config.ts](server/ai/config.ts). Set them in `.env.local` for `vercel dev`, or in the Vercel project settings for deployments. Never prefix them with `VITE_` and never commit values.

| Name | Purpose |
| --- | --- |
| `GROQ_API_KEY`, `GROQ_MODEL` | Groq credentials and model (the model has a default in `.env.example`) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini credentials and model (the model has a default in `.env.example`) |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | OpenRouter credentials and model (the model has no default; both are required to enable it) |
| `ALLOWED_ORIGIN` | Comma-separated origins allowed to call `/api/analyze`; empty means same host only |
| `DAILY_AI_REQUEST_CAP` | Per-instance daily request cap (default `200`) |

A provider is enabled only when both its key and model are set. With none enabled, the endpoint reports `unconfigured` and the app continues locally.

### Provider order

The router tries enabled providers one at a time in a fixed order: **Groq, then Gemini, then OpenRouter**. A provider that fails recoverably (timeout, 5xx, 429) is skipped and the next one is tried. Refusals and policy blocks stop the chain. Per-provider budgets are 4 s, 4 s, and 3 s inside a 12 s server deadline.

### Known limitation: in-memory quotas

The daily cap and provider cooldowns live in process memory (`server/ai/policy.ts`). Each serverless instance counts separately and counters reset on cold start, so they are defense in depth only. Use Vercel WAF rate limiting and provider-side quotas for real limits. No shared store is implemented.

The daily allowance is charged once, right before the first real provider attempt. Requests that only meet provider cooldowns make no provider calls, do not consume allowance, and return a temporary `rate_limited` state (`PROVIDERS_COOLING_DOWN`). If a provider returns claims whose quotes are not verbatim in the source (and no gaps), the router tries the next provider; the browser still re-verifies every quote.

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server with hot reload (no `/api/analyze`) |
| `npm run typecheck` | Strict TypeScript check of the client (`tsc --noEmit`) |
| `npm run typecheck:server` | Strict TypeScript check of `api/`, `server/`, `shared/` |
| `npm run lint` | ESLint including architectural import-boundary rules |
| `npm test` | Vitest unit and integration tests |
| `npm run test:watch` | Vitest in watch mode |
| `npm run build` | Typecheck client and server, then build `dist/` |
| `npm run preview` | Serve `dist/` on `http://127.0.0.1:4173` |
| `npm run test:e2e` | Playwright tests against the production preview build |
| `npm run perf` | Benchmark (median and p95, work counts); run it alone |

First run of the browser tests:

```bash
npx playwright install chromium
npm run test:e2e
```

CI runs: `npm ci`, lint, typecheck, typecheck:server, test, build, then Playwright (see [.github/workflows/ci.yml](.github/workflows/ci.yml)).

---

## Verification Summary (Round 2 reliability release)

- **Vitest (`npm test`):** 471 tests in 34 files, including the 30-fixture benchmark, the golden analysis snapshot, the restaurant acceptance scenario (Website and General), the readiness review & correction regressions, the Client Response Simulator tests, and the QA regression files.
- **Playwright (`npm run test:e2e`):** 48 tests in 13 spec files (chromium), including consent and fallback flows, draft recovery, coverage, grouped questions, café follow-up/withdrawal, vague website prompts, Client Response Simulator journeys, 320 and 390 px layout and dialog focus.
- **Performance (`npm run perf`):** every benchmark case is far inside the targets (under 100 ms ordinary analysis, under 300 ms stress, review interactive within 500 ms). Numbers are in [docs/changes.md](docs/changes.md).
- **Lint, `typecheck`, `typecheck:server`, `build`:** all pass.

---

## Known Limitations & Deferred Work

- Automatic rules target short English general-project and website requests; mixed-language or complex prose discloses limited coverage and remains fully taggable manually.
- Drafts live only in the current tab unless you opt in to saving on this device (IndexedDB, 24 hours, one draft per browser profile). There is no server storage and no `localStorage` copy. A restored draft keeps the 24-hour window from its next save, and private notes are not recoverable.
- AI quota and cooldown state is per serverless instance (see above).
- A date earlier than today raises a nonblocking `PAST_DATE` warning; it never blocks a historical brief. The warning appears in the source pane only; the brief and copied text carry no marker.
- Conflict questions (an item both included and excluded) are generated at export time, so they cannot be edited, hidden or reordered; resolve the conflicting rows instead.
- Source edits trigger a full re-check (all approvals reset to `pending`).

Deferred (reasons in [docs/changes.md](docs/changes.md)): longer AI timeouts and output-token experiments (no real provider data), a side-by-side resolver for competing values, restoring another tab's newer draft in place, multiple saved drafts, and non-English feature phrases.

---

## Credits

Team Haridas · Yash Amul Dedhia · BuildWithBold Hackathon (Round 2).
