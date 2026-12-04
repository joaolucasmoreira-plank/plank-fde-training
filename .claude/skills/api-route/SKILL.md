---
name: api-route
description: Create an API route in src/app/api/<name>/ with Zod request and response schemas (types.ts), one handler per HTTP method that answers 400 with the validation issues on bad input (route.ts), and Vitest tests (route.test.ts). Use when the user runs /api-route <name> [methods].
argument-hint: <name> [methods] [what it should do]
disable-model-invocation: true
---

Create the API route `$ARGUMENTS`.

The first word is the route's name. The HTTP methods follow it (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, in any case); if none are given, use `GET`. Anything after them describes what the route should do. If no name was given, ask for one and stop. If what the route should accept and return isn't clear, ask one short question before writing anything.

## 1. Read the context

- `src/app/api/health/route.ts`: the existing route handler, for style.
- `src/lib/config.ts`: if the route needs a setting, read it from `config`, never from `process.env`.
- `node_modules/next/dist/docs/app/getting-started/route-handlers.md`: this Next.js version runs with Cache Components, which changes when a `GET` handler is prerendered.

## 2. Set up

- The folder is `src/app/api/<name>/`, with `<name>` in kebab-case (`UserProfile` becomes `user-profile`). If the folder already exists, stop and tell the user. Never overwrite it.
- If `zod` isn't in `package.json` dependencies, add it with `pnpm add zod`. Write against Zod 4: `import { z } from "zod"`.

## 3. Write `types.ts`

For each method, a request schema and a response schema, each exported as a Zod schema plus its inferred type under the same name:

```ts
import { z } from "zod";

export const PostEchoRequest = z.object({
  message: z.string().min(1),
});
export type PostEchoRequest = z.infer<typeof PostEchoRequest>;

export const PostEchoResponse = z.object({
  messages: z.array(z.string()),
});
export type PostEchoResponse = z.infer<typeof PostEchoResponse>;
```

- Name them `<Method><Name>Request` and `<Method><Name>Response`, in PascalCase.
- `GET` and `DELETE` take input from the query string, so every field arrives as a string: use `z.string()`, or `z.coerce.number()` and similar for other types.
- `POST`, `PUT` and `PATCH` take a JSON body.
- Schemas live here, not in `route.ts`: Next.js only allows HTTP method handlers and route config as exports from `route.ts`.

## 4. Write `route.ts`

Export one `async function` per method, named exactly as the method. Each one:

1. Reads its input: `Object.fromEntries(new URL(request.url).searchParams)` for query methods, `await request.json().catch(() => undefined)` for body methods, so malformed JSON also fails validation instead of throwing.
2. Validates it with `safeParse`. On failure, answers 400 with the issues, through one shared helper:

   ```ts
   function invalid(error: z.ZodError) {
     return Response.json(
       { error: "Invalid request", issues: error.issues },
       { status: 400 },
     );
   }
   ```

3. Answers with `Response.json({ ... } satisfies <Method><Name>Response)`, so TypeScript checks the response against its schema.

Reading `request.url` or the body keeps a `GET` handler dynamic. A `GET` that reads no request data is prerendered at build time; if it must run on every request, call `await connection()` from `next/server` first, as the health route does.

## 5. Write `route.test.ts`

Import the handlers from `./route` and the response schemas from `./types`, and call the handlers directly with a `new Request("http://localhost/api/<name>...")`. Group the tests in one `describe("/api/<name>", ...)`:

- One test per method: send valid input, expect status 200, and check the body with `<Method><Name>Response.parse(await response.json())` plus `toEqual` on the expected values.
- One test with invalid input (on a body method if there is one): expect status 400, `error` to be `"Invalid request"`, and the issue paths to name the bad fields.

## 6. Verify

1. Run `pnpm format`.
2. Run `pnpm test`. The new tests must pass.
3. Run `pnpm check`. In the build output, the route should be listed as `ƒ` (dynamic) if it reads the request.

Then report the files you created and whether you added `zod`. Do not commit; the user reviews and commits.
