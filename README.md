<div align="center">

# BriefReady

**Turn a client message into a project brief, a checklist and the questions worth asking next.**

[**Try BriefReady ↗**](https://briefready-sigma-nine.vercel.app/) · [Preview a reply](#preview-a-reply) · [Run locally](#run-locally) · [Architecture](docs/architecture.md)

Local review runs in your browser. No account or API key required.

</div>

[![Typing a café request, reviewing its source evidence, confirming five findings and opening the deliverables and four client questions](docs/images/review.gif)](https://briefready-sigma-nine.vercel.app/)

*Recorded in Local only mode on the [live app](https://briefready-sigma-nine.vercel.app/). [Read the resulting brief](docs/images/brief.jpg) or [view the four questions](docs/images/questions.jpg).*

## Try the café example

> Build a one-page site for our café with a menu and a map. We’ll send the photos. Make it modern and launch ASAP. No online ordering at launch.

The café owner promised photos. Who supplies the menu and prices? BriefReady lets you check the exact words behind each finding before you agree to the work.

1. Choose **Use café example** and **Review request**. Select a finding to highlight its source.
2. Check the five supported findings. The page, menu and map belong on the checklist. The client supplies photos. Online ordering stays out of launch scope.
3. Choose **Confirm all evidence-backed items** and **View draft & reply**. Edit the four questions about the menu, launch date, approval and visual style, then copy your reply.

<details>
<summary><strong>Explore the workflow in four screenshots</strong></summary>

| 01 · Client request | 02 · Evidence review |
| :---: | :---: |
| [![Café message in the request editor](docs/images/request.jpg)](docs/images/request.jpg) | [![Highlighted source phrase alongside review decisions](docs/images/evidence.jpg)](docs/images/evidence.jpg) |
| **03 · Project brief** | **04 · Client questions** |
| [![Confirmed scope, responsibilities, exclusions and pending decisions](docs/images/brief.jpg)](docs/images/brief.jpg) | [![Four questions ready to copy](docs/images/questions.jpg)](docs/images/questions.jpg) |

</details>

## Preview a reply

**“I’ll send the menu by 10 March 2027.”** Does that settle the launch date?

Open **Client questions → Edit & reorder → Preview answer** on the menu question. Enter the reply in hypothetical mode and select **Preview changes**.

[![Typing a hypothetical answer into the simulator. The preview adds a menu deadline, identifies the supplier and leaves three decisions open.](docs/images/reply.gif)](docs/images/answer.jpg)

The local simulator assigns 10 March to the **menu**. The **website launch** stays open alongside design and approval. [Inspect the full preview](docs/images/answer.jpg).

Hypothetical replies leave the draft untouched. For a real reply, choose **Paste an actual client reply**, check the changes, apply the reply and review the proposed findings.

## What happens when the request is messy?

- **Conflicting scope.** Try “Build a website with 3 pages. We want 5 pages at launch.” Compare the quotes and ask one question about the count before committing to either value.
- **Missing features.** Check the coverage prompts or select an overlooked phrase in the source and add it manually.
- **Changing requirements.** Editing the source blocks copying until you cancel or rerun the review. Reanalysis resets approvals. Undo restores the previous review.
- **Too many questions.** Edit, reorder or hide individual prompts. A hidden question stays open in the brief until the underlying decision is resolved.

BriefReady accepts one message of up to 10,000 Unicode code points. Short English requests work best. Check unusual feature names, complex conditions and mixed-language messages manually.

## How it works

The local engine extracts candidate facts, keeps their positions in the source, reconciles corrections and groups related findings. The selected **Website** or **General** profile determines which missing details to ask about. The editor and clipboard use the same review state.

| Location | Responsibility |
| --- | --- |
| [src/app](src/app) · [src/features](src/features) | React workspace, source highlights, review controls and reply preview |
| [src/domain](src/domain) · [src/profiles](src/profiles) | TypeScript decision types, evidence checks and Zod-validated project profiles |
| [src/engine](src/engine) | Extraction, reconciliation, coverage, gap detection and AI suggestion comparison |
| [src/review](src/review) · [src/outputs](src/outputs) | Decision state, grouped questions and plain-text formatting |
| [src/storage](src/storage) · [src/adapters](src/adapters) | Opt-in recovery and browser integrations |
| [api/analyze.ts](api/analyze.ts) · [server/ai](server/ai) · [shared](shared) | Vercel endpoint, provider routing and shared contracts |
| [tests](tests) | Fixtures, unit tests, integration tests, browser journeys and benchmarks |

### Data and privacy

**Local only** is the default. Analysis and answer previews run in the browser. Draft saving is off by default. If enabled, one draft is stored in IndexedDB and expires 24 hours after the last successful save. Private notes, AI consent and undo history are excluded. Avoid enabling recovery on shared devices.

**AI-assisted** asks for consent before sending the request through `POST /api/analyze` to configured external providers. Recoverable failures can route the same message to another provider in order of preference — Groq, Gemini, then OpenRouter. Suggestions need verifiable source quotes and reviewer approval. Local review remains available if providers fail. Remove sensitive client information before opting in.

## Run locally

Use Node.js 24 (pinned in [`.nvmrc`](.nvmrc)) and npm.

```bash
git clone https://github.com/yashhh-23/BriefReady.git
cd BriefReady
npm ci
npm run dev
```

Open the URL printed by Vite. The local workflow works without credentials. The Vite development server alone does not serve the AI endpoint.

<details>
<summary><strong>Enable optional AI assistance</strong></summary>

Copy [`.env.example`](.env.example) to `.env.local` and configure at least one provider. Keep credentials server-side. Never commit them or use a `VITE_` prefix for secrets.

| Provider | Server environment | Default model |
| --- | --- | --- |
| Groq | `GROQ_API_KEY`, optional `GROQ_MODEL` | `openai/gpt-oss-20b` |
| Gemini | `GEMINI_API_KEY`, optional `GEMINI_MODEL` | `gemini-2.5-flash` |
| OpenRouter | `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` | Explicit model required |

Run `npx vercel dev` to serve the frontend and API together. For deployment, set the same variables in Vercel. Leave `ALLOWED_ORIGIN` empty for same-host requests. The daily request cap and provider cooldowns are held in memory per serverless instance. They do not enforce a shared global spending limit.

See [server configuration](server/ai/config.ts) and [deployment settings](vercel.json).

</details>

## Verify the build

```bash
npm run lint
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm run perf
```

The build checks both frontend and server TypeScript. Vitest exercises the rules and review state, Playwright covers browser workflows, and the performance suite measures local processing. The [30 sample requests](tests/fixtures/requests.json) make the expected evidence and missing topics inspectable.

[Evaluation notes](docs/evaluation.md) · [Design decisions](docs/changes.md) · [CI workflow](.github/workflows/ci.yml)

---

Built by **Yash Amul Dedhia** · Team Haridas · BuildWithBold Hackathon

[**Try BriefReady with your own request ↗**](https://briefready-sigma-nine.vercel.app/)
