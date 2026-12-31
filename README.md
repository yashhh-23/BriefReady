# BriefReady

**Local-first, evidence-backed freelance request reviewer and brief builder (Round 2).**

BriefReady lets a freelancer paste a real client message, inspect every extracted claim against exact verbatim quotes, resolve ambiguities or exclusions, and copy a trustworthy brief, deliverables checklist, or short client reply — entirely in the browser with no sign-in, server, database, or external AI API.

---

## Key Features

- **Immutable source & UTF-16 evidence spans:** Stores the exact textarea value verbatim (up to 10,000 Unicode code points; blocks empty, whitespace-only, and invisible-only input without silent truncation). Every highlight and quote uses half-open UTF-16 `[start, end)` offsets.
- **Deterministic client-side analysis:** Zero remote inference. Uses `Intl.Segmenter` with a conservative line/punctuation fallback (`src/adapters/segmentation.ts`) and four modular rule families (`polarity`, `scope`, `time`, `ownership`) driven by Zod-validated profiles (`general.json`, `website.json`).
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

- **100% browser-side processing.** No user message, note, or answer is sent to any server, URL, log, analytics service, or persistent storage (`localStorage` / `sessionStorage`).
- **No remote fonts or third-party assets.** Uses system fonts and an inline SVG favicon.
- **Plain-text rendering only.** Pasted HTML markup (e.g., `<b>SALE</b>`) is rendered literally as escaped text; instruction-like prompt text is flagged (`PROMPT_INSTRUCTION_IGNORED`) and treated as untrusted content.
- **Content Security Policy:** Configured in both [index.html](index.html) and [vercel.json](vercel.json) (`default-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `form-action 'none'`).
- **Tab-scoped session:** Drafts live only in the current browser tab. Refreshing loses unsaved work; a `beforeunload` warning and inline Clear confirmation protect against accidental loss.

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
├── adapters/       clipboard.ts, segmentation.ts            (isolated browser capabilities)
└── styles/         tokens.css, layout.css

tests/
├── fixtures/       requests.json (30 synthetic BR-01..BR-30 cases), profiles/invalid.json
├── unit/           rules/engine.test.ts, review/reducer.test.ts
├── integration/    flow.test.ts, score.test.ts
└── e2e/            journey.spec.ts, recovery.spec.ts, privacy.spec.ts

docs/               architecture.md, evaluation.md, changes.md
.github/workflows/  ci.yml
```

See [docs/architecture.md](docs/architecture.md), [docs/evaluation.md](docs/evaluation.md), and [docs/changes.md](docs/changes.md) for deeper technical notes.

---

## Getting Started

**Prerequisites:** Node.js `>= 20` (pinned to `24` in `.nvmrc`) and npm.

```bash
npm install
npm run dev         # Start local Vite dev server (http://127.0.0.1:5173)
```

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server with hot reload |
| `npm run typecheck` | Run strict TypeScript check (`tsc --noEmit`) |
| `npm run lint` | Run ESLint including architectural import-boundary rules |
| `npm run test` | Run Vitest unit, integration, and 30-fixture benchmark tests |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run build` | Typecheck and produce static production bundle in `dist/` |
| `npm run preview` | Serve `dist/` locally on `http://127.0.0.1:4173` |
| `npm run test:e2e` | Run Playwright E2E tests against the production preview build |

To run Playwright E2E tests for the first time:

```bash
npx playwright install chromium
npm run test:e2e
```

---

## Verification Summary (Round 2)

- **TypeScript (`npm run typecheck`):** 0 errors (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`)
- **ESLint (`npm run lint`):** 0 errors, 0 warnings
- **Vitest (`npm run test`):** 4/4 test files, 33/33 tests passed
  - Fixture anchor match rate (`BR-01`–`BR-30`): **64/64 (100.0%)**
  - Essential open-topic recall: **33/33 (100.0%)**
  - Exclusions leaking into checklist tasks: **0**
- **Production build (`npm run build`):** Built cleanly to `dist/` (~109 kB gzipped JS)
- **End-to-end browser QA:** Verified locally across desktop and `375×812` mobile viewports with zero console errors or failed network requests.

---

## Known Limitations & Round 3 Roadmap

- Automatic rules target short English general-project and website requests; mixed-language or complex prose discloses limited coverage and remains fully taggable manually.
- Drafts live only in the current tab (no server or `localStorage` persistence).
- Source edits trigger a full re-check (all approvals reset to `pending`).

Planned **Round 3** upgrades built on the Round 2 baselines:
1. **Automatic conflict detection** for incompatible page counts and launch dates within the same scope and milestone.
2. **Prioritised, deduplicated client questions** merged by resolution key and ranked by delivery impact.
3. **Evidence-aware revision tracking** preserving unaffected approvals/edits across client replies while reopening changed or ambiguous items.

---

## Credits

Team Haridas · Yash Amul Dedhia · BuildWithBold Hackathon (Round 2).
