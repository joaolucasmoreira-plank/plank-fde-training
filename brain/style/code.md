# Code style

The rules are in the `AGENTS.md` files, which every coding agent reads. This note says where to find each one, and adds the habits that aren't written there.

## Where the rules live

- **Principles, folders, Server Components, settings and sign-in:** [the root `AGENTS.md`](../../AGENTS.md), under Principles and Conventions.
- **API routes:** [`src/app/api/AGENTS.md`](../../src/app/api/AGENTS.md).
- **Terminal programs:** [`cli/AGENTS.md`](../../cli/AGENTS.md).
- **The public site:** [`site/AGENTS.md`](../../site/AGENTS.md).
- **New components and new routes:** [the component skill](../../.claude/skills/component/SKILL.md) and [the api-route skill](../../.claude/skills/api-route/SKILL.md).
- **Formatting and types:** Prettier, ESLint and [strict TypeScript](../../tsconfig.json) decide. Don't argue with them in review.

## Habits

- **Comments say why.** The code says what. [`src/lib/schema.ts`](../../src/lib/schema.ts) explains why each statement must be safe to run again.
- **Name every limit.** Put it in a constant with a comment and its unit, as [`src/lib/extract.ts`](../../src/lib/extract.ts) does, never a bare number in the middle of a function.
- **Test against a real database.** Prefer the embedded one in [`src/lib/db.ts`](../../src/lib/db.ts) to a mock, and mock the model calls, which cost money.
- **Retried work must be safe to repeat.** Give each message or row a key, as [`src/lib/notify.ts`](../../src/lib/notify.ts) does.
- **Change the schema by adding.** Add a new statement to [`src/lib/schema.ts`](../../src/lib/schema.ts) instead of editing an old one.
- **Count the cost of a model call.** Use the smallest model that does the job, and let [`src/lib/tracing.ts`](../../src/lib/tracing.ts) record it.
