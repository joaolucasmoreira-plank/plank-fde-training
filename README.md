# plank-fde-training

Your project for Plank's [AI FDE Course](https://joinplank.com/ai-fde-course).

One repository for the whole course. Day 1 scaffolds it, and every day after
adds to it: WorkBot, an enterprise workflow platform, grows here week by week.
There are no per-day folders. The project is the deliverable.

## How verification works

When you finish a day, open the day's page in the course and press
**Verify Day N**. Plank reads this public repository (it never writes to it)
and checks whether the commits since your last verified day are broadly that
day's work. What the day ships is the yardstick, and partial progress counts.
Days verify in order.

Keep commits small and messages honest. They are what the check reads.

## Deploy

WorkBot runs on Vercel, with its data in Neon Postgres and its workflows on
Inngest Cloud. Merging to `main` deploys to production, and every pull request
gets a preview, which is the staging environment.

### Set it up once

1. **Vercel:** import the repository as a project, with its root folder as the
   root directory. `site/` is a separate app, and can be a second project.
2. **Postgres:** connect Neon from the Vercel Marketplace, and have it create a
   database branch for each preview. It sets `DATABASE_URL`. Any other Postgres
   needs version 16 or later, the pgvector extension and a user who may create
   it and create roles: on first use, WorkBot runs `create extension` and
   creates its own tables and the role `workbot_app`, which it then queries as.
   Give it a database of its own: it protects every table in the `public`
   schema, so another app's tables there would change too.
3. **Sign-in:** turn on Neon Auth and copy its settings as `.env.example`
   says. Without it, nobody can sign in. Then add yourself as the first admin,
   against that database, as step 6 does for the knowledge base:

   ```
   pnpm users add ana@example.com admin "Ana Lima"
   ```

   Add everyone else at `/admin/users`, and the programs that call the API,
   each with its own keys. [Services](docs/architecture.md#services) shows how
   one sends its key.

4. **Inngest:** install Inngest's Vercel integration for the project. It sets
   `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY`, and syncs the functions on
   every deployment. Previews sit behind Vercel's sign-in, so also turn on
   Protection Bypass for Automation in Vercel, and paste its secret into the
   integration's "Deployment protection key".
5. **Variables:** set the rest in the Vercel project's settings, for Production
   and Preview. `.env.example` lists them all: the names without a `#` must be
   set, and the others are optional. A change applies from the next deployment.
6. **Knowledge base:** index it from this machine, against the production
   database. Paste its URL at the silent prompt, which keeps it out of the
   shell's history:

   ```
   read -rs DATABASE_URL && export DATABASE_URL
   pnpm knowledge:index
   unset DATABASE_URL
   ```

   With `VOYAGE_API_KEY` set in `.env.local`, search compares meanings; without
   it, words. Run it again whenever `content/knowledge` changes: a deployment
   doesn't update documents already in the index.

### Release

1. Run `/pre-deploy` in Claude Code. It checks the types, the tests, stray
   `console.log` calls, and that each required variable is set on this machine,
   including those the app runs without here, such as the Inngest keys.
   It can't see Vercel's variables: check those in the project's settings.
2. Open a pull request, wait for CI, and try the change on its preview.
3. Merge it. When the deployment is ready, sign in, and check in Inngest's
   Production environment that the app synced and lists its functions.

To undo a release, use Instant Rollback in Vercel. It doesn't undo changes to
the database.

### Preview and production

Both are one Vercel project, and some things are shared:

|                                    | Preview (staging)                                                          | Production                 |
| ---------------------------------- | -------------------------------------------------------------------------- | -------------------------- |
| Database                           | A Neon branch for each preview, copied from production's when it's created | The main Neon branch       |
| Inngest                            | A branch environment for each Git branch, with its own signing key         | The Production environment |
| `ANTHROPIC_API_KEY`                | Shared                                                                     | Shared                     |
| `GEMINI_API_KEY`                   | Shared                                                                     | Shared                     |
| `POSTHOG_KEY`                      | Shared                                                                     | Shared                     |
| `VOYAGE_API_KEY`, `COHERE_API_KEY` | The same keys                                                              | The same keys              |
| Who may sign in                    | The list in its database, so production's when the branch was created      | The list at `/admin/users` |

- **One Anthropic bill:** previews spend on the same key, and against the same
  limits. Each database counts only its own calls, so production's spend alert
  doesn't include what previews spent since they were created.
- **One set of analytics:** both send events to the same PostHog project. Filter
  by the `environment` property to tell them apart.
- **Copied data:** a preview starts with everything production holds, people's
  data included. Keep previews behind Vercel's sign-in, and delete their
  database branches when you're done.
- **Copied keys:** a service's key from production also works on the previews
  made after it, until it ends there too: revoking it in production doesn't
  reach their copies.
- **Trusted branches only:** a preview runs its branch's code with these keys
  and that data. Give write access only to people you trust with both, and keep
  Vercel's Git Fork Protection on, so a fork's pull request needs approval.

### Alerts

Every hour, the `watch` function deletes the web pages kept for over a day,
checks the model calls and writes to the
outbox of the `alertTeam` in the customer's file, at the bottom of `/admin/inbox`, when:

- more than 10% of the last hour's calls failed, out of at least 10. It says so
  at most once an hour.
- the last 24 hours cost more than `ALERT_DAILY_DOLLARS`, $5 by default. It says
  so at most once a day, in UTC. The 24 hours roll, so one expensive evening
  can raise an alert on two days.

Nothing emails these alerts yet, so someone has to look, and the outbox shows
only its 50 newest messages. To run the check now,
open `watch` in the Inngest dashboard and press Invoke. A preview's database
starts with production's calls, so a preview can repeat production's alerts.

### Personal data

In Postgres:

| Data                                                                                                                                                                                    | Tables                                           | Kept                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Accounts: names, emails and sessions                                                                                                                                                    | Neon Auth's own                                  | Until deleted in Neon                                                                                                            |
| Requests, with their investigations, recordings' notes and documents' fields, which may name anyone                                                                                     | `requests`, `reports`, `recordings`, `documents` | Until the request is deleted                                                                                                     |
| Notes the assistant saved                                                                                                                                                               | `notes`                                          | Not deleted                                                                                                                      |
| What WorkBot remembers about each person, by email                                                                                                                                      | `memories`, `memory_resets`                      | Until they forget it at `/settings`; the date they asked stays                                                                   |
| Uploaded documents' files, and the fields read from them                                                                                                                                | `inbox`                                          | 30 days after the run ends. A filed document's fields stay as long as its request                                                |
| An uploaded document's name and status, with the uploader's email                                                                                                                       | `inbox`                                          | Not deleted                                                                                                                      |
| Messages to people, by email, which may quote a request's title or a file's name                                                                                                        | `notifications`                                  | Not deleted                                                                                                                      |
| A copy of the customer's GitHub tickets, with GitHub's own record of each and its people's logins                                                                                       | `shared_tickets`                                 | When it's deleted on GitHub, or by the next nightly check                                                                        |
| A copy of each request as a ticket, with its original record                                                                                                                            | `shared_tickets`                                 | Until the request is deleted                                                                                                     |
| Contacts: names, companies, emails and phones of people on GitHub's tickets and in documents, with what the source said about each, even after the request and its document are deleted | `contacts`                                       | Not deleted. A rule's change keeps the value before it. One deleted by hand comes back within the hour while its document exists |
| Vendors and locations: names, emails, phones, addresses and notes, which may name anyone                                                                                                | `vendors`, `locations`                           | Not deleted                                                                                                                      |
| Which admins hold each role, and who gave it, by email                                                                                                                                  | `roles`                                          | Until an admin removes it                                                                                                        |
| Who may sign in, by name and email, with their access level                                                                                                                             | `people`                                         | Until an admin removes them                                                                                                      |
| The services that may call the API, and who issued each key, by email. Only a key's hash is kept, never the key                                                                         | `services`, `service_keys`                       | Until an admin removes the service                                                                                               |
| Tickets and comments an admin had prepared for GitHub, by email, with their text                                                                                                        | `ticket_drafts`                                  | About a day, or 2 at most                                                                                                        |
| The GitHub token an admin connected, by email, encrypted, with its last 4 characters                                                                                                    | `github_tokens`                                  | Until they disconnect it, an admin revokes it, or they stop being an admin                                                       |
| The text of the web pages each person had WorkBot read, by email                                                                                                                        | `page_copies`                                    | About a day                                                                                                                      |
| Who made each model call, by email, or the service and the email it gave, and its cost, never what was asked or answered                                                                | `traces`                                         | 90 days                                                                                                                          |
| How often each person used a limited feature, by email, and sign-in attempts, by email and IP address                                                                                   | `rate_limits`                                    | About a day at most                                                                                                              |

The logs of how late each ticket arrived and how each page read went (`ticket_log`,
`page_reads`) hold no names, emails or links, and are kept for 30 days.

The `delete-old-data` function deletes what is past its time every night at 4:00 UTC.
These are the product's periods, and a customer's can be shorter:
[how long data is kept](docs/config.md#how-long-data-is-kept). To run it now, open it in
the Inngest dashboard and press Invoke. What it deletes can't be brought back.
A document whose run never ended, such as one cancelled in Inngest, keeps its file and
fields until someone deletes its row in `inbox` by hand.

A failed call's error in `traces` can quote what was sent. Emails, phone numbers, card and
US Social Security numbers and API keys in it are replaced with labels, such as `[email]`,
before it's saved. A name or a street address isn't.

Outside Postgres:

- **Inngest** keeps each run's data for its own retention period, which includes
  documents' names and the fields read from them.
- **Anthropic** gets what the models read: messages, memories, requests,
  documents and video frames, and the tickets and contacts the chats
  find. **Cohere** gets the voice line's recordings, and
  **Voyage** the knowledge base and what people search it for. An investigation
  may also search and read public sites for what the request says. It reads the
  documents and those sites in one conversation, so a malicious page could try to
  get a document's words out:
  [what that leaves open](docs/architecture.md#what-delegation-costs).
- **PostHog** gets a random visitor id and each request's id, team, priority and
  status, never its text or an email.

## Structure

[`docs/architecture.md`](docs/architecture.md) explains how WorkBot fits
together: what runs, where the state is, which model does what, and why.

[`docs/config.md`](docs/config.md) is the guide to adding a customer, a rule or a kind of
record: what goes where, which value wins, the steps, and what isn't built.

[`docs/integrations.md`](docs/integrations.md) has the route to each of the customer's
systems, what the ticketing ones cost, and the ticket flow. Only GitHub's is built: WorkBot copies
its tickets as they change, and the terminal chat and the admin assistant find, file and comment on them.

[`docs/data-layer.md`](docs/data-layer.md) has what happens to that data here: the one
shape tickets and requests share, how the copies stay fresh and how old each can be, the
rules that clean them, what we measured, and what isn't built.

[`docs/agentic-development.md`](docs/agentic-development.md) explains how we
build it with Claude Code, Codex and OpenCode, from a brief to a merged pull
request.

[`docs/design/brief-b.md`](docs/design/brief-b.md) designs a contract analyzer for
a law firm from the same parts, with its build plan, costs and pitch. It's a design
only: nothing in it is built.

## Your profile

Every verified day appears on your public profile at
`joinplank.com/fde/<your-github-login>`, with what you shipped and the skills
it added. The repository description links to it; add the same link as the
repository's website so it shows under the name.
