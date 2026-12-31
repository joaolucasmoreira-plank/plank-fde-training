# API routes

Rules for every route under `src/app/api/`. Scaffold new routes with `/api-route <name> [methods]`, which writes the files below.

The one exception is `/api/inngest`: Inngest's SDK writes its handler (`serve` from `inngest/next`), so it has no `types.ts`, no sign-in and no rate limit. The engine calls it, never a person: on Vercel the SDK checks each call's signature with `INNGEST_SIGNING_KEY`, a sync included (`enableUnauthedSync: false`), and refuses every call without the key; off Vercel it runs in development mode for the local dev server. Its test checks only what the app serves and that unsigned calls are refused.

`/api/github-webhook` is called by GitHub, never a person, so the signature GitHub puts on the raw body takes the place of the sign-in, and it has no rate limit. It reads the body with `readCapped`, checks the signature before it parses anything, and answers 204 to a delivery that isn't about a ticket.

The routes of the entities in `content/entities`, such as `/api/admin/vendors`, are written by `pnpm generate`: never edit them. Each is a `route.ts` that calls `getRecords` and `postRecord` from `src/lib/entity-route.ts`, which follow the rules below. They have no `types.ts`: `inputSchema` and `EntityRecord` in `src/lib/entity.ts` are the contract, and an unknown field is refused. `docs/entities.md` has the rest.

## A route is a folder with three files

`src/app/api/<name>/`, with `<name>` in kebab-case:

- `route.ts`: one exported `async function` per HTTP method, named exactly as the method (`GET`, `POST`, ...). Next.js only allows method handlers and route config as exports here, so nothing else is exported.
- `types.ts`: the Zod schemas, a request and a response schema per method, named `<Method><Name>Request` and `<Method><Name>Response` in PascalCase. Each is exported as a schema plus its inferred type under the same name. Error bodies get a schema here too.
- `route.test.ts`: Vitest tests that call the handlers directly with a `new Request("http://localhost/api/<name>...")`.

## The schemas are the contract

`types.ts` is the route's public contract. Clients and tests rely on it, so change it on purpose, never as a side effect.

- Every input is parsed with `safeParse` before it is used. Query methods (`GET`, `DELETE`) parse `Object.fromEntries(new URL(request.url).searchParams)`, where every value is a string, so use `z.coerce` for numbers. Body methods (`POST`, `PUT`, `PATCH`) parse a JSON body.
- Every response is written as `Response.json({ ... } satisfies <Method><Name>Response)`, so TypeScript checks it against its schema.
- When a schema already exists in `src/lib` (as `requestInputSchema` does for the intake form), reuse it, so the API and the UI accept the same input.
- Tests check each success body with `<Method><Name>Response.parse(...)`, and each error body with its error schema.
- A route called by a library's client takes that client's body as it is sent: `/api/generate` accepts `useUIStream`'s `{ prompt, context, currentSpec }`, reads an empty `currentSpec` as a new page, and checks `context.previousSpec` without using it.

## Status codes

| Code | When                                                                                                                        | Body                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 200  | A read, or any other success that doesn't create something.                                                                 | The method's response schema.                                              |
| 201  | A `POST` that created something.                                                                                            | The method's response schema, holding what was created.                    |
| 400  | Input failed validation, the body isn't valid JSON, or a service's `X-WorkBot-User` isn't an email.                         | `{ error: "Invalid request", issues: [{ path, message }] }`, nothing else. |
| 401  | No one is signed in, the person isn't on the list, or the key is wrong, revoked or expired. Checked first, before the body. | `{ error }`, saying which, with `Cache-Control: no-store`.                 |
| 403  | The person's or service's level is too low, or a browser sent form data from another site.                                  | `{ error }`                                                                |
| 413  | The body is over the route's size limit. Refused before it is read.                                                         | `{ error }`                                                                |
| 415  | A body method was sent without the `Content-Type` it takes.                                                                 | `{ error }`                                                                |
| 429  | The person or service went over a rate limit from `@/lib/rate-limit`.                                                       | `{ error: "Too many requests" }`, with `Retry-After` and `no-store`.       |
| 404  | The route doesn't exist, or a route with a dynamic segment doesn't find what it names.                                      | `{ error }` for a route's own 404.                                         |
| 405  | A method the route doesn't export. Next.js answers this itself.                                                             | None.                                                                      |
| 502  | A model answered, but not with something valid, such as intake's triage.                                                    | `{ error }`, with `no-store`. Nothing was saved.                           |
| 503  | Something the route depends on, such as the database, didn't answer.                                                        | The route's error schema, saying what didn't answer and nothing more.      |

Every 400 has the same shape, so clients handle all of them one way. Body methods read the body with `readJson(request, maxBytes)` and answer 400 with `invalid(issues)`, both from `@/lib/json-body`, so the 400, 413 and 415 are written in one place. A route that also takes a file, such as `/api/documents`, reads multipart bodies with `readForm(request, maxBytes)`, which refuses a form a browser sent from another site with a 403, since a cross-site form needs no CORS preflight. Its issues keep only `path` and `message`: Zod issues can carry the input back, and the client doesn't need it. Malformed JSON is a 400 with an issue at path `[]`, rejected before validation.

Answers that depend on stored data send `Cache-Control: no-store`.

Every route that reads or changes requests, or costs money to answer (`/api/chat`, `/api/documents`, `/api/generate`, `/api/intake`, `/api/transcribe`, `/api/voice`), calls `apiUser(request, level)` from `@/lib/api-user` first, and sends the refusal it answers (401, 403, or for a service's key also 400 and 503), which are written only there. It gives the `caller`, a signed-in person or a service: count limits by `caller.id` and charge model calls to `caller.person`. Reading takes a `viewer`, and changing something or calling a model an `agent`. The proxy doesn't run on `/api`, so the route is the only check. `/api/health` stays open, but names the deployed commit only to a signed-in person.

A route that creates something or costs money to answer also takes a rate limit from `@/lib/rate-limit` (`takeRateLimit`), per person or service and counted in Postgres, after the input is valid and just before the work: `POST /api/requests`, `POST /api/intake` and `POST /api/documents` share `requestCreationLimit` with the intake form, `/api/chat` has `chatReplyLimit`, `/api/voice` takes `chatReplyLimit` for each turn and `requestCreationLimit` just before it files, `/api/transcribe` has `transcriptionLimit`, and `/api/generate` has `generateLimit`. Invalid input doesn't count. When the count can't be read, the route answers 503 rather than skipping the limit.

A route that streams, such as `/api/chat`, answers 200 with its stream once the input is valid. Everything checkable is checked before the stream starts, so a bad request gets a 400, never a stream that fails partway.

## Handlers hold no logic of their own

A handler does HTTP and nothing else: read the input, validate it, call `src/lib`, answer. What a request means (saving, listing, counting, deciding) lives in `src/lib`, so pages, Server Actions and routes share one implementation and it is tested once, without HTTP.

- Read and write data through `src/lib` (`createRequest`, `listRequests`, ...), never inside the handler.
- Read settings from `config` (`@/lib/config`), never from `process.env`.
- A `GET` that reads no request data is prerendered at build time. If it must run on every request, call `await connection()` from `next/server` first; tests then mock `connection`.
