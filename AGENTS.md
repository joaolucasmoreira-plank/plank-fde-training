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

Claude Code tooling lives in `.claude/`: the skills `/component`, `/api-route`, `/pre-deploy`, `/pr-review`, `/pr-loop`, `/refine-issue`, `/repo-overview` and `/issues-overview`; the reviewer agents `bug-hunter`, `performance-reviewer` and `security-reviewer`, which `/pr-review` runs together; and a `PostToolUse` hook in `settings.json` that runs Prettier on every file Claude edits or writes. `.mcp.json` registers the `database` MCP server, which gives Claude Code read-only access to Postgres. It logs in with `MCP_DATABASE_URL`, never the app's `DATABASE_URL`, as a role that can only read: `mcp/database-role.sql` creates it, and the server won't start if its role could change anything. It also registers the `posthog` MCP server, which reads the PostHog project's events with a personal API key (`POSTHOG_PROJECT_ID` and `POSTHOG_PERSONAL_KEY`), never the app's `POSTHOG_KEY`.

Some folders have their own `CLAUDE.md` with the rules for working there. Read it before changing anything in that folder:

- `src/app/api/CLAUDE.md`: how an API route is laid out, its schemas, status codes, and what a handler may do.
- `content/policies/CLAUDE.md`: one policy per file, the front matter each needs, and how to write one.
- `site/AGENTS.md`: what the public site is and what it is not.

## Commands

Use pnpm only, never npm or yarn.

- `pnpm dev`: start the development server.
- `pnpm build`: create a production build.
- `pnpm start`: serve the last production build (run `pnpm build` first).
- `pnpm lint`: run ESLint.
- `pnpm typecheck`: generate Next.js route types (`next typegen`), then run `tsc --noEmit`.
- `pnpm test`: run the Vitest tests once (`vitest run`). Tests sit next to the code they cover, as `*.test.ts(x)`. They run in Node; a component test that clicks or types starts with `// @vitest-environment happy-dom`.
- `pnpm test:live`: run the live tests (`*.live.test.ts`, with `vitest.live.config.mts`), which call the real Anthropic API with `ANTHROPIC_API_KEY` from `.env.local`, and Qwen through Ollama when it runs on this machine (skipped when it doesn't). Each run costs a fraction of a cent, so `pnpm test`, `pnpm check` and CI leave them out. Run it after changing `src/lib/providers.ts`, `src/lib/research.ts`, `src/lib/chat.ts`, `src/lib/generate.ts`, the catalog (`src/lib/catalog.ts`), the model list (`src/lib/models.ts`), or the Anthropic SDK or AI SDK version, and before merging a PR that touches them.
- `pnpm chat`: chat with WorkBot in the terminal, through a session (`src/lib/session.ts`) that keeps the conversation. Flags `--provider` (`anthropic` or `qwen`), `--model`, `--effort` (Anthropic only), `--temperature` (Qwen only) and `--max-tokens` set the request; The model can call the tools in `src/lib/tools.ts`, up to 8 requests a turn, and each call shows dimmed with its input. `/research <question>` answers from the policies, and the web when `BRAVE_SEARCH_API_KEY` is set, through the chain in `src/lib/research.ts`: the provider's first model plans, its last takes notes on each source and writes an answer that cites them; its requests count in `/cost` but stay out of the conversation. `/help` lists the commands to switch models or providers mid-conversation, show or replace the system prompt, research a question and see the cost. Anthropic reads `ANTHROPIC_API_KEY` from `.env.local`, and each reply costs a little. Qwen runs free on this machine through Ollama, set up once with `brew install ollama`, `brew services start ollama` and `ollama pull qwen3.5:9b` (about 6.6 GB); only the terminal chat calls it, never the deployed app.
- `pnpm format`: format all files with Prettier.
- `pnpm format:check`: check formatting without changing files.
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
- `cli/`: terminal programs run with Node (`pnpm chat`), each a thin loop over plain functions that tests can call. Like `src/mcp/`, they import relative paths only, never `@/`.
- `mcp/`: the entry points `.mcp.json` starts. Each one connects to the real service and serves a server from `src/mcp/` on stdio. The SQL that sets up their database roles sits next to them.

### Server Components by default

A Server Component renders on the server and sends no JavaScript to the browser. Every component is a Server Component unless it needs state, effects, event handlers or browser APIs. Only then add `"use client"`, and put it on the smallest component that needs it, not on a page or layout.

### One module reads `process.env`

`src/lib/config.ts` is the only module that reads `process.env`. It validates each value and exports a typed `config` object; everything else imports `config` from `@/lib/config`. Add new settings there, never read `process.env` anywhere else. It imports `server-only`, so it can't be used from Client Components.

The one exception is the entry points in `mcp/`: Node runs them outside Next.js, where `config.ts` can't load, so each reads the variables it needs itself. They write only to stderr, because stdout carries the MCP protocol, and never print a value that may hold a secret.

### Sign-in guards every request and admin page

`src/lib/auth.ts` decides who is signed in, through Neon Auth, and only emails in `AUTH_ALLOWED_EMAILS` get in; `ADMIN_EMAILS` names the admins. Every Server Component that reads requests calls `requireUser(path)`, every admin one `requireAdmin(path)`, every Server Action that changes requests `requireUser` before it changes anything, and every API route that reads or changes them answers 401 without `currentUser()`. Put the check in the component that reads the data, inside its `<Suspense>`: a layout alone doesn't guard what renders under it, and the proxy's redirect only looks for the cookie.
