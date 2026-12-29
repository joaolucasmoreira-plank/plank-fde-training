# Integrations

How WorkBot reaches each of the customer's systems, what each ticketing route costs, and how to choose the next one. The choice for tickets is D20 in [the decisions](../brain/architecture/decisions.md).

Two words, used the same way throughout:

- A **request** is WorkBot's own record, in our database.
- A **ticket** is an issue in the customer's ticketing system. For now that is GitHub Issues, in the private repository `workbot-tickets`. This repository is public, so a customer's tickets can't live here. Since Day 28 a request is also saved as a ticket, in [one shape](#one-shape) with GitHub's.

## What is built

Ticketing, on Day 27. [`src/lib/mcp.ts`](../src/lib/mcp.ts) connects to any MCP server, and [`src/lib/github.ts`](../src/lib/github.ts) to GitHub's. [`src/lib/tickets.ts`](../src/lib/tickets.ts) keeps a copy of the tickets in Postgres, [in 3 ways](#who-syncs), and `/admin/tickets` shows it. [`src/lib/ticket-tools.ts`](../src/lib/ticket-tools.ts) gives the terminal chat 4 tools. The web chat has none of them.

| Tool                | What it does                                      | Writes?        | What makes it safe to repeat                                     |
| ------------------- | ------------------------------------------------- | -------------- | ---------------------------------------------------------------- |
| `find_ticket`       | Searches our copy and WorkBot's requests by words | No             | It only reads                                                    |
| `find_contact`      | Searches the people and companies we've met       | No             | It only reads                                                    |
| `file_ticket`       | Files a ticket, after a person says yes           | Yes, to GitHub | One write per key. After a lost answer, it looks on GitHub first |
| `comment_on_ticket` | Comments on a ticket, after a person's yes        | Yes, to GitHub | The same, with keys of its own                                   |

## One shape

Every ticket is a row in `shared_tickets`, whichever system it's from, so a tool or a rule reads one table. [`src/lib/tickets.ts`](../src/lib/tickets.ts) has the shape, and D21 in [the decisions](../brain/architecture/decisions.md) why.

| Field                       | A GitHub issue                                 | A WorkBot request                    |
| --------------------------- | ---------------------------------------------- | ------------------------------------ |
| `id`                        | `github#164`                                   | `workbot#<the request's id>`         |
| `source`                    | `github`                                       | `workbot`                            |
| `title`, `body`             | Its title and text                             | Its title and details                |
| `state`, `open` or `closed` | Its state                                      | `closed` when it's done, else `open` |
| `assignee`, `labels`        | The first assignee's login, and its labels     | None                                 |
| `team`                      | The one [a rule](#the-rules) gives it, or none | Its team                             |
| `link`                      | Its page on GitHub                             | Its page in WorkBot, as a path       |
| `updated_at`                | GitHub's date                                  | When the request last changed        |
| `original`                  | The issue as GitHub gave it                    | The request's row                    |
| `changes`                   | What [the rules](#the-rules) changed           | Empty                                |

- **An issue gives the same ticket listed or from a webhook,** though GitHub writes the two differently. Its MCP server drops the tags in a title, so `<Button> breaks` is `breaks`, and escapes other angle brackets. We bring both to the same text, and `original` keeps what came.
- **A database trigger writes a request's ticket,** in the same transaction, so no code that changes a request can forget it.
- **Contacts** are rows in `contacts`: the author and assignees of a GitHub ticket, `github#<login>`, and an invoice's vendor, an email's sender or a letter's writer, `document#<email>`. The same email again fills the gaps, and replaces only a company a rule guessed. A document without an email gives a contact of its own, since two people can share a name. A login and a sender are never merged.
- **A contact keeps only what the document says about the person,** since it stays after the request and its document are deleted.
- **Nobody checks a contact.** Anyone who gets a document filed can name a real vendor's address with a phone of their own, and it stays if it fills a gap. `find_contact` tells the model to say so. Check a phone or an email with the vendor before you pay or reply. Only the number in a phone is kept, never other words.
- **The limit:** `github#164` doesn't name the repository. Before you change `ticketRepository`, delete the rows of `shared_tickets` whose source is `github`, and every row of `syncs`. Otherwise a comment on an old ticket lands on the new one with its number.

## The rules

What has a right answer is decided by a rule, not a model. The rules are in [`content/rules.json`](../content/rules.json), and [`src/lib/rules.ts`](../src/lib/rules.ts) checks the file and applies them as a contact, a ticket or an invoice is saved.

| Rule                 | What it does                                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phone-format`       | Writes a phone with a country code, or a North American one of 10 digits, as `+12095550147`. Any other stays as written: without a country, a guess could call the wrong person. So does one with a `(0)`, which only some countries dial |
| `company-from-email` | Gives a contact without a company the name in its email's domain: `brightline-retail.example` is Brightline Retail. Not for a public mailbox, listed in `except`, or a domain of more than 2 parts                                        |
| `team-from-label`    | Gives a GitHub ticket the team whose name is one of its labels, since a person chose it                                                                                                                                                   |
| `team-finance`       | Gives it to finance when its title has a word such as `invoice`                                                                                                                                                                           |
| `team-support`       | To support, for a word such as `customer`                                                                                                                                                                                                 |
| `team-operations`    | To operations, for a word such as `printer`                                                                                                                                                                                               |
| `large-invoice`      | Marks a total over 5,000, in any currency, for the finance lead to check, with the reason                                                                                                                                                 |

- **The first team rule that fits wins,** in the file's order. It matches whole words, whatever the letter case, and never reads the ticket's text. A ticket that fits none has no team. A request keeps its own.
- **Every change is recorded** in the row's `changes`: the rule, the field, and the value before and after. The rules start again from the value before, so running them twice changes nothing.
- **A large invoice** in the inbox waits for an admin, even when the model was sure of every field. Filed from the new-request page or `/api/documents`, it's filed at once, and its request shows the flag. The rule's `reviewer` names a [role](architecture.md#roles), so only the finance leads are told and can decide. While nobody holds the role, every admin is and can.
- **A guess can be wrong.** The company comes from an address nobody checked, so the page and `find_contact` say which companies are guesses.
- **The large invoice rule reads only the total** WorkBot found. An invoice that gives none, or a smaller one beside large lines, isn't flagged.
- **An amount isn't converted,** so 5,001 Chilean pesos are flagged too.

**To add a rule, or change one:**

1. Edit `content/rules.json`. A rule has an `id`, what it's `on`, the `field`, an action in `do`, and a condition in `when` if the action takes one. Copy one that does the same thing.
2. Put a team or review rule where it should be tried: the first that fits wins. With 2 limits on a total, put the higher one first.
3. Run `pnpm test src/lib/rules.test.ts`. A repeated id, a team that isn't in `content/customer.json`, or an unknown field, condition, action or reviewer fails it, and the build.
4. Merge. New rows follow the rule at once, and saved tickets and contacts within the hour, or with Sync now. An invoice already filed isn't flagged again.

A new kind of action is code, in `src/lib/rules.ts`.

## How to choose a route

1. **Use the vendor's own server where one exists.** Nobody else holds our access, and there is one service fewer to fail. Ticketing follows this rule: we need one system, and GitHub serves its own tools.
2. **Use a platform for the many small systems** that don't each justify an integration of their own. Composio is an example.
3. **Use a platform that syncs when data must be copied and the team would rather not own the sync.** Nango is an example. We own ours, since we already run Inngest and Postgres.

Composio and Nango are only examples: we've tried neither.

## The routes

"Measured" means that [a command here](#what-we-measured) repeats it. "From the docs" means that we read it and didn't try it. "Unknown" means that we looked and didn't find it.

| System         | Route                                                   | What it needs                                                                                | Result                                                              |
| -------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Ticketing      | GitHub's MCP server, and our own sync                   | A GitHub account, and a fine-grained token that reaches the issues of `workbot-tickets` only | [Measured](#what-we-measured)                                       |
| Calendar       | Composio's Google Calendar tools. Not connected         | A Composio account and API key, and each person's sign-in with Google                        | [From the docs](https://docs.composio.dev/toolkits/managed-auth.md) |
| Email and chat | Composio's Gmail, Outlook or Slack tools. Not connected | A Composio account and API key, and a sign-in for the account that sends                     | [From the docs](https://docs.composio.dev/toolkits/managed-auth.md) |

- **Calendar:** we opened no calendar account, so the [reminders](../src/inngest/reminders.ts) from Day 18 keep their own schedule, every day at 9:00 UTC.
- **Email and chat:** messages stay in [the outbox](../src/lib/notify.ts), which nothing sends from.
- **Why Composio for these two:** Composio [runs the OAuth app](https://docs.composio.dev/toolkits/managed-auth.md) for Google Calendar, Gmail, Outlook and Slack, so we'd register none, and it keeps each person's calendar sign-in. It's the likely route, not a decision.

## The options

Read on 2026-12-28. We installed neither Composio nor Nango, so nothing about them is measured.

|             | GitHub's MCP server                                                                                                                                                                                                                                                       | Composio                                                                                                                                        | Nango                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sign-in** | **Measured:** a token. **From the docs:** [OAuth](https://github.com/github/github-mcp-server/blob/main/docs/policies-and-governance.md), through an app we register                                                                                                      | **From the docs:** [each person connects an account](https://docs.composio.dev/docs/authentication.md). Composio keeps and refreshes the tokens | **From the docs:** [Nango's OAuth app, our own, or a GitHub App](https://nango.dev/docs/api-integrations/github.md)                                   |
| **Tools**   | **Measured:** 47, all GitHub's. A header narrows them to 11 about issues, or to the 6 of those that read                                                                                                                                                                  | **From the docs:** [more than 2,000 apps](https://composio.dev/pricing), GitHub included                                                        | **From the docs:** [ready-made GitHub tools](https://nango.dev/docs/api-integrations/github.md), issues included                                      |
| **Sync**    | **Measured:** none of its own. It lists issues from a date, oldest change first, and we copy them                                                                                                                                                                         | **Unknown:** we found none in [its docs' index](https://docs.composio.dev/llms.txt)                                                             | **From the docs:** [yes](https://nango.dev/docs/guides/syncs/overview.md), into Nango's cache, which our app then reads. It has one for GitHub issues |
| **Speed**   | **Measured:** [under 2 seconds](#what-we-measured) to connect and read a page                                                                                                                                                                                             | **Unknown**                                                                                                                                     | **Unknown**                                                                                                                                           |
| **Limits**  | **From the docs:** [GitHub's API limits](https://github.com/github/github-mcp-server/blob/main/docs/policies-and-governance.md), which are [5,000 requests an hour](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) for a person's token | **From the docs:** [10,000 tool calls a month and 5 connections](https://composio.dev/pricing) on the free plan                                 | **From the docs:** [10 connections, 10,000 tool calls and 10 compute hours of sync a month](https://nango.dev/pricing) on the free plan               |

## What each route costs

For ticketing, with prices read on 2026-12-28.

**To build:** GitHub's route was 571 lines of code on Day 27, without tests, blank lines or comments:

| Part                                                                  | Lines |
| --------------------------------------------------------------------- | ----- |
| The client: `mcp.ts` and `github.ts`                                  | 79    |
| The copy, with its search: `tickets.ts`                               | 157   |
| The tools, with one write per key: `ticket-tools.ts` and `filings.ts` | 335   |

The hourly job in `src/inngest/sync-tickets.ts`, the page at `/admin/tickets`, the tables and the terminal's question aren't counted. To count again:

```sh
for file in mcp github tickets ticket-tools filings; do
  echo "$file $(grep -vcE '^\s*(//.*|\*.*|/\*.*)?$' "src/lib/$file.ts")"
done
```

What Composio or Nango would take to build is unknown. With Composio, we'd still write the copy and the one write per key. With Nango, its sync would replace part of `tickets.ts`, and reading its cache would take its place.

**To run:** the sync is nearly all of our use. It runs 24 times a day, so 24 × 30 = 720 times a month, on one connection. Each run makes one tool call while fewer than 100 tickets changed since the last. The nightly reconciliation makes 4 while there are fewer than 100 open and 100 closed: 120 a month, so 840 in all. GitHub calls the webhook, so it adds none. A filing or a comment adds 1 to 3 calls.

| Route                     | A month, at our use                                     | How we got there                                                                                                                                                                                                            | Once the free plan runs out                                                                                                     |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| GitHub's MCP server       | **Unknown**                                             | 840 calls. No price is named in [the README](https://github.com/github/github-mcp-server) or [the server's page](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md)                               | **Unknown**                                                                                                                     |
| … and our sync on Inngest | **From the docs:** $0                                   | 720 runs × 5 executions, the run and its 4 steps, and 30 nights × 3, is 3,690 of [50,000](https://www.inngest.com/pricing). The other jobs share them                                                                       | **From the docs:** it pauses, then [from $99 a month](https://www.inngest.com/pricing)                                          |
| … and our copy on Neon    | **From the docs:** $0                                   | An estimate: the jobs run when `watch` has already woken the database, so they add almost nothing. A webhook delivery at another time wakes it for at least 5 minutes, of the [100 compute hours](https://neon.com/pricing) | **From the docs:** it stops until the next month, or [$0.106 a compute hour](https://neon.com/pricing), with no minimum         |
| Composio, and our sync    | **From the docs:** $0, plus the 2 rows above            | 840 of [10,000 tool calls](https://composio.dev/pricing), and 1 of 5 connections                                                                                                                                            | **From the docs:** calls stop. The next plan is [$18 a seat, "Coming soon"](https://composio.dev/pricing), then $0.001 a call   |
| Nango, with its sync      | **From the docs:** $0, if a sync takes under 50 seconds | 10 free compute hours ÷ 720 runs is 50 seconds a run. How long one takes is **unknown**                                                                                                                                     | **From the docs:** it stops, then [$50 a month](https://nango.dev/pricing), which includes $50 of use. Compute is $0.72 an hour |

At our use, price doesn't decide: Composio's free plan covers it, Nango's probably does, and GitHub names no price. What differs is who holds our access, and who maintains the sync.

## The flow

```mermaid
flowchart LR
  Person["Person"]
  Chat["Terminal chat"]
  Write["file_ticket,<br/>comment_on_ticket"]
  Confirm{"Person types yes<br/>to the whole text?"}
  Filings[("filings<br/>one row per key")]
  GitHub["GitHub Issues<br/>through GitHub's MCP server"]
  Sync["sync-tickets<br/>every hour"]
  Night["reconcile-tickets<br/>every night"]
  Hook["/api/github-webhook"]
  Tickets[("shared_tickets<br/>one shape")]
  Requests["WorkBot's requests"]
  Find["find_ticket"]
  Stop["Nothing is sent"]

  Person --> Chat
  Chat --> Write
  Write -- "shows the text" --> Confirm
  Confirm -- "no" --> Stop
  Confirm == "WRITE: takes the key" ==> Filings
  Filings == "WRITE: issue_write,<br/>add_issue_comment" ==> GitHub
  GitHub -- "list_issues, 100 a page" --> Sync
  Sync == "WRITE: new and changed tickets" ==> Tickets
  GitHub -- "each change, signed" --> Hook
  Hook == "WRITE: that change" ==> Tickets
  GitHub -- "list_issues, all of them" --> Night
  Night == "WRITE: what was missed or deleted" ==> Tickets
  Requests == "WRITE: a database trigger" ==> Tickets
  Chat --> Find
  Tickets -- "reads" --> Find
```

Thick arrows marked WRITE change something. Every other arrow reads or passes control. Only one write leaves WorkBot: the one to GitHub, after the person confirms.

- **Code holds the write, not the prompt.** The chat reads web pages, and a malicious one could tell the model to file something. The tool itself shows the person the whole text, signature included, and waits for a `y` or `yes`. The model can't answer, skip the question or change the text after it. Piped input can't say yes. Text with characters a terminal doesn't show is refused, so nobody agrees to words they can't see.
- **The person or the model names each write with a key**, such as `REQ-88`. GitHub's tools take none, so we keep a row per key in `filings`. A repeated key gets the first ticket's link, whatever the new text says. A ticket and a comment may share a key.
- **Each write is signed.** Its last line is `Filed by WorkBot (REQ-88).` or `Commented by WorkBot (REQ-88).`, so anyone can find it on GitHub.
- **When GitHub's answer is lost, the next try looks before it writes.** The key is taken only once the connection is open, so a failed connection doesn't use it up. Any failure after that leaves the key as unknown, even an error from GitHub, since the write may have worked. The next try reads the issues changed since then, or the ticket's comments, for the signature as the last line. It records what it finds, and writes only when there's nothing. A call that never came back counts as unknown after 5 minutes. If the look fails, nothing is written.
- **`find_ticket` reads our copy, never GitHub.** Searching stays quick, and works while GitHub is down. It says which source each ticket is from, and how old GitHub's copy is, since a ticket the webhook misses can take an hour to show.
- **A ticket's text is untrusted**, like a web page's: whoever wrote it could have hidden instructions for the model in it. So `find_ticket` gives the id, source, title, state, team and link, and never the text or the original record, and `find_contact` never the original. A title, and a contact's name, are still someone else's words.

**The limits:**

- Keys live in one database. A laptop and production don't share them, so each could file under the same key.
- Someone who edits a ticket's last line before the look hides it, and someone who copies the signature as their own last line is taken for WorkBot. Both matter only after a lost answer.
- **Before the web chat gets these tools,** it needs its own confirmation, checked on the server, a limit per person, and limits on where its replies can link, as [a request's report](architecture.md#what-delegation-costs) already has.

## What we measured

On 2026-12-28, from a laptop, against the real server with 11 test tickets. With `GITHUB_MCP_TOKEN` in `.env.local`, and a `ticketRepository` that has, among the 100 tickets that changed longest ago, 2 that changed at different times, one of them with no label and the later one edited since it was created, this prints them again and checks the first 7 notes below. It only reads:

```sh
node --env-file-if-exists=.env.local node_modules/vitest/vitest.mjs run --config vitest.live.config.mts src/lib/github.live
```

| What                                  | Result                                     |
| ------------------------------------- | ------------------------------------------ |
| Tools with no headers                 | 47                                         |
| Tools with `X-MCP-Toolsets: issues`   | 11: 6 that read and 5 that write           |
| Tools with `X-MCP-Readonly: true` too | 6, which is what the sync connects with    |
| Time to connect and list the 6 tools  | Median 619 ms of 10 runs, 638 ms at most   |
| Time to read a page of 11 tickets     | Median 990 ms of 10 runs, 1,246 ms at most |

- **`since` compares the date of the last change**, and includes that moment. `orderBy: UPDATED_AT` with `direction: ASC` gives the oldest change first.
- **The answer is text that holds JSON**, so whoever reads it must parse and check it.
- **A page's cursor holds the date of its last issue**, not a page number.
- **Empty fields are left out.** An issue with no labels has no `labels`.
- **`list_issues` gives no link to an issue**, so we build it from the repository and the number.
- **A bad token fails on connecting**, with "unauthorized".
- **A repository that doesn't exist connects**, and then the tool answers with an error.

`src/lib/ticket-tools.live`, in place of `src/lib/github.live` in the command, checks the next 2. It files a real ticket, comments on it and closes it:

- **The write tools answer with a `url`.** For a new ticket, its number is the end of it. An `X-MCP-Tools` header narrows the connection to the 4 tools a write uses, which the test prints.
- **A new ticket shows in `list_issues` at once**, and a new comment in `issue_read`: the test finds both right after writing them.

## Who syncs

**We do**, in 3 ways, since each one covers what the one before can miss. All 3 map an issue with the same `ticketOf`, and a ticket is only replaced by the same version or a newer one, so they can run at once.

| Way                                                                        | When                                            | What it catches                                      | What it can miss                                                |
| -------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| Webhook, [the route](../src/app/api/github-webhook/route.ts)               | Within seconds of a change                      | Every change to an issue, a deletion or transfer too | A delivery that fails: GitHub [never sends it again][redeliver] |
| Pull, [`sync-tickets`](../src/inngest/sync-tickets.ts)                     | Every hour, and with Sync now                   | Every issue changed since the last complete pull     | Deletions: asking for what changed never shows them             |
| Reconciliation, [`reconcile-tickets`](../src/inngest/reconcile-tickets.ts) | Every night at 3:00 UTC, and with Reconcile now | Everything: it reads every issue, open and closed    | Nothing, but only once a day                                    |

[redeliver]: https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries

- **The pull starts from the last complete pull, less 5 minutes,** not from the newest change in the copy: the webhook may have brought that one and missed an older one. The 5 minutes cover a clock that differs from GitHub's, and a ticket edited twice in one second, since GitHub's dates stop at the second.
- **The hourly run first maps every request and every document's contact again, and applies [the rules](#the-rules) to what is saved,** with or without a ticketing system, and while GitHub is down. So a contact deleted by hand, or a phone cleared from it, comes back while a document still says it. To remove a false one, delete the request its document belongs to first, then the contact.
- **The night starts with a pull,** so `missed` then counts only what neither the webhook nor a pull brought. Reconcile now doesn't pull first, so it also counts what the next pull would have.
- **The reconciliation drops nothing it isn't sure of.** It reads the open issues, the closed ones, then what changed since it started, so an issue that is reopened meanwhile is in one of the 3. If a read fails, or GitHub lists no issues at all, it drops nothing.
- **Why every hour:** the course's reference is every 15 minutes, but each sync wakes the database on Neon, which then stays up for at least 5 minutes. We estimate that every 15 minutes would take the scheduled jobs from about 15 to 61 of the free plan's 100 compute hours a month. On the hour, `watch` has already woken it, so the sync adds almost nothing. On a paid plan, a shorter wait is a change to one line.

### How far behind the copy is

Each change that reaches the copy is a row in `ticket_log`: which way it came, and its lag, the seconds from the change on GitHub to its arrival. `/admin/tickets` shows the median by webhook and by pull over 7 days, and what the reconciliation found in the last day: `missed`, a change neither of the others had brought, and `gone`, an issue GitHub no longer has.

- **A comment isn't a change here.** It moves the issue's date, which the pull saves, but GitHub sends it as another event, which the webhook ignores. Counted, each comment would look like a slow pull.
- **Filling an empty copy logs nothing,** since those changes are old, not late.
- **The limits:** GitHub doesn't promise to deliver in order, so an edit that arrives after its issue's deletion brings the ticket back until the next reconciliation. A change saved within the same second as another can be logged once. At about 10,000 issues or documents, one run may no longer fit in a function's 300 seconds, and a pull that stops partway starts over. An expired token leaves the pulls failing: the page shows the age of the last one, and no alert is raised.

### Setting up the webhook

It needs a deployment GitHub can reach, so production, not a preview or a laptop.

1. Make a secret: `openssl rand -hex 32`.
2. On Vercel, add it as `GITHUB_WEBHOOK_SECRET` for Production only, and redeploy.
3. On GitHub, in the ticket repository's Settings, Webhooks, Add webhook:
   - **Payload URL:** `https://<the app>/api/github-webhook`
   - **Content type:** `application/json`. The other one gets a 400.
   - **Secret:** the same secret
   - **Events:** "Let me select individual events", then only **Issues**
4. GitHub sends a `ping`. Under Recent Deliveries it shows the answer, 204.

| The answer | What it means                                                               |
| ---------- | --------------------------------------------------------------------------- |
| 200        | The change is in the copy, or the copy already had it or a newer one        |
| 204        | Not about a ticket: another event, or another repository                    |
| 400        | Signed, but not JSON, or not an issue                                       |
| 401        | The signature is missing or wrong: the two secrets differ                   |
| 413        | Over 1 MB                                                                   |
| 503        | No secret, no token or no `ticketRepository`, or the database didn't answer |

**To change the secret,** set the new one on both sides. Deliveries between the two get a 401, and the next pull brings those changes.

## The web pages we keep

WorkBot keeps the text of each web page it reads, so the same page isn't downloaded each time someone asks about it. [`src/lib/page-cache.ts`](../src/lib/page-cache.ts) decides what each read gets, by the age of the copy:

| Read  | The copy                    | What happens                                                          |
| ----- | --------------------------- | --------------------------------------------------------------------- |
| Hit   | Under an hour old           | It's used                                                             |
| Stale | Between an hour and a day   | It's used at once, and a new one is fetched after it, for next time   |
| Miss  | None, or one over a day old | The page is fetched first, then kept. One that can't be read never is |

- **Who uses it:** the web chat, the terminal chat and investigations, through `read_url`. The scraper, documents, the evals and the framework comparison fetch every page.
- **What it stores:** in `page_copies`, the person's email (or `terminal`), a hash of the link, which can hold a private key, up to 8,000 characters of text and when it was fetched. Nobody gets a page another person read. The terminal's users share one set of copies per database.
- **What the model gets:** the page under a line such as "Fetched at 14:02 UTC on 29 December 2026, 12 minutes before this read". `read_url`'s description asks it to say so in its answer, since the prompts tell it to follow nothing a page says.
- **A copy doesn't get past the rules.** Which links may be opened is checked first, on every read.
- **When the database fails,** or takes over 2 seconds, the page is fetched as if there were no copies, and that read is neither kept nor logged.
- **How long it stays:** the hourly `watch` job deletes copies over a day old, so up to 25 hours. Locally, only while `pnpm inngest` runs. "Forget everything" doesn't delete them.
- **What is logged:** in `page_reads`, whether each read was a hit, stale or a miss, the copy's age and the time. Never the link or the person. `/admin/tickets` shows the last 24 hours. The median age there covers only copies that were used.
- **The limits:** 2 stale reads of a page within seconds fetch it twice. Quitting the terminal within seconds of an answer can lose the copy being saved.

## Who a ticket is filed as

Every ticket and comment is written as **the token's account, not the person who asked**. GitHub's own history can't tell two people apart. GitHub also [doesn't recommend personal tokens for production automation](https://github.com/github/github-mcp-server/blob/main/docs/policies-and-governance.md), so this suits the training project, not a real customer.

To file as each person, we would:

1. register an OAuth app or a GitHub App;
2. give the MCP client an `OAuthClientProvider` in place of the token, which runs the sign-in;
3. keep and refresh a token for each person;
4. ask each person for a GitHub account with access to the repository.

## Where the settings go

- **The repository's name** varies by customer, so it is `ticketRepository` in [`content/customer.json`](../content/customer.json). A customer without one has no ticketing system.
- **The token** is a secret, and that file reaches the browser. So the token goes in the environment, read by [`src/lib/config.ts`](../src/lib/config.ts).

## Turning it off, or removing it

- **Off:** unset `GITHUB_MCP_TOKEN` and `GITHUB_WEBHOOK_SECRET`, deploy again, and delete the webhook on GitHub. `/admin/tickets` still lists the requests, and says that no ticketing system is connected. `sync-tickets` still maps the requests and contacts, and applies the rules, every hour, and `reconcile-tickets` does nothing. A terminal without the token keeps `find_ticket` and `find_contact`, which don't need GitHub, and can't file or comment. The rows already copied stay in the database, and `find_ticket` still finds them, saying that they may be out of date. With the token back, the sync continues from the last change.
- **Only the webhook off:** delete it in the repository's settings on GitHub, or unset `GITHUB_WEBHOOK_SECRET` and deploy again, and the route answers 503. The hourly pull and the nightly check go on.
- **Rolled back to a version from before Day 28:** first approve or reject the documents waiting in the inbox, since that version fails to file one read by this one. `/admin/tickets` is empty until the next sync.
- **Removed:** revert the code and the schema. The schema never drops a table, so `shared_tickets`, `contacts`, `syncs`, `ticket_log` and `filings` stay in production until someone drops them by hand, and so does the trigger on `requests`. Without `filings`, WorkBot forgets which keys it used. The tickets themselves stay in GitHub.

## Out of scope

- **A CRM through Composio:** the customer has named none, and we've no Composio account.
- **Reminders in a calendar:** we opened no calendar account.
- **Each person signing in as themselves:** it needs an app registered with GitHub, a token kept for each person, and a GitHub account for each. [Who a ticket is filed as](#who-a-ticket-is-filed-as) has the steps.

## What the docs didn't settle

- **What GitHub's MCP server costs**, now or later.
- **Whether Nango's free plan asks for a card.** Its pricing page doesn't say.
