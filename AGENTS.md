<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Project

Plank's AI FDE training repo. Over 40 days we build and ship WorkBot, an AI product intended to build an enterprise workflow platform, working with coding agents throughout. It runs on Next.js (App Router), TypeScript, Tailwind v4, shadcn/ui.

The repository is a pnpm workspace (`pnpm-workspace.yaml`) with one lockfile and two Next.js apps that share nothing yet: the WorkBot app at the root (`workbot`) and the public site in `site/` (`workbot-site`). Everything below is about the WorkBot app, unless it names the site.

`.mcp.json` registers the `database` MCP server, which gives Claude Code read-only access to Postgres, except the `memories` and `memory_resets` tables of what people tell WorkBot about themselves and when they asked it to forget. It logs in with `MCP_DATABASE_URL`, never the app's `DATABASE_URL`, as a role that can only read: `mcp/database-role.sql` creates it, and the server won't start if its role could change anything. It also registers the `posthog` MCP server, which reads the PostHog project's events with a personal API key (`POSTHOG_PROJECT_ID` and `POSTHOG_PERSONAL_KEY`), never the app's `POSTHOG_KEY`.

`src/lib/browser-agent.ts` gives agents a browser for systems with no API and no clean HTML: `chromeBrowser(start)` drives the Google Chrome installed on this machine through `playwright-core`, which downloads no browser, headless at 1,024 by 768, with 9 actions (`goto`, `screenshot`, `click`, `type`, `press`, `scroll`, `wait`, `url`, `close`). It runs only locally, from the terminal and its agents; the deployed app never starts a browser. Pages are untrusted, so every request it makes passes `bounds(start)` from `src/lib/bounds.ts` or is blocked: the start site (its scheme, host and port), even when it's private, such as a portal at `http://localhost:3000`, or a public http or https address by `read_url`'s rule, where the name and every address it resolves to must be public. `file:` and every other scheme are blocked. The check runs twice: a route on the browser context refuses a request before it leaves Chrome, and `boundsProxy`, an HTTP proxy on 127.0.0.1 that Chrome sends all its traffic through, loopback included, checks each redirect hop, which the route never sees, and connects only to the address it checked, so a name whose DNS answer changes after the check (DNS rebinding) is refused too, and the start site's name stays on the addresses it had when the browser started. Service workers are blocked, WebRTC may only use the proxy, and dialogs are dismissed as they appear. A blocked `goto` fails with an `OutOfBoundsError` that names the address. Known limits: the start site is trusted whole, so whatever it serves is shown; and a public address is anything outside the internal ranges, so a public server that relays requests inward isn't caught.

A request's page (`src/app/requests/[id]/page.tsx`) has a Research section: Investigate runs `investigateRequest` in `src/lib/requests/actions.ts`, which has the research analyst from `src/lib/investigate.ts` look into the request's title and details, with no browser, so the web specialist reads pages as text. The analyst runs on the configured chat model and its specialists on the smallest, and it stops after 240 seconds, within the page's `maxDuration` of 300. Each person gets 5 investigations every 10 minutes (`investigationLimit`). Each report is saved in the `reports` table, with its findings, dollars and the title and details it investigated, and deleted with its request; when the request has been edited since, the section says the report predates the edit; `src/lib/reports.ts` saves them and reads the latest, which the page shows. The `request_investigated` event carries the request's id and the dollars, counted from each model call that answered, so a run that fails partway still reports what it spent.

A request's page also has a Recordings section (`src/components/request-recordings.tsx`): Attach a recording picks a video of at most 4 MB (`maxRecordingBytes`, under Vercel's 4.5 MB body limit; the browser refuses a larger one before sending it) and submits it straight away to `attachRecording` in `src/lib/requests/actions.ts`, which writes it to a temporary folder, reads it with `src/lib/video.ts` on the smallest model, a frame every 2 seconds, and removes the folder however it ends. The video itself is never kept: the `recordings` table holds its name, length, the note on each frame and the timeline merged from them, and is deleted with its request; `src/lib/recordings.ts` saves and lists them. A recording longer than its 90 frames says where reading stopped (`readUpTo`). Each recording's question box asks `askAboutRecording`, which answers from the saved notes in one text call, with the time. Each person gets 5 recordings every 10 minutes (`recordingLimit`). The `recording_attached` event carries the request's id and the recording's seconds. Server Actions take bodies of up to 5 MB (`experimental.serverActions.bodySizeLimit` in `next.config.ts`), and the page's function ships the ffmpeg binary through `outputFileTracingIncludes`.

`src/lib/document-model.ts` describes 4 kinds of document as Zod schemas, keyed by kind in `schemas`: `invoice`, `email`, `letter` (letters and filled forms) and `job`. Every field is required and null when the document doesn't give it, dates are `YYYY-MM-DD` strings, and every field and enum value carries a description the model applies, such as an email being a complaint when something went wrong, even if it asks for a fix. `extract(source, schema, model)` in `src/lib/extract.ts` reads a source into one of them: text (cut at 20,000 characters), a page by `fetchPage`'s rules, read as text, or a file's bytes, PDFs and images, which go to the model as a file part; `fromPath` picks by extension and refuses files over 10 MB. The model answers the record plus a confidence from 0 to 1 per top-level field; an answer that doesn't fit goes back with its own text and "That did not match the schema: <reason>", 3 answers at most, and the fields under the threshold (0.7) are listed for review. Long PDFs aren't split.

`src/lib/voice-model.ts` holds the rules of a voice call as a pure reducer, `next(voice, event)`: a call is idle, listening, thinking or speaking, with its turns and the caller's words so far (`interim`), and moves on 5 events (`start`, `stop`, `heard`, `reply`, `spoken`). Words heard while WorkBot speaks interrupt it: the call goes back to listening and takes them as it would there, so a final transcript becomes a turn; words heard while idle or thinking, blank words, and any event that doesn't fit the state return the call unchanged. It holds no browser objects: only the call screen touches the microphone, the speech recognizer and the speech synthesizer.

The voice line at `/voice` (`src/components/voice-line.tsx`) is that call screen. It holds the reducer, listens through the browser's speech recognizer (`webSpeechListener()`) and speaks through its synthesizer (`webSpeechSpeaker()`), and takes typed words in every browser, so a call works without a microphone. Each caller turn goes to `POST /api/voice`, where `voiceTurn` in `src/lib/voice.ts` has the small model ask one short question or decide it knows enough. It asks at most 2 questions, then files the caller's words, never WorkBot's, through intake, and its last line names the team and the title, written from the filed request. The page shows the request's card and ends the call. A filing counts as `request_submitted` with channel `voice`. Known limit: the recognizer keeps listening while WorkBot speaks, so on laptop speakers it can hear WorkBot and cut it off; headphones avoid it.

Some folders have their own `CLAUDE.md` with the rules for working there. Read it before changing anything in that folder:

- `src/app/api/CLAUDE.md`: how an API route is laid out, its schemas, status codes, and what a handler may do.
- `content/knowledge/CLAUDE.md`: the knowledge base's 5 sections, one document per file, the front matter each needs, and why every heading must stand on its own.
- `site/AGENTS.md`: what the public site is and what it is not.
- `cli/CLAUDE.md`: the terminal chat's flags, research chain and Qwen setup.

## Commands

Use pnpm only, never npm or yarn.

- `pnpm typecheck`: generate Next.js route types (`next typegen`), then run `tsc --noEmit`.
- `pnpm test`: run the Vitest tests once (`vitest run`). Tests sit next to the code they cover, as `*.test.ts(x)`. They run in Node; a component test that clicks or types starts with `// @vitest-environment happy-dom`.
- `pnpm test:live`: run the live tests (`*.live.test.ts`, with `vitest.live.config.mts`), which call the real Anthropic API with `ANTHROPIC_API_KEY` from `.env.local`, Qwen through Ollama when it runs on this machine (skipped when it doesn't), and the installed Google Chrome (skipped without it). Each run costs a fraction of a cent, so `pnpm test`, `pnpm check` and CI leave them out. Run it after changing `src/lib/providers.ts`, `src/lib/research.ts`, `src/lib/scrape.ts`, `src/lib/browse.ts`, `src/lib/browser-agent.ts`, `src/lib/bounds.ts`, `src/lib/agent.ts`, `src/lib/investigate.ts`, `src/lib/chat.ts`, `src/lib/generate.ts`, `src/lib/context.ts`, `src/lib/intake.ts`, `src/lib/voice.ts`, `src/lib/video.ts`, `src/lib/extract.ts`, `src/lib/document-model.ts`, `src/lib/reply.ts`, `src/lib/reply-hooks.ts`, the tools (`src/lib/tool.ts`, `src/lib/tools.ts`, `src/lib/knowledge-tools.ts`), the catalog (`src/lib/catalog.ts`), the model list (`src/lib/models.ts`), or the Anthropic SDK, Claude Agent SDK or AI SDK version, and before merging a PR that touches them.
- `pnpm chat`: chat with WorkBot in the terminal; `/help` lists its commands. `cli/CLAUDE.md` has its flags, the research chain and the Qwen setup. Anthropic replies cost a little; Qwen runs free through Ollama, and only the terminal chat calls it, never the deployed app.
- `pnpm compare:retrieval`: answer 10 questions about the knowledge base both ways, from the 5 best chunks in one call and by the research analyst and its knowledge specialist, with no web, both on `claude-haiku-5-5`, and print each pair with its token counts, then the totals. It costs about 3 cents a run. `cli/CLAUDE.md` says more, and `cli/compare-retrieval.md` keeps the graded results.
- `pnpm scrape <url> [--pages n]`: scrape suppliers from a web page with `scrape()` in `src/lib/scrape.ts`, on `claude-haiku-5-5`: it prints each supplier's name, hours, services, prices and contact as JSON, every value as the page writes it and null for what it doesn't state, then what each page gave and the run's tokens and dollars. `--pages` (1 to 10, 1 by default) follows each page's next link. A page costs about a tenth of a cent. `cli/CLAUDE.md` says more.
- `pnpm browse --start <url> [--steps n] "<task>"`: do a task in a web page from screenshots with `browse()` in `src/lib/browse.ts`, on `claude-haiku-5-5` in the installed Chrome: each step prints its action and reason, then the result. It stops at `done`, `give_up` or the step limit (10 by default, at most 20); a step costs about $0.0003. `cli/CLAUDE.md` says more.
- `pnpm video <file> [--every n] [--ask "<question>"]`: read a recording's picture, never its sound, with `src/lib/video.ts`, on `claude-haiku-5-5`: ffmpeg takes a frame every `n` seconds (2 by default, 1 to 60), the first at 0:00, at most 90, each at most 1,024 pixels wide; the model notes each frame, 8 a call and 3 calls at a time, and merges the notes into a timeline, and `--ask` is answered from the notes in one text call, with the time. It prints the frame count, the timeline, the answer, then the tokens and dollars; a 9-second recording costs about a tenth of a cent. It runs the ffmpeg that `pnpm install` downloads with the `ffmpeg-static` package, the same build on this machine, in CI and on Vercel, which `pnpm test` runs too. `cli/CLAUDE.md` says more.
- `pnpm extract <file or url> --as invoice|email|letter|job`: extract a typed record from a document with `src/lib/extract.ts`, on `claude-haiku-5-5`: it prints the record as JSON, a confidence per field, the fields to check, then the tokens and dollars; an email costs about a twentieth of a cent. Without `--as` it says to add it. `cli/CLAUDE.md` says more.
- `pnpm knowledge:index`: index the knowledge base in `DATABASE_URL`'s Postgres, which needs pgvector (`brew install pgvector` for a Homebrew Postgres; Neon has it): each document's chunks go into the `chunks` table, with voyage-3.5 embeddings when `VOYAGE_API_KEY` is set, so search compares meanings; without it, search matches words. It prints the documents, chunks and which mode search will use. A document that hasn't changed is left alone, and `--force` writes every one again. It's the only thing that writes edits and embeddings to the index: the first search in a server process writes only the documents missing from it, such as all of them when the table is empty, and without embeddings, so search matches words until this command runs. Without a key, it keeps the embeddings already stored and says search matches words. Voyage's free tier allows 3 requests a minute without a payment method, so a full run with embeddings takes about a minute. Models explore the knowledge base with the 4 tools in `src/lib/knowledge-tools.ts`, as a person would a folder: `find` searches the index, `ls` lists, `cat` reads a document or one `path#anchor` section, and `grep` matches a line. The web chat gets `customerTools()` from `src/lib/tools.ts`, over the `faq` and `policies` sections only, with no notes and no web search; `pnpm chat` and its agents get `employeeTools()`, over all 5 sections. A path outside a set's sections answers the same as one that doesn't exist.
- `pnpm check`: lint, format check, typecheck, tests and build, then `pnpm --filter workbot-site check` for the site. Must pass before every commit; CI runs it on pushes to `main` and on pull requests.
- `pnpm --filter workbot-site <script>`: run one of the site's scripts, such as `dev` (http://localhost:3001).

## Conventions

Every change must follow these rules.

### Where files go

- `src/app/`: routes only (`page.tsx`, `layout.tsx`, `route.ts`, and so on).
- `src/components/`: shared components.
- `src/components/ui/`: shadcn/ui components. Add them with the shadcn CLI, don't write them by hand.
- `src/lib/`: shared non-UI code (helpers, clients, config).
- `src/mcp/`: MCP servers, each a function that takes its dependencies (such as a `query` function) and returns the server, so tests can run it in process. Node also runs these files directly, so they import packages and relative paths only, never `@/`.
- `cli/`: terminal programs run with Node (`pnpm chat`, `pnpm knowledge:index`), each a thin loop over plain functions that tests can call. Like `src/mcp/`, they import relative paths only, never `@/`.
- `mcp/`: the entry points `.mcp.json` starts. Each one connects to the real service and serves a server from `src/mcp/` on stdio. The SQL that sets up their database roles sits next to them.

### Server Components by default

A Server Component renders on the server and sends no JavaScript to the browser. Every component is a Server Component unless it needs state, effects, event handlers or browser APIs. Only then add `"use client"`, and put it on the smallest component that needs it, not on a page or layout.

### One module reads `process.env`

`src/lib/config.ts` is the only module that reads `process.env`. It validates each value and exports a typed `config` object; everything else imports `config` from `@/lib/config`. Add new settings there, never read `process.env` anywhere else. It imports `server-only`, so it can't be used from Client Components.

The one exception is the entry points in `mcp/`: Node runs them outside Next.js, where `config.ts` can't load, so each reads the variables it needs itself. They write only to stderr, because stdout carries the MCP protocol, and never print a value that may hold a secret.

### Sign-in guards every request and admin page

`src/lib/auth.ts` decides who is signed in, through Neon Auth, and only emails in `AUTH_ALLOWED_EMAILS` get in; `ADMIN_EMAILS` names the admins. Every Server Component that reads requests calls `requireUser(path)`, every admin one `requireAdmin(path)`, every Server Action that changes requests `requireUser` before it changes anything, and every API route that reads or changes them answers 401 without `currentUser()`. Put the check in the component that reads the data, inside its `<Suspense>`: a layout alone doesn't guard what renders under it, and the proxy's redirect only looks for the cookie.
