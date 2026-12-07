# Move requests into Postgres

* Install Postgres and set `DATABASE_URL=postgres://localhost/workbot` in `.env.local`. 
* Write `src/lib/db.ts` with one function, `query(text, params)`, which runs one statement with `$1` to `$n` parameters and returns the rows as objects. With a `postgres://` URL it uses postgres.js. Without one, it opens an embedded PGlite database in `.data/pg`, and tests pass `memory://` for a database held in memory. At startup it runs the schema, a list of idempotent statements in `src/lib/schema.ts`, which are statements that are safe to run again.
* Split the request data model. Put the schemas, constants and labels in `src/lib/request-model.ts`, which holds no database code, so Client Components may import it. Keep the queries in `src/lib/requests.ts`.
* Rewrite `createRequest`, `listRequests`, `getRequest` and `updateRequest` as SQL, and parse every row through the `WorkRequest` schema.

Acceptance criteria:

- [ ] `pnpm test` passes on the in-memory database;
- [ ] Requests filed in the app are still there after restarting `pnpm dev`;
- [ ] The in-process test passes, and Claude Code answers a question about your data by calling the `query` tool.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-16/move-requests-into-postgres](https://linear.app/demolinearjoaomoreira/issue/WB-16/move-requests-into-postgres)
- Identifier: WB-16
- Status: Todo
- Priority: Urgent
- Assignee: joaolucas.moreira@joinplank.com
- Labels: L, Improvement
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 5 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T16:24:34.657Z
- Updated: 2026-12-07T16:47:08.870Z

------

# Track the intake funnel

* Write `src/proxy.ts`, which Next.js 16 runs before each matching request. Earlier versions of Next.js called this file middleware. It gives every visitor a `visitor`cookie holding a `crypto.randomUUID()`, and its matcher skips `/api`, `/_next` and the favicon.
* Write `src/lib/analytics.tsx`. Its `track(event, properties)` posts to PostHog inside `after()`and does nothing without a `POSTHOG_KEY`, and its `Track` component posts a page-view event from inside a `Suspense` boundary.
* Call `track` from the submit and status actions and from the detail page, and render `Track` on the form page. Name events in `snake_case`, and make properties name records, such as `requestId` and `team`.
* Set `POSTHOG_KEY`, then run the funnel locally. Open the form, file a request, open it, and change its status.

Acceptance criteria:

- [ ] All 4 events appear in PostHog's activity view, and the 3 events after the form carry the request id as a property;
- [ ] No event carries personal data.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-18/track-the-intake-funnel](https://linear.app/demolinearjoaomoreira/issue/WB-18/track-the-intake-funnel)
- Identifier: WB-18
- Status: Todo
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 5 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T16:40:07.937Z
- Updated: 2026-12-07T16:40:07.937Z

------

# Requests API

Build both **GET** and **POST** `/api/requests` routes, both validated by the same Zod schema, with tests that parse every response through a response schema.

Acceptance criteria:

- [ ] POST `/api/requests` successfully creates a new request;
- [ ] GET `/api/requests` successfully returns every request available in the system;
- [ ] Both routes have their input and output validated by Zod schemas.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-8/requests-api](https://linear.app/demolinearjoaomoreira/issue/WB-8/requests-api)
- Identifier: WB-8
- Status: Todo
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 3 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T13:48:27.453Z
- Updated: 2026-12-07T16:16:51.099Z

------

# Requests list

Build `/requests`, a page that has a Table with badges for priority and status, empty state and a button to submit a new request. 

Acceptance criteria:

- [ ] `/requests` is accessible through the header and successfully loads all the requests registered in the system;
- [ ] Each request contains a badge with priority and status, and also its current state;
- [ ] New requests can be added through a **New request** button.

UI example:

![image.png](https://uploads.linear.app/50832528-1200-4dfb-bd82-90bd97ef8acf/491fcd85-79ab-4df2-bd23-bb37b0212a94/abdb53f2-bbbf-4542-9dba-5d36ee0d3c19)

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-7/requests-list](https://linear.app/demolinearjoaomoreira/issue/WB-7/requests-list)
- Identifier: WB-7
- Status: Todo
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 3 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T13:42:25.168Z
- Updated: 2026-12-07T16:16:55.364Z

------

# Intake form

Build `/requests/new` with Input, Textarea and NativeSelect from `shadcn/ui`, and submit it through a Server Action that returns field errors or redirects to the list.

Acceptance criteria:

- [ ] `/requests/new` is accessible and has Input, Textarea and NativeSelect fields derived from `shadcn/ui`;
- [ ] On submission, a Server Action is created and returns field errors or redirects to the list of requests.

UI example:

![image.png](https://uploads.linear.app/50832528-1200-4dfb-bd82-90bd97ef8acf/00dfdd17-343b-4d73-9d13-db4ff80afff9/5bd86548-e1f8-40e1-a90b-607b21ea7972)

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-6/intake-form](https://linear.app/demolinearjoaomoreira/issue/WB-6/intake-form)
- Identifier: WB-6
- Status: Todo
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 3 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T13:39:49.496Z
- Updated: 2026-12-07T16:16:59.688Z

------

# Request data model

Write a Zod schema for a request, which contains a title, details, a team and a priority, and export its inferred type. 

Keep the requests in a list in memory, shared through `globalThis`, and add `createRequest` and `listRequest` with unit tests for trimming, defaults and rejection.

Acceptance criteria:

- [ ] Zod schema contains all mandatory fields: title, details, a team and a priority;
- [ ] Requests' lists are in memory, shared through `globalThis`;
- [ ] `createRequest` and `listRequest` both have units tests for trimming, defaults and rejection.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-5/request-data-model](https://linear.app/demolinearjoaomoreira/issue/WB-5/request-data-model)
- Identifier: WB-5
- Status: Todo
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 3 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T13:34:00.942Z
- Updated: 2026-12-07T16:17:03.766Z

------

# Detail page

Build `/requests/<id>`, which shows the request in full with badges for team, priority and status. 

Acceptance criteria:

- [ ] `/requests/<id` is accessible and returns ticket information when the id exists, and a 404 page when it doesn't;
- [ ] Each title in `/requests` are linked on the list to its page.

UI example: 

![image.png](https://uploads.linear.app/50832528-1200-4dfb-bd82-90bd97ef8acf/be98c1a2-bca6-4f4a-afef-c8db0e340d69/968633da-1f51-4f35-b2e0-492664b5221b)

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-12/detail-page](https://linear.app/demolinearjoaomoreira/issue/WB-12/detail-page)
- Identifier: WB-12
- Status: Todo
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 4 (target: 2026-12-07T03:00:00.000Z)
- Related issues: WB-13
- Created: 2026-12-07T14:51:12.403Z
- Updated: 2026-12-07T16:15:07.101Z

------

# Build a database MCP server

* Write `src/mcp/database.ts`, exporting `databaseServer(query)` with 3 tools and a resource: 
  1. The tool `query` runs one statement and returns up to 100 rows;
  2. The tool `schema` returns columns and constraints from `information_schema` and `pg_constraint`;
  3. The tool `describe-table` returns a table's columns, its row count and 5 sample rows;
  4. The `tables` resource lives at `db://tables`.
* Test every tool in process. Connect the SDK's `Client` over `InMemoryTransport`, create a request, and call each tool.
* Write the entry point, `mcp/database.ts` at the repository root, which opens a read-only connection to `DATABASE_URL` and serves on stdio.
* Finally, in Claude Code, run `/mcp` to confirm the server is connected, then ask how many requests each team has.

Acceptance criterion:

- [ ] The in-process test passes, and Claude Code answers a question about your data by calling the `query` tool.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-20/build-a-database-mcp-server](https://linear.app/demolinearjoaomoreira/issue/WB-20/build-a-database-mcp-server)
- Identifier: WB-20
- Status: Todo
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 5 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T16:48:04.698Z
- Updated: 2026-12-07T16:49:06.698Z

------

# Build a PostHog MCP server

* Write `src/mcp/posthog.ts`, exporting `posthogServer(api)` with 3 tools:
  1. `get-events` filters by name, visitor and time window;
  2. `get-event-definitions` lists the event names PostHog has seen;
  3. `check-event-fired` answers in one sentence whether an event was captured in the last N minutes. The server strips PostHog's own `$` properties from what it returns.
* Write a test against a fake `fetch` that asserts the URLs the server builds and the shape it returns.
* Write the entry point `mcp/posthog.ts`, which serves on stdio and reads `POSTHOG_PROJECT_ID` and `POSTHOG_PERSONAL_KEY` from `.env.local`. Add its `.mcp.json` entry, shaped like the database one.
* Run the funnel again, then ask Claude Code which funnel events fired in the last 10 minutes, which step has no event, and which event is missing a property. Let it add what is missing, run the funnel again, and ask again.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-19/build-a-posthog-mcp-server](https://linear.app/demolinearjoaomoreira/issue/WB-19/build-a-posthog-mcp-server)
- Identifier: WB-19
- Status: Todo
- Priority: Medium
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Improvement
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 5 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T16:41:34.902Z
- Updated: 2026-12-07T16:41:34.902Z

------

# Update /api/health request

Make `/api/health` run `select 1` and answer 503 when the database is unreachable. Add `error.tsx` and `not-found.tsx`, which give the app an error boundary and a 404 page.

Acceptance criterion:

- [ ] `/api/health` reports the database.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-17/update-apihealth-request](https://linear.app/demolinearjoaomoreira/issue/WB-17/update-apihealth-request)
- Identifier: WB-17
- Status: Todo
- Priority: Medium
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Improvement
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 5 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T16:33:12.388Z
- Updated: 2026-12-07T16:41:42.155Z

------

# Admin overview

Build a section in the admin page accessible via `/admin/overview/` that shows a card for each status with its count (Open; In progress; Done). Also show the 5 latest requests, and has a button to show every request. 

Acceptance criteria:

- [ ] `/admin/overview` is accessible;
- [ ] Each status successfully reflect the current state of all the requests in the system;
- [ ] The 5 latest requests are shown within the page, and the admin can also click **All requests** to see the remainder. 

UI example:

![image.png](https://uploads.linear.app/50832528-1200-4dfb-bd82-90bd97ef8acf/eafc3cac-5c3f-45de-b0aa-9e45d9391adc/41146b37-b5ba-4ec0-956a-2a7eb9a6f890)

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-10/admin-overview](https://linear.app/demolinearjoaomoreira/issue/WB-10/admin-overview)
- Identifier: WB-10
- Status: Todo
- Priority: Medium
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 3 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T13:54:05.108Z
- Updated: 2026-12-07T16:17:08.800Z

------

# Admin page

Build an admin page, accessible via `/admin`. Has a layout with side navigation.  

Acceptance criterion:

- [ ] Admin page accessible via `/admin`;
- [ ] Side navigation available.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-9/admin-page](https://linear.app/demolinearjoaomoreira/issue/WB-9/admin-page)
- Identifier: WB-9
- Status: Todo
- Priority: Medium
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Improvement
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 3 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T13:50:42.323Z
- Updated: 2026-12-07T16:17:14.647Z

------

# Status change button

Add one button for every other status on the details page of a task (`/requests/<id>)` (e.g., if the current status is **To-do**, there will be buttons to mark **In progress** and mark **Done**). 

Acceptance criteria:

- [ ] The ticket status can be changed by button clicks;
- [ ] The buttons follow the business rule stated earlier;
- [ ] Each button is binded to a Server Action that updates the request and calls `refresh()`.

The UI example can be seen at [WB-12](https://linear.app/demolinearjoaomoreira/issue/WB-12/detail-page), because it also includes the status change button.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-13/status-change-button](https://linear.app/demolinearjoaomoreira/issue/WB-13/status-change-button)
- Identifier: WB-13
- Status: Todo
- Priority: Medium
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 4 (target: 2026-12-07T03:00:00.000Z)
- Related issues: WB-12
- Created: 2026-12-07T14:55:25.134Z
- Updated: 2026-12-07T16:17:26.501Z

------

# Policies

Write 8 company policies, such as expenses and travel, as .md files with front matter, and read and validate them in one module, to be listed at `/policies` and rendered at `/policies/<slug>`.

Acceptance criteria:

- [ ] `/policies/<slug>` to render each company policy separately, and 404 in case it doesn't exist;
- [ ] `/policies` listing all the policies and the system;
- [ ] 8 policies in total.

UI examples:

![image.png](https://uploads.linear.app/50832528-1200-4dfb-bd82-90bd97ef8acf/bf77f41d-6992-45b6-9084-3499e28c7c0f/3eea3afd-f918-456c-aefb-fe4b29dae205)

> *Policies listing*

![image.png](https://uploads.linear.app/50832528-1200-4dfb-bd82-90bd97ef8acf/2b0a5a06-cf4b-4b99-8c36-88cac5fcc19a/1ed136c9-373c-4230-b0e5-6826653c9bbf)

> *Policy page*

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-15/policies](https://linear.app/demolinearjoaomoreira/issue/WB-15/policies)
- Identifier: WB-15
- Status: Todo
- Priority: Low
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 4 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T15:58:27.965Z
- Updated: 2026-12-07T16:17:30.404Z

------

# Admin settings

Moves the old `/api/settings` to `/admin/settings`. The behavior stays the same as the current.

Acceptance criteria:

- [ ] `/api/settings` is no longer accessible;
- [ ] `/admin/settings` works exactly the same as its old counterpart.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-11/admin-settings](https://linear.app/demolinearjoaomoreira/issue/WB-11/admin-settings)
- Identifier: WB-11
- Status: Todo
- Priority: Low
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Improvement
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 3 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T13:55:56.573Z
- Updated: 2026-12-07T16:17:20.863Z

------

# Filtering requests

Add parameters in the `\requests` route to show only requests from specific teams and statuses.

Acceptance criteria:

- [ ] `\requests?team=<team-id>&status=<status-label>` filter requests that follow the specified parameters;
- [ ] Parsing the query with a validation of unknown values via Zod schema.

UI example:

![image.png](https://uploads.linear.app/50832528-1200-4dfb-bd82-90bd97ef8acf/fa7aed31-a8e3-47f1-8b27-1e828bd6f6e3/0df09db9-4541-427a-9d50-a172b31685e1)

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-14/filtering-requests](https://linear.app/demolinearjoaomoreira/issue/WB-14/filtering-requests)
- Identifier: WB-14
- Status: Todo
- Priority: Low
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Improvement
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 4 (target: 2026-12-07T03:00:00.000Z)
- Created: 2026-12-07T15:43:51.188Z
- Updated: 2026-12-07T16:17:35.172Z

------

# Landing page

Contains a header with the product name and a link to the settings, one paragraph stating WorkBot's purpose and buttons to the settings page and the health check. 

Acceptance criteria:

- [X] `/` describes WorkBot in one paragraph and has a page heading for screen readers; 
- [X] It has a "Settings" button that opens `/settings` and a "Health check" button that opens `/api/health`;
- [X] The layout fits a phone width without scrolling sideways.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-3/landing-page](https://linear.app/demolinearjoaomoreira/issue/WB-3/landing-page)
- Identifier: WB-3
- Status: Done
- Priority: High
- Assignee: joaolucas.moreira@joinplank.com
- Labels: M, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 1 (target: 2026-12-04T03:00:00.000Z)
- Created: 2026-12-07T13:12:48.248Z
- Updated: 2026-12-07T16:16:39.836Z

------

# Settings page

Shows the environment and the latest commit of the system. Accessible through `/settings`.

Acceptance criteria:

- [X] `/settings` shows a "Deployment" card with the environment as a badge and the short commit SHA; 
- [X] The badge style differs for production, preview and development.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-2/settings-page](https://linear.app/demolinearjoaomoreira/issue/WB-2/settings-page)
- Identifier: WB-2
- Status: Done
- Priority: Medium
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 1 (target: 2026-12-04T03:00:00.000Z)
- Created: 2026-12-07T13:11:35.366Z
- Updated: 2026-12-07T16:16:34.501Z

------

# Health endpoint

Returns `{ status: "ok", commit }`. Accessible through `/api/health`.

Acceptance criteria:

- [X] GET /api/health returns 200 with `{ "status": "ok", "commit": "<7-character SHA>" }`, and the commit is local when running on your machine;
- [X] The route runs on every request, not at build time;
- [X] An invalid `VERCEL_ENV` or `VERCEL_GIT_COMMIT_SHA` fails with a clear error, and an empty value falls back to the default.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-1/health-endpoint](https://linear.app/demolinearjoaomoreira/issue/WB-1/health-endpoint)
- Identifier: WB-1
- Status: Done
- Priority: Medium
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Feature
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 1 (target: 2026-12-04T03:00:00.000Z)
- Created: 2026-12-07T13:10:20.072Z
- Updated: 2026-12-07T16:16:29.867Z

------

# Site shell

Smaller changes to be added to the website's UI.

- [X] 404 page
- [X] Favicon
- [X] Robots.txt
- [X] Page metadata
- [X] Footer

Acceptance criteria:

- [X] Every page has a header (WorkBot links to `/`, plus a Settings link) and a footer (environment, commit, and links to Settings and Health check); 
- [X] An unknown URL shows a 404 page with a link back home, and the browser tab shows the WorkBot icon;
- [X] Each page has its own title in the form **<Page> · WorkBot** and a description;
- [X] `robots.txt` lets crawlers into production only (and keeps them out of `/api/`), and blocks everything in preview and development.

## Metadata
- URL: [https://linear.app/demolinearjoaomoreira/issue/WB-4/site-shell](https://linear.app/demolinearjoaomoreira/issue/WB-4/site-shell)
- Identifier: WB-4
- Status: Done
- Priority: Low
- Assignee: joaolucas.moreira@joinplank.com
- Labels: S, Improvement
- Project: [FDE Course](https://linear.app/demolinearjoaomoreira/project/fde-course-33fff77e7636/overview). 
- Project milestone: Day 1 (target: 2026-12-04T03:00:00.000Z)
- Created: 2026-12-07T13:13:41.276Z
- Updated: 2026-12-07T16:16:25.612Z