# The checks

`pnpm check` runs what a change must pass before a commit, on a laptop and in CI. The [end-to-end tests](#the-end-to-end-tests) aren't part of it: CI runs them beside it. It runs its 10 tasks in parallel, and a task that already passed with the same inputs is restored from a cache instead of run again. [Turborepo](https://turborepo.dev) does both, from the list in [`turbo.json`](../turbo.json).

| App                | Tasks                                                                        |
| ------------------ | ---------------------------------------------------------------------------- |
| WorkBot (the root) | `generate:check`, `lint`, `format:check`, `typecheck`, `test` and `build`    |
| The public site    | `lint`, `typecheck`, `test` and `build`. The root's `format:check` covers it |

Each app's build waits for its typecheck, because both write to `.next`. The rest run side by side.

- **A task fails:** the check stops and names it. It runs again next time, and the tasks that had passed are restored.
- **`pnpm check --force`:** runs everything, whatever the cache holds. Use it after a new version of Node, which the cache doesn't notice, or when a restored result looks wrong.

## The times

Measured on 2026-12-30, on a laptop with 10 cores, in 2 pairs of runs, one right after the other:

| On a laptop                    | First pair | Second pair |
| ------------------------------ | ---------- | ----------- |
| Before: one task after another | 128 s      | 151 s       |
| Now, with an empty cache       | 80 s       | 113 s       |
| Now, with nothing changed      | 0.2 s      | 0.2 s       |

The laptop slowed down as the runs went on, so compare within a pair. With other heavy work running beside it, the gain disappears: 2 more pairs took 105 s against 110 s, and 111 s against 103 s.

| In CI, on GitHub's machines              | The `pnpm check` step                |
| ---------------------------------------- | ------------------------------------ |
| Before: the last 5 runs on `main`        | 161, 201, 212, 244 and 252 s         |
| Now, with an empty cache                 | 171 s                                |
| Now, with only the site's tasks restored | 230 s                                |
| Now, the same commit again               | Under 1 s, and 2 s to load the cache |

Each is 1 run. The app's tests took 170 s of the first and 229 s of the second, so a full run in CI isn't clearly faster than before. What CI gains is on a commit it already checked.

The tests take nearly all of a full run, so running the rest beside them saves only the rest.

## The end-to-end tests

`pnpm test:e2e` takes 3 things from their first step to the running app, in [`e2e/flows.e2e.ts`](../e2e/flows.e2e.ts):

- **A new customer:** its 2 files, then its assistant's name on the home page.
- **A rule:** proposed by a scripted model and approved, then a ticket that gets its team.
- **An entity:** its description, `pnpm generate`, then a record saved through its API and shown on its page.

They add all 3 to one temporary copy of the repository, build it once and serve it from an empty database in memory, so a broken build fails them together, and so does an error while adding the rule or the entity. They need no key. The build downloads its fonts from Google, as any first build does, so they need the internet. They remove the copy when they end. Stopped with Ctrl+C, they can leave a `workbot-e2e-` folder in the system's temporary folder.

`pnpm check` doesn't run them, so run them before a pull request that changes how a customer, a rule or an entity works. In CI they have a job of their own, `e2e`, on every pull request, on its own machine so neither job slows the other. They took 20 s on the laptop above. In their first run in CI, on 2026-12-30, the whole `e2e` job took 63 s and `check` 270 s, so a pull request waits no longer than before.

**How they sign in:** they make a session cookie signed with a secret made for that run, and the app checks it as it checks a real one. Nothing in the app is turned on for them. The email code isn't tested. A new version of `@neon/auth` can change the cookie, and then these tests fail.

## What runs again

| What changed                                                 | What runs                                       |
| ------------------------------------------------------------ | ----------------------------------------------- |
| Nothing                                                      | Nothing                                         |
| A page of the site, in `site/app`                            | The site's 4 tasks, and the root's format check |
| Any other file of the app, `docs` and the workflows included | The app's 6 tasks                               |
| The site's settings, such as `site/next.config.ts`           | All 10, since one of the app's tests reads them |
| `CUSTOMER`                                                   | The app's tests and build                       |
| Another setting, or `.env.local`                             | The app's build                                 |

The app's tasks read every file outside `site/app`, even when most don't need them all. The tests read pages in `docs`, the rules files and the workflows, so a shorter list would be easy to get wrong, and a wrong one hides a failure.

A task sees only the variables `turbo.json` lists for it. When you add a setting to `src/lib/config.ts`, add it to the build's `env` there: `scripts/turbo.test.ts` fails until you do.

## Where the cache is

- **On a laptop:** in `.turbo/cache`, which git ignores, 500 MB at most. The oldest results go first.
- **In CI:** in GitHub's own cache, saved for each commit whose check passes. A commit starts from its own, or from the latest one its branch or `main` has, cut to 50 MB so it stays quick to load. A pull request from a fork runs everything, since one of its commits could save a made-up pass for the next. There is no outside service or account, and Turborepo's usage data is turned off.
- **On Vercel:** not used. `vercel.json` sets the build command to `pnpm build`, so a deploy always builds.

A saved build holds what `pnpm start` needs, without Next.js's cache or the files of `pnpm dev`. It can hold what the build read from `.env.local`, so don't share the folder.

## When the apps share code

The app is at the root and the site in `site/`, and they share nothing. **Sharing code is what triggers a move**, not a third app or a slow check: the first time both need the same module, move to this layout.

```
apps/
  workbot/     the app: src, content, cli, mcp
  site/        the public site
packages/
  <shared>/    one folder per thing both use, such as ui
```

The root keeps only the lockfile, `turbo.json`, and what covers both apps: Prettier, the scripts, the docs and the brain. Each package then lists what it uses, so a change to one runs only the tasks that depend on it. The move also changes Vercel's root directory, the paths in the workflows and in every `AGENTS.md`, so it gets a ticket of its own.
