<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Daily workflow

In this project, the tasks are divided in days specified at the FDE course website. Each day will work like this:

1. The user will send the raw requirements from a specific task, that will be refined using /refine-issue until the user approves. When they do, a ticket in Linear will be created with Title, Overview and Acceptance Criteria / Criterion;
2. Each Linear ticket goes through /pr-loop, and the final merge will always be made by the user.
3. 1 and 2 will be repeated until the day ends.
4. At the end of the day, /repo-overview Day N reviews the whole repository.
5. Then, /issues-overview Day N sorts what it found and proposes issues. Those are created only when the user approves.

## Principles

- Keep it simple: the fewest concepts, abstractions and lines that meet the acceptance criteria. No speculative scaffolding.
- Validate at every boundary (requests, model output, files, the database). Fail loudly; don't salvage malformed input.
- Type things so that invalid states can't be written, or are rejected when parsed.

## Company brain

`brain/` holds short, reviewed notes on the product, our decisions, the customer and our style, for the people and agents who build WorkBot.

- Before you work, read the index, `brain/README.md`, then the notes your task touches.
- Cite the note you relied on in your spec, pull request or answer, and a decision by its number, such as "`brain/architecture/decisions.md`, D8".
- When a note and the code disagree, trust the code, and say so, so the note gets fixed.
- It isn't the knowledge base. `content/knowledge/` holds the customer's documents, which WorkBot's assistant answers from. The assistant never reads the brain, so nothing in `src/` or `cli/` may.

## Where each CLI reads the policy

Claude Code, Codex and OpenCode follow the same rules. The `AGENTS.md` files, here and in the folders, are the only place to write them, and `.claude/skills` is the only place for skills. The rest points there:

|              | Claude Code                                    | Codex                                            | OpenCode                                   |
| ------------ | ---------------------------------------------- | ------------------------------------------------ | ------------------------------------------ |
| Instructions | `CLAUDE.md`, one line that imports `AGENTS.md` | `AGENTS.md`, up to `project_doc_max_bytes`       | `AGENTS.md`, and `instructions`            |
| Permissions  | `.claude/settings.json`                        | `approval_policy` and the `workbot` profile      | `permissions`, where the last match wins   |
| Skills       | `.claude/skills`                               | `.agents/skills`, a link to `.claude/skills`     | `.claude/skills`, and `.opencode/commands` |
| MCP servers  | `.mcp.json`                                    | `[mcp_servers.<name>]`                           | `mcp.servers`                              |
| Settings in  | `.claude/`                                     | `.codex/config.toml`, once you trust the project | `opencode.jsonc`                           |

- Add a server to all 3 configs, and a folder's `AGENTS.md` to `instructions` in `opencode.jsonc`, with a `CLAUDE.md` beside it that says `@AGENTS.md`.
- Run `pnpm sync:commands` after changing a skill. It rewrites `.opencode/commands` from the skills; don't edit those by hand.
- Never put a secret in a config: the local servers read `.env.local` themselves. Each CLI has a rule against reading env files, except `.env.example`. In Claude Code and Codex it also misses any other name that starts with `.env.e`, so don't use one.
- `pnpm test scripts` fails when the 3 drift apart.

## Project

Plank's AI FDE training repo. Over 40 days we build and ship WorkBot, an AI product intended to build an enterprise workflow platform, working with coding agents throughout. It runs on Next.js (App Router), TypeScript, Tailwind v4, shadcn/ui.

The repository is a pnpm workspace (`pnpm-workspace.yaml`) with one lockfile and two Next.js apps that share nothing yet: the WorkBot app at the root (`workbot`) and the public site in `site/` (`workbot-site`). Everything below is about the WorkBot app, unless it names the site.

`.mcp.json` registers the `database` MCP server, which gives Claude Code read-only access to Postgres, except the `memories` and `memory_resets` tables of what people tell WorkBot about themselves and when they asked it to forget. It logs in with `MCP_DATABASE_URL`, never the app's `DATABASE_URL`, as a role that can only read: `mcp/database-role.sql` creates it, and the server won't start if its role could change anything. It also registers the `posthog` MCP server, which reads the PostHog project's events with a personal API key (`POSTHOG_PROJECT_ID` and `POSTHOG_PERSONAL_KEY`), never the app's `POSTHOG_KEY`.

`src/lib/browser-agent.ts` gives agents a browser for systems with no API and no clean HTML: `chromeBrowser(start)` drives the Google Chrome installed on this machine through `playwright-core`, which downloads no browser, headless at 1,024 by 768, with 9 actions (`goto`, `screenshot`, `click`, `type`, `press`, `scroll`, `wait`, `url`, `close`). It runs only locally, from the terminal and its agents; the deployed app never starts a browser. Pages are untrusted, so every request it makes passes `bounds(start)` from `src/lib/bounds.ts` or is blocked: the start site (its scheme, host and port), even when it's private, such as a portal at `http://localhost:3000`, or a public http or https address by `read_url`'s rule, where the name and every address it resolves to must be public. `file:` and every other scheme are blocked. The check runs twice: a route on the browser context refuses a request before it leaves Chrome, and `boundsProxy`, an HTTP proxy on 127.0.0.1 that Chrome sends all its traffic through, loopback included, checks each redirect hop, which the route never sees, and connects only to the address it checked, so a name whose DNS answer changes after the check (DNS rebinding) is refused too, and the start site's name stays on the addresses it had when the browser started. Service workers are blocked, WebRTC may only use the proxy, and dialogs are dismissed as they appear. A blocked `goto` fails with an `OutOfBoundsError` that names the address. Known limits: the start site is trusted whole, so whatever it serves is shown; and a public address is anything outside the internal ranges, so a public server that relays requests inward isn't caught.

A request's page (`src/app/requests/[id]/page.tsx`) has a Research section: Investigate runs `investigateRequest` in `src/lib/requests/actions.ts`, which has the research analyst from `src/lib/investigate.ts` look into the request's title and details, with no browser, so the web specialist reads pages as text. The analyst runs on the `research` task's model and its specialists on `read`'s, and it stops after 240 seconds, within the page's `maxDuration` of 300. Each person gets 5 investigations every 10 minutes (`investigationLimit`). Each report is saved in the `reports` table, with its findings, dollars and the title and details it investigated, and deleted with its request; when the request has been edited since, the section says the report predates the edit; `src/lib/reports.ts` saves them and reads the latest, which the page shows. The `request_investigated` event carries the request's id and the dollars, counted from each model call that answered, so a run that fails partway still reports what it spent.

A request's page also has a Recordings section (`src/components/request-recordings.tsx`): Attach a recording picks a video of at most 4 MB (`maxUploadBytes`, under Vercel's 4.5 MB body limit; the browser refuses a larger one before sending it) and submits it straight away to `attachRecording` in `src/lib/requests/actions.ts`, which writes it to a temporary folder, reads it with `src/lib/video.ts` on the `read` task's model, a frame every 2 seconds, and removes the folder however it ends. The video itself is never kept: the `recordings` table holds its name, length, the note on each frame and the timeline merged from them, and is deleted with its request; `src/lib/recordings.ts` saves and lists them. A recording longer than its 90 frames says where reading stopped (`readUpTo`). Each recording's question box asks `askAboutRecording`, which answers from the saved notes in one text call, with the time. Each person gets 5 recordings every 10 minutes (`recordingLimit`). Reading a recording, ffmpeg and every model call together, stops at 240 seconds (`pageRecordingTime`), within the page's `maxDuration` of 300: ffmpeg is killed, nothing is saved and the person sees "That recording took too long to read." The `recording_attached` event carries the request's id, the recording's seconds and the dollars, and a run that fails after spending sends `recording_failed` with the same properties instead. The dollars come from each model call that answered; one cut off midway reports no tokens. Server Actions take bodies of up to 5 MB (`experimental.serverActions.bodySizeLimit` in `next.config.ts`), and the page's function ships the ffmpeg binary through `outputFileTracingIncludes`.

`src/lib/document-model.ts` describes 4 kinds of document as Zod schemas, keyed by kind in `schemas`: `invoice`, `email`, `letter` (letters and filled forms) and `job`. Every field is required and null when the document doesn't give it, dates are `YYYY-MM-DD` strings, and every field and enum value carries a description the model applies, such as an email being a complaint when something went wrong, even if it asks for a fix. `extract(source, schema, model)` in `src/lib/extract.ts` reads a source into one of them: text (cut at 20,000 characters), a page by `fetchPage`'s rules, read as text, or a file's bytes, PDFs and images, which go to the model as a file part; `fromPath` picks by extension and refuses files over 10 MB. The model answers the record plus a confidence from 0 to 1 per top-level field; an answer that doesn't fit goes back with its own text and "That did not match the schema: <reason>", 3 answers at most, and the fields under the threshold (0.7) are listed for review. Long PDFs aren't split. `classify(source, model)` tells which of the 4 kinds a document is, or none, with a confidence from 0 to 1, in one call that describes each by its schema's description; `fittingKind` refuses none and any kind under 0.7 with an `UnfitDocumentError`: "WorkBot files invoices, emails, letters and job postings. This doesn't look like one." `pnpm extract:eval` scores both on the 21 labeled documents in `content/eval/documents`, whose kinds and checked fields `expected.json` holds, 3 of them labeled none.

`src/lib/documents.ts` files a request from a document: `ingest(source, name, { triage, extract })` tells its kind, refuses a document `fittingKind` refuses, after that one call and saving nothing, reads it with that kind's schema, maps it with `toRequest` and saves the record in the `documents` table (its kind, name, record, confidences and fields to review, deleted with its request), in one statement with the request, so both are saved or neither is. `toRequest` sends an invoice to finance (to pay it when it gives a due date or terms, to record it otherwise, as a receipt), an email that is a complaint or a question to support, and everything else to operations, with an email's urgency as the priority and normal otherwise; titles are cut at 120 characters and details at 2,000. The new-request page's File it from a document button (`FileUpload` from `src/components/file-upload.tsx`, the same button as Attach a recording) takes a PDF, PNG, JPEG or WebP image of at most 4 MB (`maxUploadBytes` in `src/lib/upload.ts`) and submits it to `submitDocument` in `src/lib/requests/actions.ts`, which reads it on the `triage` and `extract` tasks' models and opens the request. `POST /api/documents` takes JSON `{ text }` or `{ url }`, a public http or https address, or a file under `document` as form data. A refused document answers 400 with the refusal at `text`, `url` or `document`, and the button shows it. Both share `requestCreationLimit` with the form, run for up to 120 seconds and count `request_submitted` with channel `document`. A request's page shows its documents under Documents, field by field, with a Check badge on the fields to review (`src/components/document-fields.tsx`).

The knowledge base page at `/knowledge` lists the 52 documents in `content/knowledge` to a signed-in person, a table per section (Policies, Manuals, IT, FAQ, People), with each one's owner and date, and `/knowledge/<section>/<slug>` shows one: its owner, date, title, summary and body, rendered as a policy page is. `/policies` stays the public view of the policies section. An unknown document path shows the not-found page with status 200, since the page checks sign-in, and so streams, before it looks the document up.

WorkBot runs its long jobs as durable workflows on Inngest: `document-approval`, `reminders` and `watch`. Documents enter at `/admin/inbox`, and messages go to the `notifications` outbox. Before changing any of these, read `src/inngest/AGENTS.md`.

`src/lib/routing.ts` picks the model for every call. A call names one of 8 tasks (`chat`, `generate`, `research`, `summarize`, `extract`, `triage`, `read`, `judge`), and `defaultRoutes` gives each task its routes in order, a route being `provider/size`, such as `anthropic/small` or `openai/large`. `modelFor(task)` returns the first route's model; the rest wait for a fallback, which isn't built yet. `ROUTES`, comma-separated `task=provider/size` pairs, replaces a task's first route; the module checks it as it loads, so a bad pair fails `next build`, and in `next dev` the first request that needs a model, with the tasks and routes it accepts. `canRun(...tasks)` says whether the keys those tasks need look right, and a route answers 503 when they don't. OpenAI is told not to store any call (`store: false`) and to think as little as each model allows, since thinking counts against a call's output limit. Never pick a model by its id or size in a call site: add a task or use one. 3 things aren't routed: the replies and `/research` in `pnpm chat`, where the person picks the model, the reply pipeline on the Claude Agent SDK, and the framework comparison, which runs one Claude model through `aiModel` on purpose.

Every model call is saved in the `traces` table by `src/lib/tracing.ts`: its tenant (who it's charged to), name, prompt version, model, tokens, cached tokens, dollars, milliseconds and how it ended, never what was asked or answered. `traced(model)` is the middleware that records a call or a stream, one row per request to the model, retries included; the models `src/lib/routing.ts` returns are traced, and `src/lib/providers.ts` records each round of the terminal chat with `startTrace`, since it talks to the SDKs directly, so there the Anthropic SDK's own retries share one row. `withTrace({ tenant, name, prompt }, fn)` sets the context on an AsyncLocalStorage, and what it leaves out comes from the one around it: a route, action, workflow step or terminal program names the tenant, and the function that calls the model names itself and its prompt, such as `workbot/intake@1`. Bump that number when you change the prompt, so the page compares the versions; the chat's versions are in the database (below). The tenant is the signed-in person's email, except `api` for `/api/intake` and `/api/documents`, `workflow` for the document workflow, `eval` for `pnpm eval` and `terminal` for the rest of `cli/`; a call with none is `unknown`. A failed call, a timeout included, is saved as failed and still throws; one the person stops is `stopped`, not a failure, and has no tokens, since the AI SDK reports them only at the end. Vercel tells a function that its client left only when `vercel.json` sets `supportsCancellation` for its route file, which it does for `/api/chat`, `/api/generate`, `/api/intake`, `/api/transcribe` and `/api/voice`; it may then stop the function at once, so all but `/api/transcribe`, which has no trace, pass Next.js's `after` to `withTrace` as `keepAlive`, which holds it until the trace is saved. A trace that can't be saved within 2 seconds is logged, and the reply still goes out. `requestCost` in `src/lib/models.ts` prices cache reads at a tenth of the input price on the small models and a twentieth on the large ones, and cache writes at 1.25 times. Transcription and embeddings aren't traced, and traces are never deleted. `/admin/traces` (`src/components/traces.tsx`, admins only) shows the last 24 hours from `traceSummary(24)`: calls, spend, errors and p50 and p95 latency (of calls that worked), spend by tenant and by prompt version, and the 20 latest calls.

The web chat's system prompt changes without a deploy. The `prompts` table (`src/lib/prompts.ts`) holds its numbered versions, each with its text, a note, a date and a share of traffic, and the shares always add up to 100. `promptOf(name, tenant, seed)` picks one by the tenant's bucket, the FNV-1a hash of the signed-in email modulo 100, so a person gets the same version until the split changes, and the reply's trace carries it, such as `workbot/system@2`. The first use saves `systemPrompt` from `src/lib/system-prompt.ts` as version 1 with 100%. After that, an edit to the prompt in the code reaches only `pnpm chat`, whose turns are traced as `workbot/system@code`, and databases that have no version yet: to change the web chat's prompt, add a version at `/admin/prompts`. That page (`src/components/prompts.tsx`, admins only) lists the versions, saves the split and adds a version, which starts at 0%; a version's text never changes once saved, and giving an old one 100% rolls back from the next message. When the prompt can't be read, `/api/chat` answers 503 rather than fall back to the code's, which could undo a rollback. `streamReply` sends the prompt as the first system message, marked for Anthropic's cache, which then covers the tools too, and the memories and the conversation's summary as a second one, only when there is something to say. The other prompts stay in the code.

`src/lib/voice-model.ts` holds the rules of a voice call as a pure reducer, `next(voice, event)`: a call is idle, listening, thinking or speaking, with its turns and the caller's words so far (`interim`), and moves on 5 events (`start`, `stop`, `heard`, `reply`, `spoken`). Words heard while WorkBot speaks interrupt it: the call goes back to listening and takes them as it would there, so a final transcript becomes a turn; words heard while idle or thinking, blank words, and any event that doesn't fit the state return the call unchanged. It holds no browser objects: only the call screen touches the microphone and the speech synthesizer. The call screen sends only final words, so `interim` stays empty.

The voice line at `/voice` (`src/components/voice-line.tsx`) is that call screen. It holds the reducer, records through the microphone with `microphone()` from `src/lib/recorder.ts`, and speaks through the browser's speech synthesizer (`webSpeechSpeaker()`), and takes typed words in every browser, so a call works without a microphone. The recorder records only while the call listens and no clip is being transcribed, so it never hears WorkBot; an utterance ends after 1.2 seconds of quiet once the caller has spoken, or at 30 seconds, and a clip with no speech is dropped. Each clip goes to `POST /api/transcribe`, where `transcribe` in `src/lib/transcribe.ts` turns it into 16 kHz mono FLAC with ffmpeg and has Cohere's `cohere-transcribe-2.0` read it, in English, with `COHERE_API_KEY`; the transcript shows "Transcribing…" until the words arrive, and empty words add no turn. Each person gets 30 clips every 10 minutes (`transcriptionLimit`). When the transcriber fails, the call says it couldn't make that out and listens again; without the key, the route answers 503 and the call asks for typing, without opening the microphone. Interrupt cuts WorkBot's line short and listens again. Each caller turn goes to `POST /api/voice`, where `voiceTurn` in `src/lib/voice.ts` has the `triage` task's model ask one short question or decide it knows enough. It asks at most 2 questions, then files the caller's words, never WorkBot's, through intake, and its last line names the team and the title, written from the filed request. The page shows the request's card and ends the call. A filing counts as `request_submitted` with channel `voice`.

Some folders have their own `AGENTS.md` with the rules for working there. Read it before changing anything in that folder:

- `src/app/api/AGENTS.md`: how an API route is laid out, its schemas, status codes, and what a handler may do.
- `content/knowledge/AGENTS.md`: the knowledge base's 5 sections, one document per file, the front matter each needs, and why every heading must stand on its own.
- `site/AGENTS.md`: what the public site is and what it is not.
- `cli/AGENTS.md`: every terminal program's flags, limits, output and cost, the research chain and the Qwen setup.
- `src/inngest/AGENTS.md`: the workflows, their steps, retries and messages, and the inbox they read.

## Architecture

[`docs/architecture.md`](docs/architecture.md) shows how the pieces fit together, with the reasons behind each choice, and ends with a detailed map of the code. Read it before adding or moving a module. Update the map when a change adds or removes a route, a module in `src/lib` that others depend on, a table or an external service, and the rest of the page when the change affects it.

## Commands

Use pnpm only, never npm or yarn.

- `pnpm typecheck`: generate Next.js route types (`next typegen`), then run `tsc --noEmit`.
- `pnpm test`: run the Vitest tests once (`vitest run`). Tests sit next to the code they cover, as `*.test.ts(x)`. They run in Node; a component test that clicks or types starts with `// @vitest-environment happy-dom`.
- `pnpm test:live`: run the live tests (`*.live.test.ts`, with `vitest.live.config.mts`), which call the real Anthropic API with `ANTHROPIC_API_KEY` from `.env.local`, loaded by Node's `--env-file-if-exists` flag, OpenAI with `OPENAI_API_KEY` (skipped without it), Qwen through Ollama when it runs on this machine (skipped when it doesn't), Cohere Transcribe with `COHERE_API_KEY` (skipped without it), and the installed Google Chrome (skipped without it). Each run costs a fraction of a cent, so `pnpm test`, `pnpm check` and CI leave them out. Run it after changing `src/lib/providers.ts`, `src/lib/research.ts`, `src/lib/scrape.ts`, `src/lib/browse.ts`, `src/lib/browser-agent.ts`, `src/lib/bounds.ts`, `src/lib/agent.ts`, `src/lib/investigate.ts`, `src/lib/chat.ts`, `src/lib/generate.ts`, `src/lib/context.ts`, `src/lib/eval.ts`, `src/lib/intake.ts`, `src/lib/voice.ts`, `src/lib/transcribe.ts`, `src/lib/video.ts`, `src/lib/extract.ts`, `src/lib/document-model.ts`, `src/lib/documents.ts`, `src/lib/reply.ts`, `src/lib/reply-hooks.ts`, `src/lib/research-agent.ts`, `src/lib/research-langgraph.ts`, `src/lib/research-claude.ts`, `src/lib/research-openai.ts`, `src/lib/tracing.ts`, the tools (`src/lib/tool.ts`, `src/lib/tools.ts`, `src/lib/knowledge-tools.ts`), the catalog (`src/lib/catalog.ts`), the model list (`src/lib/models.ts`), the routes (`src/lib/routing.ts`), or the Anthropic SDK, LangGraph.js, Claude Agent SDK, OpenAI Agents SDK or AI SDK version, and before merging a PR that touches them.
- `pnpm inngest`: start the Inngest dev server at http://localhost:8288, pointed at `pnpm dev`'s `/api/inngest`, which it syncs. Its runs, events and functions show there. `pnpm install` downloads it with the `inngest-cli` package, which `allowBuilds` in `pnpm-workspace.yaml` lets run its install script.
- `pnpm chat`: chat with WorkBot in the terminal; `/help` lists its commands. `cli/AGENTS.md` has its flags, the research chain and the Qwen setup. Anthropic replies cost a little; Qwen runs free through Ollama, and only the terminal chat calls it, never the deployed app.
- `pnpm compare:retrieval`: answer 10 questions about the knowledge base both ways, from the best chunks and by the research analyst, and compare them. About 3 cents a run.
- `pnpm frameworks`: run the shared research agent on 3 agent frameworks and 5 topics, one run after another, and print a table to compare them. The reports go to `.data/frameworks/`. About 3 and a half minutes and 5 cents. `docs/frameworks.md` has the last results and the choice.
- `pnpm frameworks --only <langgraph|claude|openai> --topic <name> [--thread <id>]`: run the shared research agent (`src/lib/research-agent.ts`) on LangGraph.js, the Claude Agent SDK or the OpenAI Agents SDK. With Postgres, a LangGraph run that was killed continues with its `--thread`. Less than half a cent a run.
- `pnpm scrape <url> [--pages n]`: scrape suppliers from a web page as JSON. About a tenth of a cent a page.
- `pnpm browse --start <url> [--steps n] "<task>"`: do a task in a web page from screenshots, in the installed Chrome. About $0.0003 a step.
- `pnpm video <file> [--every n] [--ask "<question>"]`: read a recording's picture, never its sound, into a timeline, with the ffmpeg `pnpm install` downloads.
- `pnpm extract <file or url> --as invoice|email|letter|job`: extract a typed record from a document. Without `--as`, the model tells the kind first.
- `pnpm extract:eval`: score extraction on the 21 labeled documents in `content/eval/documents`. About 1.4 cents a run; it isn't part of `pnpm check` or CI.
- `pnpm eval [--prompt workbot/system@<version>] [--runs 1-10] [--only answer|escalation|refusal]`: score a version of the web chat's prompt on the golden set, `content/eval/golden.json`. Without flags it tests the prompt in the code, 2 runs a case. Run it before giving a version traffic; it isn't part of `pnpm check` or CI.
- `pnpm knowledge:index`: index the knowledge base in `DATABASE_URL`'s Postgres, which needs pgvector. Run it after editing a document: nothing else writes edits or embeddings to the index. Models explore the knowledge base with the 4 tools in `src/lib/knowledge-tools.ts`, as a person would a folder: `find` searches the index, `ls` lists, `cat` reads a document or one `path#anchor` section, and `grep` matches a line. The web chat gets `customerTools()` from `src/lib/tools.ts`, over the `faq` and `policies` sections only, with no notes and no web search; `pnpm chat` and its agents get `employeeTools()`, over all 5 sections. A path outside a set's sections answers the same as one that doesn't exist.
- `pnpm sync:commands`: write OpenCode's commands in `.opencode/commands` from the skills in `.claude/skills`, with `scripts/sync-commands.mjs`.
- `pnpm check`: lint, format check, typecheck, tests and build, then `pnpm --filter workbot-site check` for the site. Must pass before every commit, except a local fleet agent's, whose brief names lighter checks; CI runs it on pushes to `main` and on pull requests.
- `pnpm --filter workbot-site <script>`: run one of the site's scripts, such as `dev` (http://localhost:3001).

## Conventions

Every change must follow these rules.

### Where files go

- `src/app/`: routes only (`page.tsx`, `layout.tsx`, `route.ts`, and so on).
- `src/components/`: shared components.
- `src/components/ui/`: shadcn/ui components. Add them with the shadcn CLI, don't write them by hand.
- `src/lib/`: shared non-UI code (helpers, clients, config).
- `src/inngest/`: the Inngest client, its events and the functions `/api/inngest` serves.
- `src/mcp/`: MCP servers, each a function that takes its dependencies (such as a `query` function) and returns the server, so tests can run it in process. Node also runs these files directly, so they import packages and relative paths only, never `@/`.
- `cli/`: terminal programs run with Node (`pnpm chat`, `pnpm knowledge:index`), each a thin loop over plain functions that tests can call. Like `src/mcp/`, they import relative paths only, never `@/`.
- `scripts/`: the sync of OpenCode's commands, the test that keeps the CLIs' configs in step and the test of the company brain.
- `brain/`: the company brain, notes for the people and agents who build WorkBot. No app or terminal code reads it.
- `mcp/`: the entry points `.mcp.json` starts. Each one connects to the real service and serves a server from `src/mcp/` on stdio. The SQL that sets up their database roles sits next to them.

### Server Components by default

A Server Component renders on the server and sends no JavaScript to the browser. Every component is a Server Component unless it needs state, effects, event handlers or browser APIs. Only then add `"use client"`, and put it on the smallest component that needs it, not on a page or layout.

### One module reads `process.env`

`src/lib/config.ts` is the only module that reads `process.env`. It validates each value and exports a typed `config` object; everything else imports `config` from `@/lib/config`. Add new settings there, never read `process.env` anywhere else. It imports `server-only`, so it can't be used from Client Components.

The one exception is the entry points in `mcp/`: Node runs them outside Next.js, where `config.ts` can't load, so each reads the variables it needs itself. They write only to stderr, because stdout carries the MCP protocol, and never print a value that may hold a secret.

### Sign-in guards every request and admin page

`src/lib/auth.ts` decides who is signed in, through Neon Auth, and only emails in `AUTH_ALLOWED_EMAILS` get in; `ADMIN_EMAILS` names the admins. Every Server Component that reads requests calls `requireUser(path)`, every admin one `requireAdmin(path)`, every Server Action that changes requests `requireUser` before it changes anything, and every API route that reads or changes them answers 401 without `currentUser()`. Put the check in the component that reads the data, inside its `<Suspense>`: a layout alone doesn't guard what renders under it, and the proxy's redirect only looks for the cookie.
