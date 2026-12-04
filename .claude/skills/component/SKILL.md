---
name: component
description: Create a shared component in src/components/ from the shadcn/ui primitives, with a Vitest test beside it, following the site-header pattern. Use when the user runs /component <Name>.
argument-hint: <Name> [what it should show]
disable-model-invocation: true
---

Create the component `$ARGUMENTS`.

The first word is the component's name; anything after it describes what the component should show. If no name was given, ask for one and stop. If the name is clear but its purpose isn't, ask one short question before writing anything.

## 1. Read the pattern

Before writing anything, read these two files. They are the pattern to match:

- `src/components/site-header.tsx`: the component
- `src/components/site-header.test.tsx`: its test

Match their style: imports grouped and ordered the same way, a named function export, Tailwind classes, `@/` import paths, and `config` from `@/lib/config` for app-wide values such as the product name.

## 2. Work out the names

- Export name: PascalCase, e.g. `UserCard`. Accept `user-card` or `userCard` too and convert.
- File name: kebab-case, e.g. `src/components/user-card.tsx`.
- Test file: beside it, e.g. `src/components/user-card.test.tsx`.

If either file already exists, stop and tell the user. Never overwrite it.

## 3. Write the component

- Build it from the shadcn/ui primitives in `src/components/ui/` (list the folder to see what's installed), imported from `@/components/ui/<primitive>`.
- If a primitive it needs isn't installed, add it with `pnpm exec shadcn add <primitive>`. Never write files in `src/components/ui/` by hand.
- Keep it a Server Component. Add `"use client"` only if it needs state, effects, event handlers or browser APIs, and then say why in your summary.
- A Client Component must never import `@/lib/config`: it is server-only, and Next.js fails the build. The test won't catch this, because Vitest maps `server-only` to a no-op. Instead, keep the component a Server Component that reads `config` and passes only the values it needs as props to a small interactive child marked `"use client"`.
- Export it as a named function: `export function UserCard() { ... }`. No default export.
- Do not create or edit an `index.ts` barrel file. This project imports components by path (`@/components/user-card`).

## 4. Write the test

Match `site-header.test.tsx`:

- Render with `renderToStaticMarkup` from `react-dom/server`.
- Import the component through `@/components/<kebab-name>`.
- Use one `test` whose name says what the component shows, and `expect(markup).toContain(...)` for the text and attributes that matter (headings, labels, `href`s).

## 5. Verify

1. Run `pnpm format`.
2. Run `pnpm test`. The new test must pass.
3. Run `pnpm check`.

Then report the two files you created and any primitive you added. Do not commit; the user reviews and commits.
