<div align="center">

# BriefReady

**Turn a client message into a project brief, a checklist and the questions worth asking next.**

[**Open BriefReady ↗**](https://briefready-sigma-nine.vercel.app/) · [Try the café example](#try-the-café-example) · [Run locally](#run-locally) · [Architecture](docs/architecture.md)

Local review runs in your browser. No sign-in or API key required.

</div>

[![BriefReady highlights “one-page site” in the original café message beside the matching review decision. Open the live app.](docs/images/evidence.jpg)](https://briefready-sigma-nine.vercel.app/)

## Try the café example

> Build a one-page site for our café with a menu and a map. We’ll send the photos. Make it modern and launch ASAP. No online ordering at launch.

A freelancer can start building the map. Can they promise a launch date? Who supplies the prices? BriefReady connects each finding to the client's words so you can check the scope before you reply.

1. [Open the app](https://briefready-sigma-nine.vercel.app/), select **Use café example**, leave **Local only** selected and click **Review request**.
2. Select a finding to see its exact quote. After checking the five supported items, choose **Confirm all evidence-backed items**.
3. Open **View draft & reply**. Switch between **Client questions**, **Project brief**, **Deliverables** and **Brief + questions**. Copy the version you need.

| What the client said | What goes into the review |
| --- | --- |
| “a one-page site … with a menu and a map” | Three deliverables |
| “We’ll send the photos” | The client supplies photos. Menu ownership stays open. |
| “No online ordering at launch” | An explicit exclusion from launch scope |
| “modern” and “ASAP” | Ask for a visual reference and a launch date. Also ask how the client will approve the work. |

| Start with the original message | Leave with four specific questions |
| :---: | :---: |
| [![Request screen with the café message and local mode selected](docs/images/request.jpg)](docs/images/request.jpg) | [![Client questions about the menu, launch, approval and style](docs/images/questions.jpg)](docs/images/questions.jpg) |

## Preview a client answer

Select **Client questions → Edit & reorder → Preview answer** on the first question. Try the hypothetical reply *“I’ll send the menu by 10 March 2027.”* and click **Preview changes**.

The simulator proposes a menu supplier and a menu deadline. **The website launch date stays open.** A hypothetical answer cannot be applied. For a real reply, switch to **Paste an actual client reply**, review the changes and confirm the proposed findings after applying.

[![Local simulator preview showing a proposed menu deadline, the resolved provider question and three remaining decisions](docs/images/answer.jpg)](docs/images/answer.jpg)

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
