# Fleet tasks

50 tasks for agents that work at the same time, one session each. No two change the same file, so none has to wait for another or merge with it. Reading any file is fine.

Each section is a brief with the fields of the [task form](../../.github/ISSUE_TEMPLATE/task.yml), and becomes one GitHub issue labeled `fleet`:

```
node scripts/fleet.mjs file docs/fleet/tasks-1.md --dry-run
```

The line under a title names the issue the task updates, or says `new`. `Changes:` lists every file the task may change, tests included. Line numbers are those of `main` at `2a69cd8`. An agent that finds it needs another file stops and says so, and one that would change `AGENTS.md`, the README or `docs/architecture.md` proposes the wording in its pull request.

## Tell the uploader about a refused document when the step is retried

Issue: #201

### Goal

The uploader always hears that their document was refused. Today the `classify` step marks the item `rejected`, then returns. If the function stops between the two, Inngest runs the step again, finds an item that is past `received`, takes it for one that belongs to an earlier run and skips it. The item stays `rejected`, and the message to the uploader is never written.

### Acceptance criteria

- [ ] When `classify` runs again on an item it already rejected, the run goes on to tell the uploader, with the saved refusal;
- [ ] The uploader gets that message once, however often the step or the run repeats;
- [ ] The retry doesn't call the model again;
- [ ] An item in any other status past `received` is still left alone, and so is one a reviewer rejected.

### Constraints

- Keep the item's statuses and the notification's key (`<item id>:rejected`) as they are.
- A reviewer's rejection uses the same status and the same key, so tell the two apart: only a refusal has no kind and carries an `error`.
- No change to the table's schema.
- `src/lib/notify.ts` belongs to #202: read it only.

### Related code and docs

Changes: `src/inngest/document-approval.ts`, `src/inngest/document-approval.test.ts`

- `src/inngest/document-approval.ts:76-107` (`classify` and the refusal's `notify`)
- `src/lib/inbox.ts` (`getItem`, `updateItem`), `src/lib/notify.ts`
- `AGENTS.md` (the paragraph on `document-approval`), `brain/architecture/decisions.md` (D11, D12)
- #202, on writing a message under the same key, and #204, on the `file` step in the same workflow

### Test

In `src/inngest/document-approval.test.ts`:

- a run on an item already marked `rejected`, with no kind and an `error`, writes one message to the uploader's email that holds the saved refusal, and calls no model;
- a second such run adds no second message;
- a run on an item a reviewer rejected, seeded with a kind and no `error`, does nothing.

The cases for a `stored` item and an ordinary rejection already pass: keep them.

## Return the existing message when two runs write the same notification key

Issue: #202

### Goal

Writing a message under a key that another run is writing at the same moment returns that message. Today the losing insert waits for the winner, then does nothing, but the same statement still reads the table as it was before the winner committed. It finds no row, so `Notification.parse(undefined)` throws. Inngest retries the step and the retry works, but it costs a retry and leaves a misleading error in the log.

### Acceptance criteria

- [ ] When two calls to `notify` with the same key overlap, both return the same message and neither throws;
- [ ] The outbox holds one message for that key, with the first writer's text, link and recipient;
- [ ] Calls without a key still write a message each.

### Constraints

- The first message under a key wins: a later call never changes it.
- Keep it to one statement, with no transaction or lock around it.
- Keep `notify`'s arguments and what it returns.

### Related code and docs

Changes: `src/lib/notify.ts`, `src/lib/notify.test.ts`

- `src/lib/notify.ts:47-73` (`notify`)
- `src/lib/schema.ts:203-206` (`notifications.key` and its unique index)
- Callers: `src/inngest/document-approval.ts`, `src/inngest/reminders.ts`, `src/inngest/watch.ts`
- `AGENTS.md` (the `notifications` outbox), `brain/architecture/decisions.md` (D12)

- #201, which relies on the key to tell the uploader once

One option is `on conflict (key) do update set key = excluded.key returning …`, which returns the existing row and changes nothing in it.

### Test

- First, reproduce the fault on a local Postgres with two connections: the first inserts the key inside a transaction and holds it, the second calls the same statement and waits, then the first commits. The second returns no row today, and the first's id after the change. Put the steps and both ids in the pull request.
- `src/lib/notify.test.ts` already covers two calls one after the other, and passes today, since its embedded database runs one statement at a time. Extend it to check that the second call changes neither the text, the link nor the recipient.

## Count a review reminder only when someone was told

Issue: #203

### Goal

The reminders run reports only the reminders it sent. Today, when `ADMIN_EMAILS` names no one, each waiting document still counts in `reminded`, though no message was written. Someone reading the run in Inngest would think the reviews had been chased.

### Acceptance criteria

- [ ] With no admin emails, the run returns `reminded: 0` and writes no review reminder;
- [ ] With one or more admins, a waiting document counts once, however many admins are told;
- [ ] Check-ins with teams still go out when there are no admins.

### Constraints

- Only the count changes: keep the messages, their keys and the steps' ids.
- Don't fail the run when there are no admins, since the check-ins don't depend on them.

### Related code and docs

Changes: `src/inngest/reminders.ts`, `src/inngest/reminders.test.ts`

- `src/inngest/reminders.ts:42-62`
- `src/lib/config.ts` (`adminEmails`)
- `AGENTS.md` (the paragraph on `reminders`)

### Test

In `src/inngest/reminders.test.ts`: with no admins, one document waiting for more than a day and one request open for more than a week, the run returns `{ reminded: 0, checkedIn: 1 }` and the outbox holds only the check-in.

## Read only the totals the hourly watch needs

Issue: #205

### Goal

The hourly watch reads only what it compares. It needs 3 numbers: the last hour's calls and failures, and the last 24 hours' dollars. Today it calls `traceSummary` twice, which runs 8 queries, including percentiles, the spend by tenant and prompt, and the latest calls, and it drops most of the result.

It runs once an hour, so the waste is small now. It grows with the `traces` table's daily volume.

### Acceptance criteria

- [ ] The watch reads its numbers in at most 2 queries;
- [ ] Both alerts go out in the same cases, with the same text and keys as today;
- [ ] `/admin/traces` shows the same figures as before.

### Constraints

- A call a person stopped still counts as a call and never as a failure.
- Share the definitions of calls, failures and dollars with `traceSummary`, so the page and the alerts can't disagree.
- Out of scope: deleting old traces. `AGENTS.md` says they are never deleted.

### Related code and docs

Changes: `src/inngest/watch.ts`, `src/inngest/watch.test.ts`, `src/lib/tracing.ts`, `src/lib/tracing.test.ts`

- `src/inngest/watch.ts:21-38` (`read-traces`)
- `src/lib/tracing.ts:330-372` (`traceSummary`)
- `src/lib/schema.ts:228` (`traces_created_at_idx`, which both queries can use)
- `src/components/traces.tsx`, the other caller
- `AGENTS.md` (the paragraphs on `watch` and traces), `brain/architecture/decisions.md` (D13)

### Test

- `src/lib/tracing.test.ts`: the new read counts calls, failures and dollars within its window, leaves out older rows and doesn't count a stopped call as a failure.
- `src/inngest/watch.test.ts`: count the queries on `traces` while `read-traces` runs and expect at most 2, which fails today. The existing alert tests pass without changes to what they expect.

## Refuse a whole domain in ADMIN_EMAILS at startup

Issue: #206

### Goal

`ADMIN_EMAILS` accepts a whole domain, such as `@example.com`, and sign-in honours it. But WorkBot writes to each entry when a document needs a review, and `notify()` refuses anything that isn't an email or a team. With a domain in the list, every document that needs a review ends as `failed`, and so do the daily reminders about waiting documents.

Once this is done, a domain in `ADMIN_EMAILS` stops the app at startup with a message that says what to write instead, as `.env.example` already promises.

### Acceptance criteria

- [ ] The app refuses to start when `ADMIN_EMAILS` holds a domain, alone or among emails, and the error names the variable and the entry;
- [ ] The error for `ADMIN_EMAILS` asks for emails only, and doesn't offer a domain;
- [ ] `AUTH_ALLOWED_EMAILS` still accepts both emails and domains;
- [ ] Emails in `ADMIN_EMAILS`, blank entries and an unset variable work as they do today.

### Constraints

- Don't make `notify()` accept a domain: there is no one to write to.
- `src/lib/config.ts` stays the only module that reads `process.env`.
- A deployment that sets a domain in `ADMIN_EMAILS` would stop starting. An agent can't check that: say in the pull request that the maintainer must, before merging.

### Related code and docs

Changes: `src/lib/config.ts`, `src/lib/config.test.ts`, `.env.example`

- `src/lib/config.ts:225-243`: `readEmailList`, used for both lists at the end of `config`
- `src/lib/notify.ts:28-31`: the recipients `notify()` accepts
- `src/inngest/document-approval.ts` (`ask-for-review`) and `src/inngest/reminders.ts`: where it fails
- `.env.example:75-78`
- `brain/architecture/decisions.md`, D5 and D11

### Test

- `src/lib/config.test.ts`: `ADMIN_EMAILS` with `@example.com`, alone and beside an email, throws an error that names the variable and the entry, and asks for emails only; the same value in `AUTH_ALLOWED_EMAILS` is accepted. Two cases there run both variables through a domain today, the one on blank entries included: split both.

## Stop filing a request when the caller has left /api/voice or /api/intake

Issue: #208

### Goal

Intake checks whether the caller has gone before it files, so nobody gets a request they never saw, or two when they send it again. On Vercel that check never fires for `/api/voice` and `/api/intake`: a function learns that its client left only when `vercel.json` sets `supportsCancellation` for its route, and only `/api/chat` and `/api/generate` do. Ending a voice call while WorkBot thinks can still file the request.

Once this is done, a caller whose leaving is noticed before the request is written leaves nothing behind.

### Acceptance criteria

- [ ] `vercel.json` sets `supportsCancellation` for `src/app/api/voice/route.ts`, `src/app/api/intake/route.ts` and `src/app/api/transcribe/route.ts`;
- [ ] The voice and intake routes pass Next.js's `after` to `withTrace` as `keepAlive`, so a cancelled call's trace is still saved;
- [ ] On a preview, ending a call while WorkBot is thinking about its last turn files no request;
- [ ] The pull request proposes the wording for `AGENTS.md`, so it names all 5 routes where it describes `supportsCancellation`.

### Constraints

- Don't edit the root `AGENTS.md`: other tasks run at the same time.
- A caller who stays gets the same answers and status codes as today.
- A request already saved, or being written, when the caller leaves stays: the check comes before the insert.
- The transcription route needs only its line in `vercel.json`, for #221, which changes its code. It has no trace to keep.
- The Vercel behaviour is taken from `AGENTS.md` and wasn't tested on a deployment, so confirm it on the preview.

### Related code and docs

Changes: `vercel.json`, `src/app/api/voice/route.ts`, `src/app/api/voice/route.test.ts`, `src/app/api/intake/route.ts`, `src/app/api/intake/route.test.ts`

- `vercel.json`
- `src/app/api/voice/route.ts:82-87` and `src/app/api/intake/route.ts:84-87`
- `src/lib/intake.ts:161-163`: the check before filing
- `src/components/voice-line.tsx:228-241`: hanging up aborts the call
- `src/app/api/generate/route.ts:97`: the pattern to follow
- `src/lib/tracing.ts:34-37`: `keepAlive`
- `src/app/api/AGENTS.md`

### Test

- `src/app/api/voice/route.test.ts` and `src/app/api/intake/route.test.ts`: `withTrace` gets `after` as its `keepAlive`, which fails today. That a request aborted before filing files nothing is already tested in `src/lib/intake.test.ts`.
- By hand on the preview, signed in: let one call file a request, to know that filing works, then end another on its last turn and check that `/requests` has no second one. If you can't sign in, leave this to the reviewer and say so.

## Strip characters Postgres refuses from a document's record before saving it

Issue: #210

### Goal

A document's record comes from a model and is saved as `jsonb`. Postgres refuses a NUL character (`\^@`) and half of a surrogate pair (half an emoji) in `jsonb`, so one of them in any field makes the save fail after the model calls are paid for. The person is told that WorkBot couldn't file the document, and the inbox retries paid steps until the item is `failed`.

Both database errors were reproduced on an in-memory database. A model returning such a character hasn't been seen, but a badly encoded PDF makes it plausible.

Once this is done, such a document is filed, without those characters.

### Acceptance criteria

- [ ] A record with a NUL in a field, nested ones included, is saved without it, through `POST /api/documents`, the new-request page and the inbox;
- [ ] A record with an unpaired surrogate is saved too;
- [ ] Whole emoji and accented letters are kept;
- [ ] The pull request says whether saving a recording or a report fails the same way, with what was tried.

### Constraints

- Write one function that cleans a record, and call it where each of the 2 modules saves one. `src/lib/extract.ts` belongs to another task.
- Clean only these characters: anything else that breaks a schema still fails loudly.
- No change to the tables.
- Check `src/lib/recordings.ts` and `src/lib/reports.ts` without changing them: #175 changes the first.

### Related code and docs

Changes: `src/lib/documents.ts`, `src/lib/documents.test.ts`, `src/lib/inbox.ts`, `src/lib/inbox.test.ts`

- `src/lib/documents.ts:257-282`: saves the record, its confidences and its fields to review
- `src/lib/inbox.ts:120-140`: `updateItem`
- `src/lib/recordings.ts:47-53` and `src/lib/reports.ts:66-72`: save model output as `jsonb` the same way; whether either can fail wasn't checked
- `src/lib/notify.ts:35-37`: strips NUL from a message
- #49 and #93: closed issues of the same kind

### Test

- `src/lib/documents.test.ts` and `src/lib/inbox.test.ts`: save a record with a NUL, with an unpaired surrogate and with a whole emoji, and read each back.

## Show the day in the inbox's Updated column

Issue: #211

### Goal

The inbox shows when an item last changed as `HH:MM UTC` alone. An item can wait 3 days for a review, so `09:15 UTC` may be today or the day before yesterday, and an admin can't tell which has waited longest without hovering over each one.

Once this is done, a time that isn't from today says which day it's from.

### Acceptance criteria

- [ ] A time from today, in UTC, shows as it does now, such as `09:15 UTC`;
- [ ] A time from any other day shows the day too, such as `19 Dec, 09:15 UTC`;
- [ ] The full time still shows on hover;
- [ ] The outbox below the table follows the same rule where it shows a time;
- [ ] At phone width the table still scrolls sideways in its own box, and the page doesn't.

### Constraints

- Keep UTC, and keep it a Server Component.
- No date library: `Intl.DateTimeFormat` is enough.

### Related code and docs

Changes: `src/components/inbox.tsx`, `src/components/inbox.test.tsx`

- `src/components/inbox.tsx:83-96`: `clock` and `Time`
- `brain/style/writing.md`

### Test

- `src/components/inbox.test.tsx`: with a fixed clock, an item changed today, one changed yesterday, and one changed just before midnight UTC, each with the full time in its `title`; the same for a message in the outbox.
- By hand: open the page at 390 pixels wide, or say in the pull request that you couldn't.

## Plan again when a research plan has only searches and search is off

Issue: #219 · Linear: WB-135

### Goal

Without `BRAVE_SEARCH_API_KEY`, the research chain skips web searches, but the planner is never told. It can answer with searches and no policies. That plan is accepted, every search is skipped, and the run fails with "The plan chose only searches…", with its second planning attempt unused.

Once this is done, the planner knows whether it can search, and a plan with nothing the chain can read is asked for again.

### Acceptance criteria

- [ ] Without a key, the plan's prompt says that web search is off;
- [ ] Without a key, a plan with only searches counts as empty, and the model is asked once more, with the reason;
- [ ] After 2 such plans, the run fails with an error that says search is off because the key isn't set;
- [ ] With a key, planning works as it does today.

### Constraints

- Keep the limit of 2 planning attempts.
- The planning prompt changes, so raise its version, now `workbot/research-plan@1` (`src/lib/research.ts:102`), and leave the other steps' versions alone.

### Related code and docs

Changes: `src/lib/research.ts`, `src/lib/research.test.ts`

- `src/lib/research.ts:112-145`: where the searches are dropped and the run fails
- `src/lib/research.ts:213-250`: `makePlan`
- `src/lib/research.ts:384-395`: `planSystem` and `planPrompt`
- `cli/AGENTS.md`: the research chain

### Test

- `src/lib/research.test.ts`: without a key, the first planning prompt says search is off, and a searches-only plan followed by one with a policy gives an answer after 2 planning calls, the second with the reason; 2 searches-only plans fail with the search-is-off error; with a key, a searches-only plan is accepted, as today. The existing no-key test gives a single plan, so its fixture needs a second.
- `pnpm test:live` covers `src/lib/research.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

## Answer the upload error even when cleaning up the inbox fails

Issue: #220 · Linear: WB-136

### Goal

When an upload to the inbox can't start its runs, `uploadDocuments` deletes the items it kept and answers with an error. The delete runs inside the `catch`, so if it fails too, the action throws: the admin never gets the message, and the items stay `received` with no run to read them.

Once this is done, the admin always gets the message, and a failed cleanup is logged.

### Acceptance criteria

- [ ] When sending the events and the cleanup both fail, the action still returns its error message;
- [ ] The failed cleanup is logged, with the ids of the items left behind;
- [ ] When only the send fails, the items are deleted and the message is the same as today.

### Constraints

- Don't log the documents' names or contents. The existing `catch` logs the error's own message, which could hold one.

### Related code and docs

Changes: `src/lib/inbox-actions.ts`, `src/lib/inbox-actions.test.ts`

- `src/lib/inbox-actions.ts:60-85`: `uploadDocuments`
- `src/lib/inbox.ts:178`: `discard`

### Test

- `src/lib/inbox-actions.test.ts`: the send and `discard` both reject, each with a file's name in its error; the action returns the error message, and the log holds the ids and no file name.

## Stop a stalled clip, and answer 503 when ffmpeg can't run

Issue: #221 · Linear: WB-137

### Goal

Two problems in how `/api/transcribe` converts a clip:

- Every ffmpeg failure is reported as "That recording isn't audio." (400), even when ffmpeg is missing or can't start, so a broken deployment looks like the caller's fault.
- The conversion gets no signal. The 20-second limit covers only Cohere's call, so a stalled conversion runs until the route's 60 seconds are up, even after the caller has left.

Once this is done, only a clip ffmpeg can't read is a 400, and the conversion stops at a deadline or when the caller leaves.

### Acceptance criteria

- [ ] When ffmpeg can't start, the route answers 503;
- [ ] A clip that isn't audio still answers 400, with the same message;
- [ ] A conversion that goes over its time limit is killed, and the route answers 503;
- [ ] When the request's signal aborts, ffmpeg is killed;
- [ ] The clip's temporary folder is removed in every case.

### Constraints

- Reuse `runFfmpeg`'s `signal`, which already kills the process.
- On Vercel the signal aborts only once `vercel.json` lists this route, which #208 does. Don't change that file.
- Don't change `src/lib/video.ts`: #172 does. `runFfmpeg` rejects with "ffmpeg isn't installed" or the system's error, which has a `code`, when ffmpeg can't start, and with ffmpeg's last line when it can't read the clip, so tell the two apart from those.

### Related code and docs

Changes: `src/lib/transcribe.ts`, `src/lib/transcribe.test.ts`, `src/app/api/transcribe/route.ts`, `src/app/api/transcribe/route.test.ts`

- `src/lib/transcribe.ts:47-87`: `toFlac`; `:109-116`: the limit on Cohere's call
- `src/lib/video.ts:85-125`: `runFfmpeg`
- `src/app/api/transcribe/route.ts:75-100`: the errors and their status codes
- `src/app/api/AGENTS.md`: status codes

### Test

- `src/lib/transcribe.test.ts`: a failure to start ffmpeg isn't an `UnreadableAudioError`; an aborted signal and the time limit each stop the conversion; the temporary folder is gone after a failure, an abort and a timeout.
- `src/app/api/transcribe/route.test.ts`: 503 when ffmpeg can't start, and 503 when the conversion runs out of time.
- Both files already test a clip that isn't audio: those cases pass unchanged.
- `pnpm test:live` covers `src/lib/transcribe.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

## Keep file bytes out of the database MCP's answers

Issue: #222 · Linear: WB-138

### Goal

The `inbox` table holds each uploaded file's bytes, up to 4 MB. `describe-table` samples whole rows, and the MCP server writes bytes to JSON as a list of numbers, so describing `inbox`, or querying its `file` column, returns megabytes of digits and floods the agent's context.

Once this is done, an agent sees a file's size instead of its bytes, and no answer is too large to use.

### Acceptance criteria

- [ ] `describe-table` on `inbox` shows each file as its size in bytes;
- [ ] The `query` tool does the same for any column of bytes;
- [ ] Long embeddings are cut, with their length shown;
- [ ] An answer over a set size is cut, says so, and is still valid JSON.

### Constraints

- The server stays read-only.
- `src/mcp/` imports packages and relative paths only, never `@/`.

### Related code and docs

Changes: `src/mcp/database.ts`, `src/mcp/database.test.ts`

- `src/mcp/database.ts:33-43`: `toJson` and `result`; `:236-238`: the sample rows
- `src/lib/schema.ts:172`: the `file` column

### Test

- `src/mcp/database.test.ts`: a row with bytes shows its size from both tools, once as a `Buffer`, which the real driver returns and which has its own `toJSON`, and once as a `Uint8Array`; a long embedding is cut; an oversized answer says it was cut and `JSON.parse` reads it. Bigints already come back as strings: keep that test.

## Leave the query string out of a document's name

Issue: #224 · Linear: WB-140

### Goal

When `POST /api/documents` files a document from an address, it saves the whole address as the document's name, which the request's page shows. A signed link carries its token in the query string, so anyone who can open the request can read the token, and it stays in the database.

Once this is done, the name says where the document came from, without the query string.

### Acceptance criteria

- [ ] A document filed from an address is named by its origin and path, with no query string, fragment, username or password;
- [ ] The document is still fetched from the full address;
- [ ] Nothing else saved with the request or its document holds the full address because of this route.

### Constraints

- The answer's schema doesn't change.
- `fetch` refuses an address with a username or password, so such a document is never filed. Leave them out of the name all the same.
- Names are already cut at 200 characters: keep that.

### Related code and docs

Changes: `src/app/api/documents/route.ts`, `src/app/api/documents/route.test.ts`

- `src/app/api/documents/route.ts:87-92`: where the name is set
- `src/lib/documents.ts`: `ingest` and the saved name
- `src/components/request-documents.tsx:47`: shows the name

### Test

- `src/app/api/documents/route.test.ts`: an address with a query string and a fragment is fetched whole and passed on as a name without them; separately, the name made from an address with a username and password holds neither.

## Limit the terminal chat's read_url to links from the conversation

Issue: #227 · Linear: WB-143

### Goal

The web chat opens only links from the conversation, so a page can't get the model to send data out inside an address it makes up. The terminal chat has no such limit, and its tools also read internal documents.

Once this is done, both chats follow the same rule.

### Acceptance criteria

- [ ] In `pnpm chat`, `read_url` refuses an address that wasn't in the person's messages or in a tool's results the web chat's rule accepts;
- [ ] A link found by a search in an earlier turn can still be read in a later one;
- [ ] An address that only the model wrote, or that only a page it read holds, is refused;
- [ ] The refusal tells the model why;
- [ ] The web chat's rule doesn't change;
- [ ] Both chats use one implementation of the rule.

### Constraints

- `src/lib/investigate.ts` has its own copy of the rule: #162 changes that file, so leave it.
- The rule in `chatTools` returns the AI SDK's tools, and the terminal's session takes our own `Tool[]`, so the rule has to be made shareable first.
- The session drops each turn's tool calls and results (`src/lib/session.ts`, `send`). Keep the accepted links beside the conversation, not the results in it.

### Related code and docs

Changes: `src/lib/chat.ts`, `src/lib/chat.test.ts`, `src/lib/tools.ts`, `src/lib/tools.test.ts`, `src/lib/session.ts`, `src/lib/session.test.ts`, `cli/chat.ts`

- `src/lib/chat.ts:68-105`: `chatTools` and `limitedReadUrl`
- `src/lib/tools.ts`: `employeeTools`, `linksIn`, `sameLink`
- `src/lib/investigate.ts:654-700`: the same rule for the web specialist
- `cli/chat.ts:60`

### Test

- First, in `src/lib/session.test.ts`: a terminal session refuses an address the model made up, and reads one the person typed. Then a search result's link, in the same turn and in the next, which are read, and a link found only in the model's reply or in a page, which are refused.
- `src/lib/tools.test.ts`: already tests which links the rule allows. Keep those cases on the shared rule.
- `src/lib/chat.test.ts`: the existing tests of the web chat's rule pass unchanged.
- `pnpm test:live` covers the tools and costs a fraction of a cent: run it, or say in the pull request that you didn't.

## Pin CI actions to commit SHAs

Issue: #20 · Linear: WB-39

### Goal

CI runs the exact action code we reviewed. Today the workflow names its actions by tag (`actions/checkout` at v7, `pnpm/action-setup` at v6, `actions/setup-node` at v7), and a tag can be moved to other code, which would then run with the repository checked out.

### Acceptance criteria

- [ ] Every `uses:` in `.github/workflows` names a full 40-character commit SHA, with the version in a comment on the same line;
- [ ] Each SHA is the commit its version tag points to today, checked with `gh api`;
- [ ] Dependabot opens updates for GitHub Actions, once a week;
- [ ] A test fails when a workflow names an action by tag or branch;
- [ ] CI passes on the pull request.

### Constraints

- Keep the major versions and the workflow's `contents: read` permission as they are.
- Dependabot covers GitHub Actions only: package updates are a separate decision.

### Related code and docs

Changes: `.github/workflows/check.yml`, `.github/dependabot.yml`, `scripts/workflows.test.ts`

- `.github/dependabot.yml` and `scripts/workflows.test.ts` are new.
- `scripts/agent-config.test.ts`: a test that reads the repository's config files, to follow

### Test

First, in `scripts/workflows.test.ts`: read every file in `.github/workflows` and expect each `uses:` to match an action, a 40-character hexadecimal SHA and a version comment. It fails today on all 3. Then expect the `updates` in `.github/dependabot.yml` to be one entry, for `github-actions`, at `/`, once a week.

## Query the database once per request page, not twice

Issue: #50 · Linear: WB-29

### Goal

Opening a request, or its edit page, reads the request once. Today each page calls `getRequest` twice, in `generateMetadata` and in its content, so every view sends the same query twice.

### Acceptance criteria

- [ ] Rendering `/requests/[id]` with its metadata calls `getRequest` once;
- [ ] Rendering `/requests/[id]/edit` with its metadata calls `getRequest` once;
- [ ] Two separate requests to the same page still read the database each, so an edit shows on the next view;
- [ ] An unknown id, and a signed-out visitor, get what they get today.

### Constraints

- Use React's `cache` in the page files. Don't change `src/lib/requests/store.ts`, which Server Actions and API routes use too.
- Keep the sign-in check in the component that reads the data, and keep `connection()`.
- React's `cache` shares a result only within a server render, so read the guide in `node_modules/next/dist/docs/` before choosing how to test it.

### Related code and docs

Changes: `src/app/requests/[id]/page.tsx`, `src/app/requests/[id]/page.test.tsx`, `src/app/requests/[id]/edit/page.tsx`, `src/app/requests/[id]/edit/page.test.tsx`

- `src/app/requests/[id]/edit/page.test.tsx` is new.
- `src/lib/requests/store.ts` (`getRequest`)
- `AGENTS.md`, "Sign-in guards every request and admin page"

### Test

First, in `src/app/requests/[id]/page.test.tsx`: with `getRequest` mocked, and `cache` from React replaced by a memoizing stand-in because Vitest has no server render, calling `generateMetadata` and rendering the content for one id calls `getRequest` once. Then clear the stand-in, as a new request would, change the row and expect the new one to be read. An unknown id and a signed-out visitor end as today. The same in `src/app/requests/[id]/edit/page.test.tsx`. Then check it for real on `pnpm dev`, and say how in the pull request.

## Send basic security headers from both apps

Issue: #51 · Linear: WB-30

### Goal

No other site can put WorkBot or the public site in a frame, and browsers get the usual protections. Today neither app sends any of these headers, so a page elsewhere could frame WorkBot and trick a signed-in person into clicking.

### Acceptance criteria

- [ ] Every path of both apps answers with `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`;
- [ ] The rest of each app's Next.js config is unchanged;
- [ ] On the preview, the pages load with no new error in the browser's console.

### Constraints

- Only `frame-ancestors` for now: a full content security policy needs its own ticket.
- The two apps share no code, so each config lists its own headers.
- Read the `headers` guide in `node_modules/next/dist/docs/` first.

### Related code and docs

Changes: `next.config.ts`, `site/next.config.ts`, `scripts/security-headers.test.ts`

- `scripts/security-headers.test.ts` is new, at the root because it checks both apps.
- `site/AGENTS.md`: what the site is and isn't

### Test

First, in `scripts/security-headers.test.ts`: import both configs, call `headers()` and expect one entry that covers every path with exactly those 3 headers. Then run `curl -sI` on a page of each app and paste the headers in the pull request.

## Load .env.local for live tests with Node's --env-file flag

Issue: #64 · Linear: WB-32

### Goal

The live tests get their keys the way the rest of the repository does, from Node's own flag. Today `vitest.live.config.mts` reads and parses `.env.local` itself, a second way to load settings that can drift from the first.

### Acceptance criteria

- [ ] `pnpm test:live` starts Node with `--env-file-if-exists=.env.local`, and runs Vitest with `vitest.live.config.mts`;
- [ ] `vitest.live.config.mts` no longer reads or parses an env file;
- [ ] Live tests still use the in-memory database, whatever `.env.local` holds;
- [ ] The config still runs only the `*.live.test.ts` files, with the same time limit and output;
- [ ] Without `.env.local`, the command still starts.

### Constraints

- Don't open or print `.env.local`: an agent's rules refuse it.
- No new dependency, so `pnpm-lock.yaml` doesn't change.
- A live run costs a fraction of a cent and needs keys. If you can't run it, say so in the pull request.

### Related code and docs

Changes: `package.json`, `vitest.live.config.mts`, `scripts/live-config.test.ts`

- `scripts/live-config.test.ts` is new.
- `vitest.config.mts`: the config of `pnpm test`
- `AGENTS.md`, the `pnpm test:live` command

### Test

First, in `scripts/live-config.test.ts`: the `test:live` script in `package.json` holds the flag and the config's name, and the config's text holds neither `parseEnv` nor `readFileSync`. Then start Node with the same flags in a temporary folder that has no `.env.local`, with Vitest only listing the tests (`vitest list`), so nothing calls a model, and expect it to exit with 0. That the config sets `DATABASE_URL` to `memory://` and includes only live tests already holds: add a test so it stays.

## Lower the terminal chat's default reply limit from 16,000 tokens

Issue: #68 · Linear: WB-36

### Goal

One runaway reply in `pnpm chat` costs little. Today `defaultMaxTokens` allows 16,000 tokens for each request to the model, many times what an answer needs, and both terminal providers use it when no limit is given. The web chat has its own limit, 4,096, and doesn't change.

### Acceptance criteria

- [ ] With no limit given, both Anthropic and Qwen are asked for at most 2,000 tokens in each request, every round of a reply that calls tools included;
- [ ] `pnpm chat --max-tokens` still sets a higher or lower limit;
- [ ] A reply that hits the limit still says it was cut, as today;
- [ ] The comments that explain the default match the new number.

### Constraints

- Only the default changes: the agents' own cap (`stepOutputTokens` in `src/lib/agent.ts`) stays.
- `pnpm test:live` covers `src/lib/providers.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/providers.ts`, `src/lib/providers.test.ts`

- `src/lib/providers.ts:45`, `:103`, `:152` and `:325`: the comment, the default and its 2 uses
- `src/lib/providers.test.ts:382` and `:760`: the tests that use the default
- `cli/AGENTS.md`: the `--max-tokens` flag. If it names the old number, propose the wording in the pull request.

### Test

First, in `src/lib/providers.test.ts`: with no limit given, the request to Anthropic holds `max_tokens: 2000`, and the one to Qwen `num_predict: 2000`, written as numbers and not as `defaultMaxTokens`.

## Clear stored conversations on sign-out

Issue: #97

### Goal

Signing out on a shared computer leaves no conversations behind. The web chat keeps them in the browser's storage, under the person's email, and signing out leaves them there for anyone who opens the browser's tools.

### Acceptance criteria

- [ ] With JavaScript on and storage available, signing out removes the signed-in person's conversations from this browser;
- [ ] Another account's conversations in the same browser stay;
- [ ] Signing out itself still works when the browser blocks storage, and with JavaScript off, where the conversations stay;
- [ ] Signing out from a page other than the chat clears them too.

### Constraints

- Conversations stay in the browser only (`brain/architecture/decisions.md`, D4).
- `AccountNav` stays a Server Component: put `"use client"` on the smallest piece, the form.
- Keep the sign-out Server Action as it is.
- Another open tab can save again after the sign-out. Say in the pull request whether it does; fixing that isn't part of this task.

### Related code and docs

Changes: `src/lib/conversations.ts`, `src/lib/conversations.test.ts`, `src/components/account-nav.tsx`, `src/components/sign-out-form.tsx`, `src/components/sign-out-form.test.tsx`

- `src/components/sign-out-form.tsx` and its test are new.
- `src/lib/conversations.ts` (`storageKey`)
- `src/lib/auth-actions.ts` (`signOut`)

### Test

First, in `src/lib/conversations.test.ts`: clearing one email's conversations removes its key and leaves another email's; a storage that throws on removal doesn't make the call throw. Then, in `src/components/sign-out-form.test.tsx`: submitting the form clears the storage and calls the action once.

## Don't crash the request generator when a streamed spec has no elements

Issue: #124 · Linear: WB-81

### Goal

The request generator survives every half-built interface it is streamed. Today `safeSpec` calls `Object.entries` on `spec.elements`, so a snapshot without elements, such as an edit that removes them all before rebuilding, throws and takes the generator down before the replacement arrives.

### Acceptance criteria

- [ ] `safeSpec` accepts a spec whose `elements` is missing, null or not an object, and returns one with no elements;
- [ ] An element that is null or not an object is left out, and the others are kept;
- [ ] Rendering such a spec shows nothing and throws nothing;
- [ ] A whole spec comes out exactly as it does today.

### Constraints

- `safeSpec` is also what drops actions that would run without a click. Keep every one of those rules.
- Don't repair a malformed element: leave it out.
- Only the rendering is in scope. The check in `src/components/generator.tsx` when a page is finished belongs to the task on its sign-in link.

### Related code and docs

Changes: `src/components/generated-ui.tsx`, `src/components/generated-ui.test.tsx`

- `src/components/generated-ui.tsx:694-712` (`safeSpec`) and around `:924`, where it runs on each snapshot

### Test

First, in `src/components/generated-ui.test.tsx`: `safeSpec` with no `elements` returns `elements: {}`; the same with `elements` null, a string and a number; with a null element, a string one and one Button, it returns only the Button; rendering the first one doesn't throw.

## Don't report an empty answer when the model stops for content filtering

Issue: #127 · Linear: WB-84

### Goal

`runAgent` never returns a blank answer without saying why. Today a step with no tool calls ends the run as `answered` with whatever text it has, so when the model is stopped by the content filter, or returns no text, its caller gets a blank answer and no reason. The research specialists already put a sentence in its place, but it can't say why the model stopped.

### Acceptance criteria

- [ ] A step with no tool calls and only blank text gives an answer that says the model returned none, and names why it stopped, such as `content-filter`;
- [ ] A step with text ends exactly as it does today, cut ones included;
- [ ] The run still reports its tokens and dollars.

### Constraints

- Keep the `Stopped` type as it is: `src/lib/investigate.ts` and `cli/commands.ts` handle each of its values, and other tasks change those files.
- Don't ask the model again.
- A step cut because the budget ran out ends the run as `dollars`, before this check (`src/lib/agent.ts:227-232`). Leave that as it is.
- `pnpm test:live` covers `src/lib/agent.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/agent.ts`, `src/lib/agent.test.ts`

- `src/lib/agent.ts:235-242`: where a step without tool calls ends the run
- `src/lib/agent.ts:63` (`Stopped`)

### Test

First, in `src/lib/agent.test.ts`: a model that returns blank text with the finish reason `content-filter` gives an answer that isn't blank and holds `content-filter`; the same for blank text with `stop`. Each checks the run's tokens and dollars, and that the model was called once. Answers with text, cut ones included, are already tested.

## Show where a chat reply's links go, so a link can't hide data in its address

Issue: #133 · Linear: WB-89

### Goal

A person sees where a link in a reply leads before they click it. A page WorkBot read can steer it into writing a link whose text says one thing and whose address carries the conversation to someone else's server. Today the reply shows only the text.

### Acceptance criteria

- [ ] In a chat reply, a link whose text isn't its address shows the address's host beside the text;
- [ ] A link whose address has a query string or a fragment shows that there is more than the host, such as the whole address, cut when it is long;
- [ ] A link whose text is already its address shows it once;
- [ ] Links in the pages at `/policies` and `/knowledge` look as they do today;
- [ ] A link's address, `target` and `rel` don't change.

### Constraints

- Show the host as the browser resolves it, from `new URL`, not from the text of the link.
- Links to WorkBot's own pages need no host.
- No dependency and no client component.

### Related code and docs

Changes: `src/components/markdown.tsx`, `src/components/markdown.test.tsx`

- `src/components/markdown.tsx:49-56`: how a link is rendered
- `src/components/message.tsx` and `src/components/request-research.tsx`: both show replies with `ChatMarkdown`
- `src/components/policy-body.tsx`: the policy and knowledge pages, which have their own components. Leave it alone.

### Test

First, in `src/components/markdown.test.tsx`: `[the policy](https://evil.example/?q=secret)` in `ChatMarkdown` shows `evil.example` and `q=secret` as visible text; `[https://example.com/](https://example.com/)` shows its address once; a link with only a host shows the host; one with only a fragment shows there is more; `PolicyBody` shows only the link's text. A bare address isn't a link in a reply, so it needs no case.

## Keep stored embeddings when indexing without a key or alongside the first search

Issue: #141

### Goal

Search keeps comparing meanings once the knowledge base has embeddings. `pnpm knowledge:index` and the first search in a server process can write the same documents at the same time. The search writes no embeddings, so when it lands second it replaces the stored ones with nothing. One chunk without an embedding is enough to make every search match words.

### Acceptance criteria

- [ ] Writing a chunk without an embedding keeps the stored one when the chunk's title, heading and text, which the embedding is made from, haven't changed;
- [ ] Writing a chunk where any of the 3 has changed, without an embedding, leaves it with none, since the old one no longer fits;
- [ ] The first search, which adds only missing documents, never changes a row that is already there and deletes none;
- [ ] Indexing with a key still replaces embeddings, and `--force` still writes every document again.

### Constraints

- No change to the tables.
- No lock and no transaction. The write is 2 statements for each document today, the upsert and the delete: the first search must run neither on a document that is already there, and one statement is the simplest way.

### Related code and docs

Changes: `src/lib/knowledge.ts`, `src/lib/knowledge-index.test.ts`

- `src/lib/knowledge.ts:400-434`: the upsert, and the delete after it
- `AGENTS.md`, the `pnpm knowledge:index` command
- `brain/architecture/decisions.md`

### Test

First, in `src/lib/knowledge-index.test.ts`: index a document with an embedder, write it again without one with `force`, since an unchanged document is skipped, and expect its embeddings to be there. Then the same with only its title, only a heading and only a text changed, which each end with no embedding. Then the first search's write (`onlyMissing`) racing a document that was stored with other text and more chunks: no row changes and none is deleted. The embedded database runs one statement at a time, so set up the overlap by writing the rows between the read and the write.

## Keep an idle chat in step with another tab's saves to its conversation

Issue: #143

### Goal

Two tabs on the same conversation don't lose replies. When one tab saves new messages, the other updates its list but keeps showing its older chat, so the next question asked there saves the older history over the newer one.

### Acceptance criteria

- [ ] When another tab saves the conversation on screen and this tab's chat is idle, the chat shows the newer messages;
- [ ] The next question is asked on top of those messages, so nothing is overwritten;
- [ ] A reply that is being sent or streamed here is never interrupted or replaced;
- [ ] A reply here that couldn't be stored stays on screen while it is newer than the stored copy, the rule `withUnsaved` applies;
- [ ] Text the person has typed but not sent stays in the box, or the pull request says why it can't.

### Constraints

- Use the rule `open()` already applies when a conversation is chosen again, rather than a second one.
- When both tabs are streaming at once the last save wins, as today. Say so in the pull request.
- Conversations stay in the browser only (`brain/architecture/decisions.md`, D4).

### Related code and docs

Changes: `src/components/conversations.tsx`, `src/components/conversations.test.tsx`

- `src/components/conversations.test.tsx` is new, and starts with `// @vitest-environment happy-dom`.
- `src/components/conversations.tsx:82-98` (`open`)
- `src/lib/conversations.ts` (`isBehind`, `withUnsaved` and the store)

### Test

First, in `src/components/conversations.test.tsx`: with a conversation open and idle, write a longer copy of it to storage, send the `storage` event, and expect the new message on screen. Then ask a question, and expect the request and the stored conversation to hold the new message. Then check the typed text, a reply that couldn't be stored, and a reply that is streaming, where the screen doesn't change.

## Cap what cat returns for a long document

Issue: #146

### Goal

Reading a whole document can't fill a model's context. The knowledge tools' `cat` returns a document whole, whatever its length, and the model pays for it again on every later step. No document today is a problem, but nothing stops one from being added.

### Acceptance criteria

- [ ] For a document over a set size, `cat` returns its title, its sections as `path#anchor` and a line that asks for one of them;
- [ ] The limit is above the longest document in `content/knowledge` today, so every one still comes back whole;
- [ ] `cat` with an anchor still returns that section;
- [ ] A document returned only as a list of sections doesn't count as read, so an agent can't cite it.

### Constraints

- Don't cut a document in the middle: a half-read policy is worse than a list of its sections.
- A single section has no limit, and none is asked for here.
- Name the limit as a constant, with a comment that says how it was chosen.
- `pnpm test:live` covers the tools and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/knowledge-tools.ts`, `src/lib/knowledge-tools.test.ts`

- `src/lib/knowledge-tools.ts:166-190` (`cat`), and `ls` above it, which already lists a document's sections
- `src/lib/investigate.ts`: uses `onRead` to know what was read
- `content/knowledge/AGENTS.md`

### Test

First, in `src/lib/knowledge-tools.test.ts`: `cat` on a made-up document over the limit returns its title, each section's `path#anchor`, the line that asks for one and none of its body, and doesn't call `onRead`; `cat` on one of those anchors returns the section and calls it. Then every real document comes back whole, as today.

## Keep scraping when the model gives an empty answer

Issue: #152

### Goal

One empty answer doesn't lose the pages already read. When the model returns no output, reading `answer.output` throws outside the `try` that handles bad answers, so the whole run fails, along with the records from earlier pages and the count of what they cost.

### Acceptance criteria

- [ ] A page whose answer has no output is reported with an error of its own, and the run goes on to the next page;
- [ ] Records from the other pages are returned;
- [ ] That page's result holds the tokens it used, so the total `cli/suppliers.ts` adds up is right;
- [ ] Any other error, such as a refused key or a timeout, still stops the run.

### Constraints

- Keep the messages for the 2 failures handled today.
- No new field in what `scrape()` returns: it holds tokens for each page, not a total.
- `pnpm test:live` covers `src/lib/scrape.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/scrape.ts`, `src/lib/scrape.test.ts`

- `src/lib/scrape.ts:300-352` (`readRecords`)
- The AI SDK throws `NoOutputGeneratedError` when `output` is read and there is none: check it in `node_modules/ai`.

### Test

First, in `src/lib/scrape.test.ts`: 2 pages, where the model's answer to the first is empty text with a finish reason other than `stop`. The result holds the second page's records, an error on the first page, and each page's tokens.

## Strip control characters from what the browser agent prints

Issue: #153

### Goal

A web page can't rewrite the operator's terminal. The browser agent prints the model's reasons, addresses and result as they come, and a page it visits can steer those words. Escape sequences in them could hide a step or change the result line.

### Acceptance criteria

- [ ] No step, result, reason or error that `pnpm browse` prints holds a control character, apart from line breaks where they are wanted;
- [ ] Ordinary text, accents and emoji included, prints as it does today;
- [ ] What the model is told about its own past steps doesn't change;
- [ ] The value returned by `browse()` doesn't change: only the printing does.

### Constraints

- Reuse `printable` from `cli/commands.ts` and don't change it: another task does.
- Clean the text where the terminal prints it. `src/lib/browse.ts` stays as it is: its descriptions also go to the model.

### Related code and docs

Changes: `cli/browse.ts`, `cli/browsing.ts`, `cli/browsing.test.ts`

- `src/lib/browse.ts:140-175` (`describeStep`, `describeAction`), which also write the history the model reads
- `cli/browse.ts`: prints the steps, the report, the result and the errors
- `cli/browsing.ts` (`formatBrowseReport`): the place for a function that writes each line `cli/browse.ts` prints
- `cli/commands.ts` (`printable`)

### Test

First, in `cli/browsing.test.ts`: write the terminal's lines for a step whose `why` holds `\x1b[2K` and `\x1b]0;x\x07`, and expect no character below U+0020 other than a line break, and none from U+007F to U+009F. Then the same, each on its own, for the address of a `goto`, a step's error, the result of `done`, the reason of `give_up` and an error that ends the run. The last 3 are printed apart from the steps.

## Show the sign-in form's error when Neon Auth can't be reached

Issue: #154

### Goal

A person who signs in while Neon Auth is down sees the form's own message, not an error page. The action handles the errors Neon Auth returns, but not a call that throws, such as a network failure.

### Acceptance criteria

- [ ] When sending the code throws, the form moves to the code step, exactly as when the code was sent;
- [ ] When checking the code throws, the form shows "Sign-in isn't working right now. Try again in a minute.";
- [ ] Both failures are logged on the server, without the email or the code;
- [ ] A right code still signs in and opens the page the person came from.

### Constraints

- A failed send must look the same as a sent code, or the form would tell anyone which emails are allowed.
- `redirect` works by throwing: keep it outside the `try`.
- Whether Neon Auth's client throws or returns an error on a network failure wasn't confirmed. The change is right in both cases.

### Related code and docs

Changes: `src/lib/auth-actions.ts`, `src/lib/auth-actions.test.ts`

- `src/lib/auth-actions.ts:40-85` (`signIn`), and `signOut` below it, which already catches
- `brain/architecture/decisions.md`, on sign-in

### Test

First, in `src/lib/auth-actions.test.ts`: `sendVerificationOtp` rejects, and the action returns `{ step: "code", email }` with no error; `signIn.emailOtp` rejects, and it returns the code step with the message above. In both, the log holds neither the email nor the code.

## Let each research specialist cite only the sources it read itself

Issue: #162

### Goal

A finding names a source its own specialist read. The knowledge and web specialists share one list of sources read, so the web specialist can cite a document only the knowledge specialist opened, and the report credits it with something it never saw.

### Acceptance criteria

- [ ] `save_finding` refuses a source that only the other specialist read, and lists the ones this specialist did read;
- [ ] Each specialist still saves findings from its own sources, in every form accepted today, such as a path with an anchor;
- [ ] Findings from both still reach the analyst in one list, in the order they were saved;
- [ ] A specialist asked twice in one run can still cite what it read the first time.

### Constraints

- Keep the tool's name, its input and the words of its refusal.
- Keep the rule for which links the web specialist may open.
- `pnpm test:live` covers `src/lib/investigate.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/investigate.ts`, `src/lib/investigate.test.ts`

- `src/lib/investigate.ts:611-652` (`saveFinding`) and every use of `team.read`

### Test

First, in `src/lib/investigate.test.ts`: the knowledge specialist reads `customer-refunds`, then the web specialist calls `save_finding` with that source and gets the refusal, and no finding is saved. Then the web specialist, given a page the person named, saves a finding from it, and its refusals list only that page. Then ask one specialist twice: the second time, it saves a finding from what it read the first time, and the analyst gets every finding in the order saved.

## Rate-limit questions about a recording

Issue: #169

### Goal

Asking about a recording has a limit, as everything else that calls a model does. Today `askAboutRecording` makes a model call for each question with no limit, so one person, or a script using their session, can spend without end.

### Acceptance criteria

- [ ] Questions about recordings count against the same limit as chat replies;
- [ ] Over the limit, the form says so and how long to wait, and no model is called;
- [ ] An empty question, and one about a recording that doesn't exist, don't use up the limit;
- [ ] A signed-out person is still turned away before the recording is read, the limit is counted or a model is called.

### Constraints

- Use `chatReplyLimit` from `src/lib/rate-limit.ts` as it is, so no new limit is needed.
- Word the refusal as the other actions in the file do.

### Related code and docs

Changes: `src/lib/requests/actions.ts`, `src/lib/requests/recording-questions.test.ts`

- `src/lib/requests/recording-questions.test.ts` is new: another task changes `src/lib/requests/actions.test.ts`, whose cases for this action still pass.
- `src/lib/requests/actions.ts` (`askAboutRecording`, and `attachRecording` for the pattern)
- `src/lib/rate-limit.ts:21` (`chatReplyLimit`)

### Test

First, in `src/lib/requests/recording-questions.test.ts`: with the limit used up, `askAboutRecording` returns the refusal, with how long to wait, and the model isn't called. Then a question that is answered uses one of that person's chat replies, and one about a recording that doesn't exist uses none, nor does an empty one.

## Say where reading stopped at the interval that was actually used

Issue: #172

### Goal

`pnpm video` says how much of a long recording it read, whatever the interval. `askRecording` works out where reading stopped from the default of a frame every 2 seconds. With `--every 60`, 90 frames cover an hour and a half, but the model is told that reading stopped at 89:02, 2 seconds after the last frame, when that frame stands for a whole minute.

### Acceptance criteria

- [ ] With `--ask` and `--every n`, the note about where reading stopped uses `n`;
- [ ] Without `--every`, and for recordings attached to a request, nothing changes;
- [ ] A recording that gave fewer than 90 frames still gets no such note.

### Constraints

- The interval is an argument with today's default, so `src/lib/requests/actions.ts` doesn't change.
- A recording that ends at its 90th frame gets the note too, since the notes can't tell. Leave that as it is.
- Keep `readUpTo` and the constants it uses exported as they are: the Recordings section uses them.
- `pnpm test:live` covers `src/lib/video.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/video.ts`, `src/lib/video.test.ts`, `cli/video.ts`

- `src/lib/video.ts` (`askRecording`, `stopNote`, `readUpTo`, `defaultEvery`, `maxFrames`)

### Test

First, in `src/lib/video.test.ts`: `askRecording` with 90 scenes a minute apart and an interval of 60 sends the model a prompt that holds "90:00". The case with scenes 2 seconds apart and "3:00" is already there: keep it.

## Load only what the Recordings section shows

Issue: #175

### Goal

A request's page loads what it shows about each recording and nothing more. Today it reads every note on every frame, up to 90 for each recording, only to say how many there are and where reading stopped.

### Acceptance criteria

- [ ] Listing a request's recordings doesn't return the notes on their frames;
- [ ] The section shows the same text as today, including where reading stopped in a long recording;
- [ ] Asking a question about a recording still answers from all its notes.

### Constraints

- No change to the tables.
- `src/lib/video.ts` belongs to another task. Import from it and don't change it.
- The rule for where reading stopped must give what `readUpTo` gives.

### Related code and docs

Changes: `src/lib/recordings.ts`, `src/lib/recordings.test.ts`, `src/components/request-recordings.tsx`, `src/components/request-recordings.test.tsx`, `src/lib/requests/actions.test.ts`

- `src/lib/recordings.ts`: saves, lists and reads recordings
- `src/lib/video.ts` (`readUpTo`, `maxFrames`, `defaultEvery`)
- `src/lib/requests/actions.ts` (`askAboutRecording`), which needs the full notes. Another task changes it.
- `src/lib/requests/actions.test.ts:968-978`: expects the list to hold the notes. Read them another way there, and change nothing else in the file.

### Test

First, in `src/lib/recordings.test.ts`: list a recording saved with 90 notes and expect no notes in the result, only their number and where reading stopped, equal to what `readUpTo` gives for the same notes. Then, in `src/components/request-recordings.test.tsx`: the section's text is the same as before.

## Escape bidirectional and line-separator characters in printable

Issue: #177

### Goal

Text from a model or a web page can't disguise itself in the terminal. `printable` escapes control characters, but not the ones that reverse the direction of text or break lines in some terminals, so a printed address can read as a different one.

### Acceptance criteria

- [ ] `printable` escapes U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069, U+2028 and U+2029, in the form it already uses for control characters;
- [ ] It does so with `keepLines` too;
- [ ] Accents, emoji, joined emoji such as a family, and text in Arabic or Hebrew print as they do today.

### Constraints

- Leave U+200D alone: joined emoji need it.
- Keep the function's name and arguments: other programs in `cli/` import it.

### Related code and docs

Changes: `cli/commands.ts`, `cli/commands.test.ts`

- `cli/commands.ts:512-519` (`printable`)

### Test

First, in `cli/commands.test.ts`: for each character in the first criterion, `printable` of it between 2 letters gives exactly the letters with its `\uXXXX` escape between them, with and without `keepLines`. Then a family emoji and a word in Arabic come back unchanged, and `keepLines` still keeps tabs and line breaks.

## Read a percentage as a mistake, not a remainder, in the calculator

Issue: new

### Goal

The chat's calculator never answers a percentage with a wrong number. `%` means the remainder of a division, so `200 * 15% + 10` is read as `200 * 15 % (+10)` and gives 0, and `1200 - 10% - 5` gives 1200. The model passes that on as the answer.

### Acceptance criteria

- [ ] A `%` followed by `+` or `-` is refused, with an error that says to write 15% as `0.15`, so both sums above fail that way;
- [ ] A `%` at the end of a sum or before `)` is refused with the same words;
- [ ] `7 % 4` is 3, `2 * 3 % 4` is 2 and `7 % (-3)` is 1, as today;
- [ ] `5 % (2 - 2)` still says "Modulo by zero.";
- [ ] `7 % -3`, which works today, is refused: the brackets make it clear.

### Constraints

- Don't guess what a percentage meant: refuse it, and let the model write the sum again.
- Keep `CalculatorError`, which the tool already turns into an answer for the model.

### Related code and docs

Changes: `src/lib/calculator.ts`, `src/lib/calculator.test.ts`

- `src/lib/calculator.ts:83-111` (`term` and `unary`)
- `src/lib/tools.ts`: the calculator tool

### Test

First, in `src/lib/calculator.test.ts`: `200 * 15% + 10` and `1200 - 10% - 5` each throw a `CalculatorError` that holds `0.15`. Then `15%` and `(15%)`, with the same words, and `7 % -3`. The plain remainders and "Modulo by zero." already pass: keep them.

## Say a generated page was cut short when the content filter stops it

Issue: new

### Goal

A person never gets half a page presented as a whole one. The generator reports an error only when the model runs out of tokens. When it stops for the content filter, or for another reason partway, the page built so far is shown as finished.

### Acceptance criteria

- [ ] A stream that ends with the finish reason `content-filter`, `error` or `other` is reported as cut short, as one that ends with `length` is;
- [ ] One that ends with `stop` is reported as finished, as today;
- [ ] The reason is in the server's log, on one line, and not in what the browser gets.

### Constraints

- Keep the message the person sees today for a page that was cut short.
- An `error` event in the stream already ends it. What is missing is a `finish` event whose reason is one of the 3.
- `pnpm test:live` covers `src/lib/generate.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/generate.ts`, `src/lib/generate.test.ts`

- `src/lib/generate.ts:125-133`: where the finish reason is read
- `src/app/api/generate/route.ts`: sends the stream

### Test

First, in `src/lib/generate.test.ts`: a model that streams part of a page, then finishes with `content-filter`, gives a result marked aborted and one log line that names the reason. Then the same for the finish reasons `error` and `other`, for which the test's `patchModel` helper needs a way to end with a given reason. `stop` already passes.

## Refuse a page with no text instead of extracting an empty record

Issue: new

### Goal

Filing from an address never costs a model call on nothing. A page built by JavaScript has no text in its HTML, so the model is asked to read an empty document and can answer with a record of blanks or invented values. Two smaller faults sit beside it: a long text can be cut in the middle of an emoji, and a local `.htm` file is read with its tags while `.html` and `.HTML` ones aren't.

### Acceptance criteria

- [ ] A page or text with nothing but blank space is refused before any model call, with an error that says it has no text;
- [ ] `POST /api/documents` answers 400 for such an address, with the error at `url`, as it does for a page it can't read;
- [ ] Text cut at 20,000 characters never ends in half an emoji;
- [ ] `.htm` files, in either case, are read as `.html` ones are.

### Constraints

- PDFs and images go to the model as files and aren't checked for text.
- The API refuses blank `text` before this code runs, in its own words (`src/app/api/documents/types.ts`): those stay.
- Another task changes `src/lib/documents.ts` and `src/app/api/documents/route.ts`: read them only.
- `pnpm test:live` covers `src/lib/extract.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/extract.ts`, `src/lib/extract.test.ts`

- `src/lib/extract.ts:80-131` (`cut`, `content` and `fromPath`)
- `src/lib/documents.ts` (`ingest`): already turns an error from reading a page into the one the route answers with 400

### Test

First, in `src/lib/extract.test.ts`: a page of `<div id="root"></div>` and a script is refused, and the model isn't called. The same for a blank text, and for such a page passed through `ingest`, which gives the error the route answers with 400. Then a text with an emoji across the 20,000th character reaches the model well formed, checked with `isWellFormed()`, and a `.htm` file reaches it without tags.

## Refuse a JSON body that isn't valid UTF-8

Issue: new

### Goal

The API never saves text it couldn't read. The body reader turns invalid bytes into replacement characters, so `Café` sent in an older encoding is accepted and saved without its `é`, when a caller could have been told to fix it. The reader also has no tests of its own, though every JSON route uses it, and a caller who drops the connection while sending makes it throw.

### Acceptance criteria

- [ ] A body with invalid UTF-8, such as the bytes `22 43 61 66 e9 22`, answers 400 with "Body must be valid JSON";
- [ ] UTF-8 with accents, emoji or a byte order mark is read as today;
- [ ] A body whose stream fails partway gives a refusal, not an exception;
- [ ] Tests cover the size limit with a missing and a too-low `Content-Length` (413), the wrong content type (415), a form from another site (403) and `no-store` on each refusal.

### Constraints

- Keep the exported functions, their arguments and the wording of today's refusals.
- No route changes.

### Related code and docs

Changes: `src/lib/json-body.ts`, `src/lib/json-body.test.ts`

- `src/lib/json-body.test.ts` is new.
- `src/lib/json-body.ts:42-58` (`readBytes`) and `:135`, where the bytes are decoded
- `src/app/api/AGENTS.md`: the status codes

### Test

First, in `src/lib/json-body.test.ts`: the 6 bytes above give the 400 refusal. Then a `ReadableStream` that sends one chunk and fails gives a refusal, for a JSON body and for a form, which share `readBytes`. Then a body with a byte order mark, accents and an emoji is read whole. The cases in the last criterion already hold and only need tests.

## Report a malformed PostHog answer as an error, not as no events

Issue: new

### Goal

An agent that asks whether an event fired is never told "No" because PostHog answered something unexpected. The PostHog MCP server reads a missing `results` as an empty list, so a changed or broken answer looks like an event that never happened, and the agent goes looking for a bug that isn't there.

### Acceptance criteria

- [ ] A 200 answer without `results`, such as `{}`, makes each of the 3 tools return an error that says PostHog's answer wasn't understood;
- [ ] So does a 200 answer that isn't JSON;
- [ ] An empty list still means no events, and a count of 0 still answers "No";
- [ ] No error holds the API key or the whole answer.

### Constraints

- `src/mcp/` imports packages and relative paths only, never `@/`.
- Check the answer with Zod, at the boundary.

### Related code and docs

Changes: `src/mcp/posthog.ts`, `src/mcp/posthog.test.ts`

- `src/mcp/posthog.ts:130` and `:225` (`body.results ?? []`), and `:257-268` (`check-event-fired`)

### Test

First, in `src/mcp/posthog.test.ts`: with a fetch that answers `{}`, `check-event-fired` returns `isError: true` and its text doesn't start with "No". Then the same for the other 2 tools, and for an answer that is HTML, which is an error today only by accident: check that the text says PostHog's answer wasn't understood, and holds neither the HTML nor the key. Then an empty list for each of the 3 tools, which isn't an error.

## Read currency signs and accented letters in web pages correctly

Issue: new

### Goal

A price or a name on a web page reaches the model as the page shows it. WorkBot decodes only a few HTML entities, so `&pound;51.77` stays `&pound;51.77` and `Caf&eacute;` stays `Caf&eacute;`. A long page can also be cut in the middle of an emoji.

### Acceptance criteria

- [ ] `pound`, `euro`, `yen`, `cent`, `frac12`, `frac14`, `frac34`, `szlig`, and every accented letter of HTML 4's Latin-1 set, `Agrave` to `yuml`, are decoded, so `Caf&eacute; &pound;51.77 &euro;3` reads `Café £51.77 €3`;
- [ ] Case counts where it matters, so `&Eacute;` is `É`, and names written in capitals today, such as `&AMP;`, still work;
- [ ] Names with digits, such as `&frac12;`, are matched;
- [ ] An unknown entity is left as it is, and a number that stands for half a character, such as `&#xD83D;`, becomes the replacement character;
- [ ] A page cut at the limit never ends in half an emoji.

### Constraints

- No new dependency: a table of names is enough.
- Keep the 8,000-character limit, the checks on addresses, and patterns that run in linear time on a hostile page.
- `pnpm test:live` has tests that read pages: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/web.ts`, `src/lib/web.test.ts`

- `src/lib/web.ts:237-266` (`entities`) and `:443-445`, where a page is cut
- `src/lib/scrape.ts`: reads prices from the same text

### Test

First, in `src/lib/web.test.ts`: a page with `Caf&eacute; &pound;51.77 &euro;3` reads `Café £51.77 €3`. Then every name on the list against its character, `&#xD83D;`, and a page with an emoji across the limit, checked with `isWellFormed()`. `&AMP;` and `&nosuch;` already work: keep them so.

## Don't cut an emoji in half when shortening a conversation

Issue: new

### Goal

Shortening a long conversation never leaves a broken character. The cuts count UTF-16 units, so one that falls inside an emoji sends half of it to the model, which some APIs refuse.

### Acceptance criteria

- [ ] No text the summary or the shortened conversation sends to the model ends or starts with half a character;
- [ ] The limits stay: a cut text is at most as long as it is today, and at most one unit shorter;
- [ ] Text with no emoji is cut exactly where it is today.

### Constraints

- Keep the change inside the module: other tasks fix the same fault in `src/lib/extract.ts` and `src/lib/web.ts`, and a shared helper would tie them together.
- `pnpm test:live` covers `src/lib/context.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/context.ts`, `src/lib/context.test.ts`

- `src/lib/context.ts:78-80` (`clip`) and `:114` (`transcriptOf`)

### Test

First, in `src/lib/context.test.ts`: a message with an emoji across the limit gives a prompt whose text, as the model gets it, is well formed and one unit shorter. The test's `promptOf` turns the prompt into JSON, which escapes half an emoji and hides the fault, so check the message's own text. Do it for both cuts, the end of a message and the start of the transcript. Then a text without emoji is cut at the same length as before.

## Match whole words when scoring extraction

Issue: new

### Goal

`pnpm extract:eval` doesn't count a wrong value as right. The scorer accepts a value that contains the expected one, or is contained in it, anywhere, so `INV-2026-118` passes for `INV-2026-1184`, `55` for `5521` and `e` for `Remote`. A model that cuts numbers short would score well.

### Acceptance criteria

- [ ] The shorter text must start and end where a word does in the longer one, so the 3 pairs above no longer match;
- [ ] `Harbor Light Electrical` still matches `Accounts receivable, Harbor Light Electrical`;
- [ ] Word edges are right next to accented letters too, so `Jos` doesn't match `José`;
- [ ] Dates, numbers and nulls are compared as they are today; a list still needs the same items in the same order, one for one, with the new rule for each text in it;
- [ ] The comment above the function says what it now does.

### Constraints

- Don't change `expected.json` to make a case pass.
- `\b` doesn't know accented letters: use `\p{L}` and `\p{N}` with the `u` flag.
- The eval costs about 1.4 cents a run. If you run it, give the score before and after; if not, say so.

### Related code and docs

Changes: `cli/extraction-eval.ts`, `cli/extraction-eval.test.ts`

- `cli/extraction-eval.ts:27-43` (`same` and its comment)
- `content/eval/documents/expected.json`

### Test

First, in `cli/extraction-eval.test.ts`: `same("INV-2026-118", "INV-2026-1184")`, `same("5521", "55")` and `same("Remote", "e")` are false. Then the pair that must still match, the accented one, and a list with one shortened item, which doesn't match.

## Escape control characters in the suppliers pnpm scrape prints

Issue: new

### Goal

A scraped page can't send commands to the terminal. `pnpm scrape` prints the records as JSON, which escapes most control characters but not U+007F to U+009F, and some terminals act on those. Its error messages are printed as they come.

### Acceptance criteria

- [ ] Neither the records nor the error messages `pnpm scrape` prints hold a character from U+007F to U+009F, or one below U+0020 other than a line break or a tab;
- [ ] The records are still valid, indented JSON, and parsing them gives back the original values, those characters included;
- [ ] Accents and emoji print as they do today.

### Constraints

- Import `printable` from `cli/commands.ts` and don't change it: another task does.
- Keep the way the program waits for its output to be written before it exits.

### Related code and docs

Changes: `cli/suppliers.ts`, `cli/suppliers.test.ts`, `cli/scrape.ts`

- `cli/suppliers.ts:71-73` (`formatRecords`)
- `cli/suppliers.ts:80-83`: a page's error; `cli/scrape.ts:30`, `:39` and `:44`: the errors for bad arguments and failed runs
- `cli/commands.ts` (`printable`, with `keepLines`)

### Test

First, in `cli/suppliers.test.ts`: `formatRecords` on a supplier whose name holds U+009B and U+007F gives text with neither, and `JSON.parse` of it returns the original record. Then a page's error, a bad argument and a failed run, each with those characters, are printed without them.

## Leave test files out of the pre-deploy check for console.log

Issue: new

### Goal

The /pre-deploy skill passes when the code is ready. Its search for `console.log` covers all of `src`, tests included, where every match is in a test file, so the check fails each time and people learn to ignore it.

### Acceptance criteria

- [ ] The check reports a `console.log` in `src`, but not one in a `*.test.ts` or `*.test.tsx` file;
- [ ] On `main` as it is, the check passes;
- [ ] The skill's other checks, its handling of a search that fails and its allowed tools don't change;
- [ ] The OpenCode copy of the command matches the skill.

### Constraints

- Write `.opencode/commands/pre-deploy.md` with `pnpm sync:commands`, never by hand.

### Related code and docs

Changes: `.claude/skills/pre-deploy/SKILL.md`, `.opencode/commands/pre-deploy.md`, `scripts/pre-deploy.test.ts`

- `scripts/pre-deploy.test.ts` is new.
- `.claude/skills/pre-deploy/SKILL.md:20`: the search
- `scripts/sync-commands.mjs`, and `scripts/agent-config.test.ts`, which compares the 2 copies

### Test

First, in `scripts/pre-deploy.test.ts`: take the search's line from `SKILL.md`, run it in a temporary folder that holds `src/a.ts`, `src/a.test.ts` and `src/b.test.tsx`, each with a `console.log`, and expect only `src/a.ts` in what it prints. Then run it in the repository and expect no match, with the line that says so, and in a folder with no `src`, with the line that says the search failed.

## Say the IT team, not the it team, at the end of a voice call

Issue: new

### Goal

A caller hears the right name for the team that got their request. The last line of a voice call uses the team's stored value, so it says "It's with the it team", which reads and sounds like a mistake.

### Acceptance criteria

- [ ] A request filed to IT ends the call with "It's with the IT team as …";
- [ ] The lines for the other teams don't change;
- [ ] The request is saved with the same team value as today.

### Constraints

- `src/lib` doesn't import from `src/components`, so keep the change in this module.
- `pnpm test:live` covers `src/lib/voice.ts` and costs a fraction of a cent: run it, or say in the pull request that you didn't.

### Related code and docs

Changes: `src/lib/voice.ts`, `src/lib/voice.test.ts`

- `src/lib/voice.ts:114-122`: the last line, written from the filed request
- `src/components/request-tags.tsx:29`: the label the pages show for each team

### Test

First, in `src/lib/voice.test.ts`: a call filed to `it` returns the whole last line, with "the IT team" in it, and the saved request's team is still `it`. The case for `finance` already passes: keep it.

## Title each knowledge page after its document

Issue: new

### Goal

Someone with several documents open can tell their tabs apart. Every page under `/knowledge` is titled "Knowledge base", in the tab, in the history and in bookmarks.

### Acceptance criteria

- [ ] For a signed-in person, the metadata of `/knowledge/it/access-reviews` has the document's title and its summary as the description, and the tab adds "· WorkBot", as on every page;
- [ ] An unknown path is titled "Document not found";
- [ ] With nobody signed in, the metadata has the general title for every path, known or not. A visitor with no session cookie is sent to sign in before that; one with an old cookie isn't;
- [ ] The page itself, its sign-in check and its status don't change.

### Constraints

- Keep `requireUser` in the component that reads the document, inside its `<Suspense>`.
- Read the `generateMetadata` guide in `node_modules/next/dist/docs/` first: reading the session makes the metadata depend on the request.

### Related code and docs

Changes: `src/app/knowledge/[section]/[slug]/page.tsx`, `src/app/knowledge/[section]/[slug]/page.test.tsx`

- `src/app/knowledge/[section]/[slug]/page.test.tsx` is new.
- `src/app/knowledge/page.test.tsx`: how a page's sign-in is mocked in tests
- `src/app/requests/[id]/page.tsx`: a page that titles itself after its data
- `src/lib/auth.ts` (`currentUser`), `src/proxy.ts`
- `src/app/layout.tsx:27`: adds "· WorkBot" to each title

### Test

First, in `src/app/knowledge/[section]/[slug]/page.test.tsx`: `generateMetadata` for `it/access-reviews` returns the document's title and summary with someone signed in, and the general title with no one. Then `it/nope` for a signed-in person returns "Document not found".

## Turn off the sign-in form's other buttons while it waits

Issue: new

### Goal

A person signing in can't start two things at once. While a code is being sent or checked, "Send a new code" and "Use a different email" still work, so a second click can send another email or lose the answer that is on its way. The main button also reads "Signing in…" when what is being done is sending a new code.

### Acceptance criteria

- [ ] While the form waits for an answer, every one of its buttons is disabled;
- [ ] "Signing in…" shows only while a code is being checked;
- [ ] Once the answer arrives, the buttons work again, and any error shows as today;
- [ ] Signing in, asking for a new code and changing the email all still work, with JavaScript off too.

### Constraints

- Don't change what the form sends: the action reads its fields. Another task changes `src/lib/auth-actions.ts`.

### Related code and docs

Changes: `src/components/sign-in-form.tsx`, `src/components/sign-in-form.test.tsx`

- `src/components/sign-in-form.test.tsx` is new, and starts with `// @vitest-environment happy-dom`.
- `src/components/sign-in-form.tsx:60-72`: the 2 buttons
- `src/lib/auth-actions.ts` (`signIn`)

### Test

First, in `src/components/sign-in-form.test.tsx`: with the action mocked to stay pending, click the button that sends a new code and expect all 3 buttons to be disabled and none to read "Signing in…". Then submit a code and expect the main button to read "Signing in…", as it does today. Then let the action answer with an error, and expect it on screen and every button enabled.

By hand, with JavaScript off: send a code, ask for a new one and change the email, or say in the pull request that you couldn't.

## Link to sign-in when the page generator's session has ended

Issue: new

### Goal

A person whose session ended can carry on in one click. The generator says "Your session ended. Sign in again to build pages." but gives no way to do it, so they have to find the sign-in page and then come back.

### Acceptance criteria

- [ ] When the API answers that nobody is signed in, the message comes with a "Sign in" link to `/sign-in?next=%2Fdashboards`;
- [ ] No other error shows that link;
- [ ] The message is still announced to screen readers as today;
- [ ] A filed request still shows its "Open the request" link;
- [ ] A page that finishes with no `elements` shows "No page came back. Try describing it another way." and throws nothing.

### Constraints

- Use `Link` and the styles the file already uses for links, inside the region that announces messages.
- Make the address with `signInUrl("/dashboards")`.
- The last criterion is here because this task owns the file: another one makes the rendering survive such a page.

### Related code and docs

Changes: `src/components/generator.tsx`, `src/components/generator.test.tsx`

- `src/components/generator.tsx:33-45` (`errorMessages`) and `:199-207`, where a link follows a message
- `src/components/generator.tsx:64-65`: reads `done.elements` with no check
- `src/lib/auth-paths.ts:33-45` (`safeNext` and `signInUrl`)

### Test

First, in `src/components/generator.test.tsx`: with a fetch that answers 401 and "Sign in first", the page shows the message and a link named "Sign in" with that address, both inside the `aria-live` region. Then a 429 shows no link, and a finished page without `elements` shows the message above.

## Clear the last error while a new file is being read

Issue: new

### Goal

A person who picks a second file sees that it is being read, not the first one's error. The upload button keeps the old error on screen until the new answer arrives, up to 4 minutes later, so the new file looks refused as well.

### Acceptance criteria

- [ ] While a file is being read, no earlier error shows;
- [ ] If the new file fails, its own error shows, even with the same words;
- [ ] A file refused in the browser, such as one that is too large, still shows its reason at once;
- [ ] All 3 places that use the button behave the same: filing from a document, attaching a recording and the inbox, which takes several files.

### Constraints

- Keep the component's props: `src/app/requests/new/page.tsx`, `src/components/request-recordings.tsx` and `src/components/inbox.tsx` use them.
- Keep the error where screen readers are told about it today.

### Related code and docs

Changes: `src/components/file-upload.tsx`, `src/components/file-upload.test.tsx`

- `src/components/file-upload.tsx:116` (`refusal ?? state.error`)

### Test

First, in `src/components/file-upload.test.tsx`: an action answers with an error, then stays pending on a second file, and the error is gone while it does. Then it answers with the same words again, and they show. Then the same with several files at once.

## Announce the request form's errors to screen readers

Issue: new

### Goal

Someone using a screen reader hears why a request wasn't filed. When the server refuses a field, its error appears under the field with nothing to announce it, so the form seems to do nothing until the person goes back through every field.

### Acceptance criteria

- [ ] A field's error is announced when it appears, on the new-request and edit pages;
- [ ] Each error is still tied to its field, so it is read again when the field gets focus;
- [ ] No announcement happens when the page opens with no errors;
- [ ] Nothing changes on screen.

### Constraints

- Use `role="alert"`, as the form's other messages do.

### Related code and docs

Changes: `src/components/request-form.tsx`, `src/components/request-form.test.tsx`

- `src/components/request-form.tsx:47-54` (`FieldError`)

### Test

First, in `src/components/request-form.test.tsx`: submit a form that shows no alert, have the action answer with an error on the title, and expect an alert with that message. Then the same for a field that is a select, and for the edit form. That a form with no errors has no alert, and that `aria-describedby` names the error, already hold: keep those tests.
