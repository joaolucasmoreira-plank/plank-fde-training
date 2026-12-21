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

A request's page (`src/app/requests/[id]/page.tsx`) has a Research section: Investigate runs `investigateRequest` in `src/lib/requests/actions.ts`, which has the research analyst from `src/lib/investigate.ts` look into the request's title and details, with no browser, so the web specialist reads pages as text. The analyst runs on the configured chat model and its specialists on the smallest, and it stops after 240 seconds, within the page's `maxDuration` of 300. Each person gets 5 investigations every 10 minutes (`investigationLimit`). Each report is saved in the `reports` table, with its findings, dollars and the title and details it investigated, and deleted with its request; when the request has been edited since, the section says the report predates the edit; `src/lib/reports.ts` saves them and reads the latest, which the page shows. The `request_investigated` event carries the request's id and the dollars, counted from each model call that answered, so a run that fails partway still reports what it spent.

A request's page also has a Recordings section (`src/components/request-recordings.tsx`): Attach a recording picks a video of at most 4 MB (`maxUploadBytes`, under Vercel's 4.5 MB body limit; the browser refuses a larger one before sending it) and submits it straight away to `attachRecording` in `src/lib/requests/actions.ts`, which writes it to a temporary folder, reads it with `src/lib/video.ts` on the smallest model, a frame every 2 seconds, and removes the folder however it ends. The video itself is never kept: the `recordings` table holds its name, length, the note on each frame and the timeline merged from them, and is deleted with its request; `src/lib/recordings.ts` saves and lists them. A recording longer than its 90 frames says where reading stopped (`readUpTo`). Each recording's question box asks `askAboutRecording`, which answers from the saved notes in one text call, with the time. Each person gets 5 recordings every 10 minutes (`recordingLimit`). Reading a recording, ffmpeg and every model call together, stops at 240 seconds (`pageRecordingTime`), within the page's `maxDuration` of 300: ffmpeg is killed, nothing is saved and the person sees "That recording took too long to read." The `recording_attached` event carries the request's id, the recording's seconds and the dollars, and a run that fails after spending sends `recording_failed` with the same properties instead. The dollars come from each model call that answered; one cut off midway reports no tokens. Server Actions take bodies of up to 5 MB (`experimental.serverActions.bodySizeLimit` in `next.config.ts`), and the page's function ships the ffmpeg binary through `outputFileTracingIncludes`.

`src/lib/document-model.ts` describes 4 kinds of document as Zod schemas, keyed by kind in `schemas`: `invoice`, `email`, `letter` (letters and filled forms) and `job`. Every field is required and null when the document doesn't give it, dates are `YYYY-MM-DD` strings, and every field and enum value carries a description the model applies, such as an email being a complaint when something went wrong, even if it asks for a fix. `extract(source, schema, model)` in `src/lib/extract.ts` reads a source into one of them: text (cut at 20,000 characters), a page by `fetchPage`'s rules, read as text, or a file's bytes, PDFs and images, which go to the model as a file part; `fromPath` picks by extension and refuses files over 10 MB. The model answers the record plus a confidence from 0 to 1 per top-level field; an answer that doesn't fit goes back with its own text and "That did not match the schema: <reason>", 3 answers at most, and the fields under the threshold (0.7) are listed for review. Long PDFs aren't split. `classify(source, model)` tells which of the 4 kinds a document is, or none, with a confidence from 0 to 1, in one call that describes each by its schema's description; `fittingKind` refuses none and any kind under 0.7 with an `UnfitDocumentError`: "WorkBot files invoices, emails, letters and job postings. This doesn't look like one." `pnpm extract:eval` scores both on the 21 labeled documents in `content/eval/documents`, whose kinds and checked fields `expected.json` holds, 3 of them labeled none.

`src/lib/documents.ts` files a request from a document: `ingest(source, name, model)` tells its kind, refuses a document `fittingKind` refuses, after that one call and saving nothing, reads it with that kind's schema, maps it with `toRequest` and saves the record in the `documents` table (its kind, name, record, confidences and fields to review, deleted with its request), in one statement with the request, so both are saved or neither is. `toRequest` sends an invoice to finance (to pay it when it gives a due date or terms, to record it otherwise, as a receipt), an email that is a complaint or a question to support, and everything else to operations, with an email's urgency as the priority and normal otherwise; titles are cut at 120 characters and details at 2,000. The new-request page's File it from a document button (`FileUpload` from `src/components/file-upload.tsx`, the same button as Attach a recording) takes a PDF, PNG, JPEG or WebP image of at most 4 MB (`maxUploadBytes` in `src/lib/upload.ts`) and submits it to `submitDocument` in `src/lib/requests/actions.ts`, which reads it on the smallest model and opens the request. `POST /api/documents` takes JSON `{ text }` or `{ url }`, a public http or https address, or a file under `document` as form data. A refused document answers 400 with the refusal at `text`, `url` or `document`, and the button shows it. Both share `requestCreationLimit` with the form, run for up to 120 seconds and count `request_submitted` with channel `document`. A request's page shows its documents under Documents, field by field, with a Check badge on the fields to review (`src/components/document-fields.tsx`).

The knowledge base page at `/knowledge` lists the 52 documents in `content/knowledge` to a signed-in person, a table per section (Policies, Manuals, IT, FAQ, People), with each one's owner and date, and `/knowledge/<section>/<slug>` shows one: its owner, date, title, summary and body, rendered as a policy page is. `/policies` stays the public view of the policies section. An unknown document path shows the not-found page with status 200, since the page checks sign-in, and so streams, before it looks the document up.

WorkBot runs its long jobs as durable workflows on Inngest: each step's result is saved, a failed step is retried, and a run carries on after the app restarts. `src/inngest/client.ts` holds the client (`workbot`), `src/inngest/events.ts` its 3 events, each checked against a Zod schema (`document/received` with a stored document's `itemId` and name, `document/reviewed` with the `itemId`, an `approve` or `reject` decision and the corrected fields by name, and `reminders/requested`), and `src/inngest/functions.ts` the functions `/api/inngest` serves. Off Vercel the client runs in development mode against the dev server `pnpm inngest` starts, whatever keys `.env.local` holds; on Vercel it runs in cloud mode with `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY`, and the route refuses every call without the signing key. A run that uses up its retries is marked failed and raises `inngest/function.failed`, which a function's `onFailure` handles, so there's no dead-letter queue to drain.

`document-approval` (`src/inngest/document-approval.ts`) runs Day 17's pipeline on an item of the inbox, on `document/received`, with 3 retries a step and one run per item (a second event for it within 24 hours starts none, and a later one finds the item past `received` and leaves it alone). The `inbox` table (`src/lib/inbox.ts`) holds each uploaded file's bytes, its uploader and its status (`received`, `extracted`, `awaiting_review`, `stored`, `rejected`, `expired` or `failed`), with the kind, record, confidences, fields to review and the request it became; each step reads the file from there and writes its outcome back, so a page reads the database, not the engine. The steps: `classify` (a document of none of the 4 kinds is `rejected` with the refusal, without a retry, and its uploader told), `extract`, then, when a field is under the threshold, `ask-for-review`, which tells each of `ADMIN_EMAILS` (and fails, without retries, when it names no one), and a wait of 3 days for `document/reviewed` with the item's id: a rejection runs `reject` and no answer runs `expire`, both filing nothing and telling the uploader, and an approval merges the corrected fields. Then `file` saves the request and its document in one statement that also sets the item's request, so a retried step finds it and doesn't file twice, and counts `request_submitted` with channel `inbox`, under the item's id rather than a visitor's (`trackAs`); a correction that names a field the kind doesn't have, or breaks its schema, fails it without retries. `attach` marks the item `stored` and `notify` tells the uploader, with a link to the request. When a step's retries run out, `onFailure` marks the item `failed` with the error, unless the run already left it `stored`, `rejected` or `expired`. Messages go to the `notifications` table (`src/lib/notify.ts`), an outbox a mail or chat integration would send, to an email or to a team as `team:<team>`, which the integration would map to its addresses, with a link that is a path in the app; each of the workflow's messages has a key, such as `<item id>:filed`, so a retried step doesn't write it twice. The files stay in the inbox after the run. `pnpm test src/inngest` runs the workflows' tests on `@inngest/test`, with the model's steps mocked by id and the rest on the embedded database.

`reminders` (`src/inngest/reminders.ts`) runs every day at 9:00 UTC (`cron("0 9 * * *")`) and on `reminders/requested`, with 3 retries a step. `find-waiting` finds the items that have waited for a review for more than a day (`waitingSince`), and a `remind-<id>` step tells each admin about each one; `find-stale` finds the requests open for more than a week (`openSince`), and a `check-in-<id>` step asks the request's team whether it's still needed. Each reads at most 100, oldest first; each `remind-` and `check-in-` step reads its item or request again and skips one that has moved on, and a check-in goes to the request's current team. Each message's key holds the day, so a run that's retried, or run again the same day, writes nothing twice.

`watch` (`src/inngest/watch.ts`) runs every hour, on the hour (`cron("0 * * * *")`), and by hand with Invoke in the Inngest dashboard, with 3 retries a step. `read-traces` reads `traceSummary(1)` and `traceSummary(24)`; then `alert-failures` tells `team:operations` when the last hour had at least 10 model calls and more than 10% of them failed, and `alert-spend` when the last 24 hours cost more than `config.alertDailyDollars` (`ALERT_DAILY_DOLLARS`, $5 by default). Both link to `/admin/traces`. A call a person stopped counts as a call, never as a failure. The messages' keys hold the UTC hour and day the run found, so the team gets at most one failure alert an hour and one spend alert a day.

The inbox page at `/admin/inbox` (`src/components/inbox.tsx`, admins only) is where documents enter the workflow. Upload documents takes up to 10 PDFs, PNG, JPEG or WebP images of at most 4 MB together (`maxInboxFiles`), and `uploadDocuments` in `src/lib/inbox-actions.ts` keeps each in the inbox and sends one `document/received` for each in a single `inngest.send`, returning before any model call; when the send fails, it deletes the items it kept (`discard`) and says so, so the engine knows of every item in the inbox. A page by its address still goes through `POST /api/documents`. The table lists the 100 newest items and every one waiting for a review, newest first, with its kind, status, the fields to check with the value read for each, and when it last changed; a filed one links to its request, and one that needs review has Approve and Reject, which `reviewDocument` checks with Zod, and against the item's status, before it sends `document/reviewed` with no corrections. Under it, the outbox lists the 50 newest messages, and Run the reminders now sends `reminders/requested` (`runReminders`). The page refreshes every 2 seconds while an item is received or being read, and for a while after a decision or the reminders are sent. The workflows' links point to `/admin/inbox`.

Every model call is saved in the `traces` table by `src/lib/tracing.ts`: its tenant (who it's charged to), name, prompt version, model, tokens, cached tokens, dollars, milliseconds and how it ended, never what was asked or answered. `traced(model)` is the middleware that records a call or a stream, one row per request to the model, retries included; `chatModel` and `agentModel` return traced models, and `src/lib/providers.ts` records each round of the terminal chat with `startTrace`, since it talks to the SDKs directly, so there the Anthropic SDK's own retries share one row. `withTrace({ tenant, name, prompt }, fn)` sets the context on an AsyncLocalStorage, and what it leaves out comes from the one around it: a route, action, workflow step or terminal program names the tenant, and the function that calls the model names itself and its prompt, such as `workbot/intake@1`. Bump that number when you change the prompt, so the page compares the versions; the chat's versions are in the database (below). The tenant is the signed-in person's email, except `api` for `/api/intake` and `/api/documents`, `workflow` for the document workflow, `eval` for `pnpm eval` and `terminal` for the rest of `cli/`; a call with none is `unknown`. A failed call, a timeout included, is saved as failed and still throws; one the person stops is `stopped`, not a failure, and has no tokens, since the AI SDK reports them only at the end. Vercel tells a function that its client left only when `vercel.json` sets `supportsCancellation` for its route file, which it does for `/api/chat` and `/api/generate`; it may then stop the function at once, so both routes pass Next.js's `after` to `withTrace` as `keepAlive`, which holds it until the trace is saved. A trace that can't be saved within 2 seconds is logged, and the reply still goes out. `requestCost` in `src/lib/models.ts` prices cache reads at a tenth of the input price on Haiku and a twentieth on Sonnet, and cache writes at 1.25 times. Transcription and embeddings aren't traced, and traces are never deleted. `/admin/traces` (`src/components/traces.tsx`, admins only) shows the last 24 hours from `traceSummary(24)`: calls, spend, errors and p50 and p95 latency (of calls that worked), spend by tenant and by prompt version, and the 20 latest calls.

The web chat's system prompt changes without a deploy. The `prompts` table (`src/lib/prompts.ts`) holds its numbered versions, each with its text, a note, a date and a share of traffic, and the shares always add up to 100. `promptOf(name, tenant, seed)` picks one by the tenant's bucket, the FNV-1a hash of the signed-in email modulo 100, so a person gets the same version until the split changes, and the reply's trace carries it, such as `workbot/system@2`. The first use saves `systemPrompt` from `src/lib/system-prompt.ts` as version 1 with 100%. After that, an edit to the prompt in the code reaches only `pnpm chat`, whose turns are traced as `workbot/system@code`, and databases that have no version yet: to change the web chat's prompt, add a version at `/admin/prompts`. That page (`src/components/prompts.tsx`, admins only) lists the versions, saves the split and adds a version, which starts at 0%; a version's text never changes once saved, and giving an old one 100% rolls back from the next message. When the prompt can't be read, `/api/chat` answers 503 rather than fall back to the code's, which could undo a rollback. `streamReply` sends the prompt as the first system message, marked for Anthropic's cache, which then covers the tools too, and the memories and the conversation's summary as a second one, only when there is something to say. The other prompts stay in the code.

`src/lib/voice-model.ts` holds the rules of a voice call as a pure reducer, `next(voice, event)`: a call is idle, listening, thinking or speaking, with its turns and the caller's words so far (`interim`), and moves on 5 events (`start`, `stop`, `heard`, `reply`, `spoken`). Words heard while WorkBot speaks interrupt it: the call goes back to listening and takes them as it would there, so a final transcript becomes a turn; words heard while idle or thinking, blank words, and any event that doesn't fit the state return the call unchanged. It holds no browser objects: only the call screen touches the microphone and the speech synthesizer. The call screen sends only final words, so `interim` stays empty.

The voice line at `/voice` (`src/components/voice-line.tsx`) is that call screen. It holds the reducer, records through the microphone with `microphone()` from `src/lib/recorder.ts`, and speaks through the browser's speech synthesizer (`webSpeechSpeaker()`), and takes typed words in every browser, so a call works without a microphone. The recorder records only while the call listens and no clip is being transcribed, so it never hears WorkBot; an utterance ends after 1.2 seconds of quiet once the caller has spoken, or at 30 seconds, and a clip with no speech is dropped. Each clip goes to `POST /api/transcribe`, where `transcribe` in `src/lib/transcribe.ts` turns it into 16 kHz mono FLAC with ffmpeg and has Cohere's `cohere-transcribe-2.0` read it, in English, with `COHERE_API_KEY`; the transcript shows "Transcribing…" until the words arrive, and empty words add no turn. Each person gets 30 clips every 10 minutes (`transcriptionLimit`). When the transcriber fails, the call says it couldn't make that out and listens again; without the key, the route answers 503 and the call asks for typing, without opening the microphone. Interrupt cuts WorkBot's line short and listens again. Each caller turn goes to `POST /api/voice`, where `voiceTurn` in `src/lib/voice.ts` has the small model ask one short question or decide it knows enough. It asks at most 2 questions, then files the caller's words, never WorkBot's, through intake, and its last line names the team and the title, written from the filed request. The page shows the request's card and ends the call. A filing counts as `request_submitted` with channel `voice`.

Some folders have their own `AGENTS.md` with the rules for working there. Read it before changing anything in that folder:

- `src/app/api/AGENTS.md`: how an API route is laid out, its schemas, status codes, and what a handler may do.
- `content/knowledge/AGENTS.md`: the knowledge base's 5 sections, one document per file, the front matter each needs, and why every heading must stand on its own.
- `site/AGENTS.md`: what the public site is and what it is not.
- `cli/AGENTS.md`: the terminal chat's flags, research chain and Qwen setup.

## Architecture

How the pieces connect. Solid arrows run on Vercel; the dotted Qwen path and everything under "Local machine only" never run in the deployed app. A voice call and `POST /api/intake` file a request through `intake.ts`, where a model picks its team, priority and title; the form and `POST /api/requests` save what the person chose, a document is filed by `documents.ts`, and the chat files none. Update this diagram when a change adds or removes a route, a module in `src/lib` that others depend on, a table or an external service. [`docs/architecture.md`](docs/architecture.md) is the short version for people, with the reasons behind each choice: update both when a change affects them.

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Browser["Browser (signed-in employee)"]
    Visitor["Public visitor"]
    Terminal["Terminal: pnpm chat / scrape / browse / video / extract / eval / knowledge:index"]
    ClaudeCode["Claude Code (.mcp.json)"]
  end

  subgraph Vercel["Vercel"]
    Site["site/ (workbot-site)<br/>public landing page"]

    subgraph App["WorkBot app (Next.js App Router)"]
      Proxy["proxy: session-cookie redirect"]
      Auth["lib/auth.ts<br/>Neon Auth · AUTH_ALLOWED_EMAILS · ADMIN_EMAILS<br/>requireUser / requireAdmin"]
      RateLimit["lib/rate-limit.ts"]

      subgraph Pages["Pages (Server Components)"]
        PReq["/requests · /requests/new · /requests/[id] · edit"]
        PChat["/chat"]
        PVoice["/voice"]
        PKnow["/knowledge · /policies (public)"]
        PAdmin["/admin · overview · inbox · traces · prompts · assistant · settings"]
        PDash["/dashboards · /settings"]
      end

      subgraph Actions["Server Actions (lib/requests/actions.ts)"]
        AInv["investigateRequest"]
        ARec["attachRecording / askAboutRecording"]
        ADoc["submitDocument"]
        ACrud["create / edit / status / delete"]
      end

      subgraph API["API routes (/api/*)"]
        RChat["/chat"]
        RIntake["/intake"]
        RReq["/requests"]
        RDocs["/documents"]
        RVoice["/voice"]
        RTrans["/transcribe"]
        RGen["/generate"]
        RHealth["/health"]
        RInngest["/inngest"]
      end

      subgraph Core["Domain libs (src/lib)"]
        Chat["chat.ts · reply.ts · context.ts<br/>memory.ts · conversations.ts"]
        Tools["tools.ts: customerTools / employeeTools<br/>knowledge-tools.ts: find · ls · cat · grep"]
        Intake["intake.ts → team, priority, title"]
        Investigate["investigate.ts<br/>research analyst + specialists"]
        Research["research.ts · web.ts · scrape.ts"]
        Docs["documents.ts: ingest<br/>extract.ts · document-model.ts<br/>classify → fittingKind → toRequest"]
        Video["video.ts: ffmpeg frames → notes → timeline"]
        Voice["voice-model.ts (reducer) · voice.ts<br/>recorder.ts (client)"]
        Transcribe["transcribe.ts: ffmpeg → 16 kHz FLAC"]
        Knowledge["knowledge.ts · embeddings.ts<br/>content/knowledge"]
        Providers["providers.ts · models.ts · catalog.ts"]
        Analytics["analytics (PostHog events)"]
        Prompts["prompts.ts: promptOf<br/>versions · split"]
        Tracing["tracing.ts: withTrace · traced<br/>traceSummary"]
      end

      subgraph Inngest["src/inngest"]
        IClient["client.ts (workbot)"]
        IEvents["events.ts: document/received<br/>document/reviewed · reminders/requested"]
        IFuncs["functions.ts: document-approval · reminders · watch<br/>inbox.ts · notify.ts"]
      end
    end
  end

  subgraph Local["Local machine only"]
    BrowserAgent["browser-agent.ts + browse.ts<br/>Chrome via playwright-core"]
    Bounds["bounds.ts + boundsProxy"]
    Ollama["Ollama · Qwen"]
    IDev["pnpm inngest (dev server :8288)"]
    McpDb["mcp/database.ts → src/mcp/database.ts<br/>read-only role"]
    McpPh["mcp/posthog.ts → src/mcp/posthog.ts"]
  end

  subgraph External["External services"]
    Neon[("Neon Postgres + pgvector<br/>requests · notes · memories · memory_resets<br/>chunks · reports · recordings · documents · rate_limits<br/>inbox · notifications · traces · prompts")]
    Anthropic["Anthropic API"]
    Cohere["Cohere cohere-transcribe-2.0"]
    Voyage["Voyage voyage-3.5 embeddings"]
    PostHog["PostHog"]
    InngestCloud["Inngest Cloud"]
    Web["Public web"]
  end

  Visitor --> Site
  Visitor --> PKnow
  Browser --> Proxy --> Pages
  Pages --> Auth
  Pages --> Actions
  Browser --> API
  API --> Auth
  API --> RateLimit
  Actions --> RateLimit

  RChat --> Chat --> Tools --> Knowledge
  Chat --> Providers
  RIntake --> Intake
  RReq --> Neon
  ACrud --> Neon
  RDocs --> Docs
  ADoc --> Docs
  RVoice --> Voice --> Intake
  RTrans --> Transcribe --> Cohere
  AInv --> Investigate --> Research --> Web
  Investigate --> Tools
  ARec --> Video

  Intake --> Providers
  Docs --> Providers
  Video --> Providers
  Investigate --> Providers
  Voice --> Providers
  Providers --> Anthropic
  Providers --> Tracing --> Neon
  PAdmin --> Tracing
  PAdmin --> Prompts --> Neon
  RChat --> Prompts
  Providers -.terminal only.-> Ollama

  Knowledge --> Voyage
  Knowledge --> Neon
  Intake --> Neon
  Docs --> Neon
  Video --> Neon
  Investigate --> Neon
  Chat --> Neon
  RateLimit --> Neon

  Actions --> Analytics
  API --> Analytics
  Analytics --> PostHog

  RInngest --> IClient --> IEvents --> IFuncs
  IClient -- "cloud mode (Vercel)" --> InngestCloud
  IClient -- "dev mode" --> IDev
  PAdmin -- "inbox-actions.ts: send events" --> IClient
  IFuncs --> Docs
  IFuncs --> Neon
  IFuncs -- "watch" --> Tracing

  Terminal --> Chat
  Terminal --> Research
  Terminal --> Prompts
  Terminal --> Docs
  Terminal --> Video
  Terminal --> Knowledge
  Terminal --> BrowserAgent --> Bounds --> Web

  ClaudeCode --> McpDb --> Neon
  ClaudeCode --> McpPh --> PostHog
```

## Commands

Use pnpm only, never npm or yarn.

- `pnpm typecheck`: generate Next.js route types (`next typegen`), then run `tsc --noEmit`.
- `pnpm test`: run the Vitest tests once (`vitest run`). Tests sit next to the code they cover, as `*.test.ts(x)`. They run in Node; a component test that clicks or types starts with `// @vitest-environment happy-dom`.
- `pnpm test:live`: run the live tests (`*.live.test.ts`, with `vitest.live.config.mts`), which call the real Anthropic API with `ANTHROPIC_API_KEY` from `.env.local`, Qwen through Ollama when it runs on this machine (skipped when it doesn't), Cohere Transcribe with `COHERE_API_KEY` (skipped without it), and the installed Google Chrome (skipped without it). Each run costs a fraction of a cent, so `pnpm test`, `pnpm check` and CI leave them out. Run it after changing `src/lib/providers.ts`, `src/lib/research.ts`, `src/lib/scrape.ts`, `src/lib/browse.ts`, `src/lib/browser-agent.ts`, `src/lib/bounds.ts`, `src/lib/agent.ts`, `src/lib/investigate.ts`, `src/lib/chat.ts`, `src/lib/generate.ts`, `src/lib/context.ts`, `src/lib/eval.ts`, `src/lib/intake.ts`, `src/lib/voice.ts`, `src/lib/transcribe.ts`, `src/lib/video.ts`, `src/lib/extract.ts`, `src/lib/document-model.ts`, `src/lib/documents.ts`, `src/lib/reply.ts`, `src/lib/reply-hooks.ts`, `src/lib/tracing.ts`, the tools (`src/lib/tool.ts`, `src/lib/tools.ts`, `src/lib/knowledge-tools.ts`), the catalog (`src/lib/catalog.ts`), the model list (`src/lib/models.ts`), or the Anthropic SDK, Claude Agent SDK or AI SDK version, and before merging a PR that touches them.
- `pnpm inngest`: start the Inngest dev server at http://localhost:8288, pointed at `pnpm dev`'s `/api/inngest`, which it syncs. Its runs, events and functions show there. `pnpm install` downloads it with the `inngest-cli` package, which `allowBuilds` in `pnpm-workspace.yaml` lets run its install script.
- `pnpm chat`: chat with WorkBot in the terminal; `/help` lists its commands. `cli/AGENTS.md` has its flags, the research chain and the Qwen setup. Anthropic replies cost a little; Qwen runs free through Ollama, and only the terminal chat calls it, never the deployed app.
- `pnpm compare:retrieval`: answer 10 questions about the knowledge base both ways, from the 5 best chunks in one call and by the research analyst and its knowledge specialist, with no web, both on `claude-haiku-5-5`, and print each pair with its token counts, then the totals. It costs about 3 cents a run. `cli/AGENTS.md` says more, and `cli/compare-retrieval.md` keeps the graded results.
- `pnpm scrape <url> [--pages n]`: scrape suppliers from a web page with `scrape()` in `src/lib/scrape.ts`, on `claude-haiku-5-5`: it prints each supplier's name, hours, services, prices and contact as JSON, every value as the page writes it and null for what it doesn't state, then what each page gave and the run's tokens and dollars. `--pages` (1 to 10, 1 by default) follows each page's next link. A page costs about a tenth of a cent. `cli/AGENTS.md` says more.
- `pnpm browse --start <url> [--steps n] "<task>"`: do a task in a web page from screenshots with `browse()` in `src/lib/browse.ts`, on `claude-haiku-5-5` in the installed Chrome: each step prints its action and reason, then the result. It stops at `done`, `give_up` or the step limit (10 by default, at most 20); a step costs about $0.0003. `cli/AGENTS.md` says more.
- `pnpm video <file> [--every n] [--ask "<question>"]`: read a recording's picture, never its sound, with `src/lib/video.ts`, on `claude-haiku-5-5`: ffmpeg takes a frame every `n` seconds (2 by default, 1 to 60), the first at 0:00, at most 90, each at most 1,024 pixels wide; the model notes each frame, 8 a call and 3 calls at a time, and merges the notes into a timeline, and `--ask` is answered from the notes in one text call, with the time. It prints the frame count, the timeline, the answer, then the tokens and dollars; a 9-second recording costs about a tenth of a cent. It runs the ffmpeg that `pnpm install` downloads with the `ffmpeg-static` package, the same build on this machine, in CI and on Vercel, which `pnpm test` runs too. `cli/AGENTS.md` says more.
- `pnpm extract <file or url> --as invoice|email|letter|job`: extract a typed record from a document with `src/lib/extract.ts`, on `claude-haiku-5-5`: it prints the record as JSON, a confidence per field, the fields to check, then the tokens and dollars; an email costs about a twentieth of a cent. Without `--as`, the model tells the kind first, in one more call, and the first line says so, or, for a document it refuses, `Fits none of the 4 kinds (none at 0.97).` and exit 1. `cli/AGENTS.md` says more.
- `pnpm extract:eval`: score extraction on the 21 labeled documents in `content/eval/documents` (5 invoices, 5 emails, 5 job postings, 3 letters and forms, and 3 that fit none: a requirements document, meeting notes and a recipe) with `cli/extract-eval.ts`, on `claude-haiku-5-5`: Chrome renders each, an invoice as a PDF and the rest as screenshots; the model tells its kind, then reads it with the kind `expected.json` gives, and a Markdown row says which checked fields came back wrong; a document labeled none is only told, and counts when it's refused; it ends with `N of 18 kinds right; N of 3 refused; N of N fields right (N%)`, then the tokens and dollars. A run is 39 calls and costs about 1.4 cents; it isn't part of `pnpm check` or CI. `cli/AGENTS.md` says more.
- `pnpm eval [--prompt workbot/system@<version>] [--runs 1-10] [--only answer|escalation|refusal]`: score a version of the web chat's prompt on the golden set, the 12 cases in `content/eval/golden.json`, before anyone gets it, with `src/lib/eval.ts`: the chat's model answers each case with the web chat's tools, the smallest model scores the answer from 0 to 1 against the case's criteria, and an empty answer or one with a forbidden phrase scores 0 without that call. It prints a row per case with the mean, spread and last reason, then the mean and spread of every score. Without flags it tests the prompt in the code (`workbot/system@code`), 2 runs a case; a saved version comes from `DATABASE_URL`'s Postgres, whatever its share of traffic. A failed model call stops it with exit 1. Run it before giving a version traffic; it isn't part of `pnpm check` or CI. `cli/AGENTS.md` says more.
- `pnpm knowledge:index`: index the knowledge base in `DATABASE_URL`'s Postgres, which needs pgvector (`brew install pgvector` for a Homebrew Postgres; Neon has it): each document's chunks go into the `chunks` table, with voyage-3.5 embeddings when `VOYAGE_API_KEY` is set, so search compares meanings; without it, search matches words. It prints the documents, chunks and which mode search will use. A document that hasn't changed is left alone, and `--force` writes every one again. It's the only thing that writes edits and embeddings to the index: the first search in a server process writes only the documents missing from it, such as all of them when the table is empty, and without embeddings, so search matches words until this command runs. Without a key, it keeps the embeddings already stored and says search matches words. Voyage's free tier allows 3 requests a minute without a payment method, so a full run with embeddings takes about a minute. Models explore the knowledge base with the 4 tools in `src/lib/knowledge-tools.ts`, as a person would a folder: `find` searches the index, `ls` lists, `cat` reads a document or one `path#anchor` section, and `grep` matches a line. The web chat gets `customerTools()` from `src/lib/tools.ts`, over the `faq` and `policies` sections only, with no notes and no web search; `pnpm chat` and its agents get `employeeTools()`, over all 5 sections. A path outside a set's sections answers the same as one that doesn't exist.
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
