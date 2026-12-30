<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## What this is

`workbot-site` is WorkBot's public site: the pages that tell visitors what WorkBot does. It is a second Next.js app in this repository, next to the WorkBot app at the root, and runs on port 3001.

Today it is one landing page (`app/page.tsx`): the product in one sentence and 3 capabilities.

## What this is not

- **Not the app.** Requests, policies, the admin area and the API live in the root app. Link to the app; don't rebuild its features here.
- **Not dynamic.** The site has no database, sign-in, forms or API routes. Every page is static and prerendered at build.
- **Not sharing code yet.** It imports nothing from the root app (`src/`, `@/lib/config`, its components or styles), and the root app imports nothing from here. Until they need the same module, copy what you need: `docs/checks.md` has the layout to move to then.

## Commands

Run them from the repository root, which has the only lockfile:

- `pnpm --filter workbot-site dev`: serve the site at http://localhost:3001.
- `pnpm --filter workbot-site check`: lint, typecheck, tests and build. The root `pnpm check` runs the same 4 tasks beside the app's.
- Add a dependency with `pnpm --filter workbot-site add <package>`.

Prettier is configured at the root, and the root `pnpm format` and `pnpm format:check` cover this folder too.

## Conventions

- Server Components only. Add `"use client"` only for state, effects, event handlers or browser APIs, on the smallest component that needs them.
- `app/`: routes. Tests sit next to the code they cover, as `*.test.ts(x)`.
- Tailwind v4, with the colours defined in `app/globals.css`.
