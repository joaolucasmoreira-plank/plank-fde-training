# The data layer

How WorkBot keeps, cleans and refreshes the data it takes from other systems, how old each copy can be, and what's still missing. [Integrations](integrations.md) has how we reach each system and what it costs. The choice is D25 in [the decisions](../brain/architecture/decisions.md).

## What is built, and what isn't

Built, on Day 28:

| Part                                            | What it does                                                              | How old it can be                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [One shape](#one-shape)                         | GitHub's issues and WorkBot's requests in one table, contacts in another  | A request's ticket: never behind. A contact from a document: saved with it              |
| [Three paths](#how-the-ticket-copy-stays-fresh) | A webhook, an hourly pull and a nightly reconciliation of GitHub's issues | Seconds by webhook, up to an hour by pull, a day for a deletion that the webhook missed |
| [The rules](#the-rules)                         | 8 rules clean contacts and tickets, and flag large invoices               | An edited rule reaches saved tickets and contacts within the hour                       |
| [The page cache](#the-web-pages-we-keep)        | Keeps each web page a person had WorkBot read                             | Up to a day, and the answer says how old                                                |

**Not built:** deals, a second external system, an alert for a stale copy, a cache age for each field, a contact's age, and deleting old contacts and logs. [What isn't built](#what-isnt-built) says what each waits for.

The ages above assume that the jobs run and GitHub answers. When they don't, a copy gets older, and `/admin/tickets` shows when the last pull was.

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

## Each customer's rows

Every table has a `tenant` column, the customer a row belongs to, and Postgres itself keeps customers apart:

- **Who fills it in:** the database. Each connection starts with `app.tenant`, the customer its build serves, and that is the column's default.
- **What a connection sees:** a policy on every table shows it only its own customer's rows, and refuses a write for another. A connection that names no customer reads and writes nothing.
- **What the app runs as:** `workbot_app`, a role that can only read, add, change and delete rows. The app uses the owner in `DATABASE_URL` only to apply the schema, as the database opens. An embedded database has one connection, so it changes role instead.
- **What can repeat:** 2 customers can each have issue 1, the same contact or the same document. Such keys start with the tenant, and so must every `on conflict` that names one.
- **What a request's team can be:** each customer has a check of its own, for its rows only.
- **On Neon:** the pooled address refuses these settings, so WorkBot connects to the direct one, which it gets by removing `-pooler` from the name. It takes about 100 connections on the smallest size.

It protects against a query of ours that forgets whose rows it wants. It doesn't protect against:

- **Someone who can run SQL of their own,** with the database's password, through the agents' database tool or through a hole in our code. They can name any customer. A customer who needs that gets a database of its own.
- **A request's id used by another customer.** Postgres checks a link to a request without the policy, so a row could point to another customer's request, and would be deleted or unlinked with it. The app looks the request up first, and the ids are random.
- **The first opening.** The rows from before Day 30 become those of the customer whose build opens the database first, so open an older database with its own customer.
- **What isn't in these tables:** sign-in, Inngest's jobs and the keys of other services. `pnpm frameworks` also saves its runs as the owner, in tables of its own with no tenant, in the schema `langgraph`.
- **An older version of WorkBot,** which doesn't know the new keys. It can't run on a database that a newer one has opened, so undo a release with a fix, not with Vercel's rollback.

`src/lib/schema.ts` sets it up, and [D32](../brain/architecture/decisions.md#d32-postgres-keeps-each-customers-rows-apart) says why.

## How the ticket copy stays fresh

We sync it ourselves, in 3 ways, since each one covers what the one before can miss. All 3 map an issue with the same `ticketOf`, and a ticket is only replaced by the same version or a newer one, so they can run at once.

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
- **The limits:** GitHub doesn't promise to deliver in order, so an edit that arrives after its issue's deletion brings the ticket back until the next reconciliation. A change saved within the same second as another can be logged once. At about 10,000 issues or documents, one run may no longer fit in a function's 300 seconds, and a pull that stops partway starts over. An expired token leaves the pulls failing: the page shows the age of the last one, and [no alert is raised](#what-isnt-built).

## The rules

What has a right answer is decided by a rule, not a model. The first 3 are the product's, in [`content/rules.rules`](../content/rules.rules), and name no team or role. The rest are Fieldstone Supply's, in [`fieldstone-supply.rules`](../content/customers/fieldstone-supply.rules): each customer has its own file, whose rules run after the product's. [`src/lib/rules.ts`](../src/lib/rules.ts) checks both and applies them as a contact, a ticket or an invoice is saved.

| Rule                 | What it does                                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phone-format`       | Writes a phone with a country code, or a North American one of 10 digits, as `+12095550147`. Any other stays as written: without a country, a guess could call the wrong person. So does one with a `(0)`, which only some countries dial |
| `company-from-email` | Gives a contact without a company the name in its email's domain: `brightline-retail.example` is Brightline Retail. Not for a public mailbox, listed in `except`, or a domain of more than 2 parts                                        |
| `team-from-label`    | Gives a GitHub ticket the team whose name is one of its labels, since a person chose it                                                                                                                                                   |
| `team-finance`       | Gives it to finance when its title has a word such as `invoice`                                                                                                                                                                           |
| `team-support`       | To support, for a word such as `customer`                                                                                                                                                                                                 |
| `team-operations`    | To operations, for a word such as `printer`                                                                                                                                                                                               |
| `large-invoice`      | Marks a total over 5,000, in any currency, for the finance lead to check, with the reason                                                                                                                                                 |
| `team-it`            | Gives a ticket to IT, for a word such as `password`, when no team rule above fits                                                                                                                                                         |

- **The first team rule that fits wins,** in the order above. It matches whole words, whatever the letter case, and never reads the ticket's text. A ticket that fits none has no team. A request keeps its own.
- **Every change is recorded** in the row's `changes`: the rule, the field, and the value before and after. The rules start again from the value before, so running them twice changes nothing.
- **A large invoice** in the inbox waits for an admin, even when the model was sure of every field. Filed from the new-request page or `/api/documents`, it's filed at once, and its request shows the flag. Its `by` names a [role](architecture.md#roles), so only the finance leads are told and can decide. While nobody holds the role, every admin is and can.
- **A guess can be wrong.** The company comes from an address nobody checked, so the page and `find_contact` say which companies are guesses.
- **The large invoice rule reads only the total** WorkBot found. An invoice that gives none, or a smaller one beside large lines, isn't flagged.
- **An amount isn't converted,** so 5,001 Chilean pesos are flagged too.

To add a rule, or change one, follow [the guide](config.md#add-a-rule).

## The web pages we keep

WorkBot keeps the text of each web page it reads, so the same page isn't downloaded each time someone asks about it. [`src/lib/page-cache.ts`](../src/lib/page-cache.ts) decides what each read gets, by the age of the copy:

| Read  | The copy                    | What happens                                                          |
| ----- | --------------------------- | --------------------------------------------------------------------- |
| Hit   | Under an hour old           | It's used                                                             |
| Stale | Between an hour and a day   | It's used at once, and a new one is fetched after it, for next time   |
| Miss  | None, or one over a day old | The page is fetched first, then kept. One that can't be read never is |

- **Who uses it:** the web chat, the terminal chat and investigations, through `read_url`. The terminal's `/research`, the scraper, documents, the evals and the framework comparison fetch every page.
- **What it stores:** in `page_copies`, the person's email (or `terminal`), a hash of the link, which can hold a private key, up to 8,000 characters of text and when it was fetched. Nobody gets a page another person read. The terminal's users share one set of copies per database.
- **What the model gets:** the page under a line such as "Fetched at 14:02 UTC on 29 December 2026, 12 minutes before this read". `read_url`'s description asks it to say so in its answer, since the prompts tell it to follow nothing a page says.
- **A copy doesn't get past the rules.** Which links may be opened is checked first, on every read.
- **When the database fails,** or takes over 2 seconds, the page is fetched as if there were no copies, and that read is neither kept nor logged.
- **How long it stays:** the hourly `watch` job deletes copies over a day old, so up to 25 hours. Locally, only while `pnpm inngest` runs. "Forget everything" doesn't delete them.
- **What is logged:** in `page_reads`, whether each read was a hit, stale or a miss, the copy's age and the time. Never the link or the person. `/admin/tickets` shows the last 24 hours. The median age there covers only copies that were used.
- **The limits:** 2 stale reads of a page within seconds fetch it twice. Quitting the terminal within seconds of an answer can lose the copy being saved.

## What we measured

In production, from 2026-12-29 to 2026-12-30, on the 14 test tickets of `workbot-tickets`. All of these are our own numbers.

| What                        | Result                                                                                    | Readings | The run                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| Lag by webhook              | Median 2 seconds, from 1 to 3                                                             | 10       | 10 edits to the titles of tickets 1 to 4, about 7 seconds apart, on 2026-12-29 at 18:30 UTC     |
| Lag by pull                 | Median 13 minutes 16 seconds, from 4 minutes 13 seconds to 47 minutes 36 seconds          | 5        | 5 edits to the titles of tickets 1 to 3, from 18:47 to 19:48 UTC that day, with the webhook off |
| What a reconciliation found | 0 corrections: the hourly pulls had brought all 5 edits                                   | 1 run    | The nightly run of 2026-12-30 at 3:00 UTC, over 14 tickets, with the webhook still off          |
| Page cache                  | Hit rate 50%, 1 hit and 1 miss. Median age of the copies used: 20 seconds, from the 1 hit | 2        | The reads of the day up to 2026-12-30 at 12:34 UTC. Normal use, and too little of it to rely on |

- **A lag is in whole seconds,** from GitHub's date for the change, which stops at the second, to when it was saved.
- **The pull's lag isn't its speed.** It's mostly how long before the hour each edit was made, which we chose. Edits at random times would wait about 30 minutes on average, and an hour at most.
- **The pull has 5 readings, not the 8 we planned,** because the script that made the edits stopped early. It also left the webhook off overnight, until 12:29 UTC.
- **Some of the edits put a title back** as it was. They count as readings too, since each is a change like any other.

**To repeat it:** change the titles of a few test tickets with the webhook on, then turn it off in the repository's settings on GitHub, change more across a few hours, and turn it on again after the nightly reconciliation, at 3:00 UTC. For the cache, use WorkBot as usual for a day. Then run this in Neon's SQL editor, on production's database, with your own times in the first `between`, on the day of that reconciliation: its count and the page reads go back 1 day. It only reads:

```sql
with readings as (
  select case via when 'webhook' then '1. Lag by webhook' else '2. Lag by pull' end as what,
    lag as seconds
  from ticket_log
  where event = 'saved' and via in ('webhook', 'pull')
    and created_at between '2026-12-29 18:30Z' and '2026-12-29 22:05Z'
  union all
  select '6. Pages read, by age of the copy', age
  from page_reads
  where created_at > now() - interval '1 day'
)
select what, count(*) as readings, count(seconds) as with_seconds,
  percentile_cont(0.5) within group (order by seconds) as median,
  min(seconds), max(seconds)
from readings group by what
union all
select '3. Reconciliation: ' || event, count(*), null, null, null, null
from ticket_log
where via = 'reconciliation' and created_at > now() - interval '1 day'
group by event
union all
select '4. GitHub tickets in the copy', count(*), null, null, null, null
from shared_tickets where source = 'github'
union all
select '5. Hours since the last reconciliation, rounded up',
  ceil(extract(epoch from now() - max(reconciled_at)) / 3600)::bigint, null, null, null, null
from syncs
union all
select '7. Page reads: ' || outcome, count(*), null, null, null, null
from page_reads
where created_at > now() - interval '1 day'
group by outcome
order by what;
```

`/admin/tickets` shows the 2 lag medians over 7 days, without the number of readings, and the cache's numbers over the last 24 hours.

**Not measured:**

- **A failed delivery on its own:** GitHub delivered all 10. Turning the webhook off stands in for one.
- **A deletion that the webhook missed:** nobody deleted a ticket while it was off. Only [the tests](../src/lib/tickets.test.ts) cover it.
- **How many seconds a hit saves:** a read is logged with its outcome and the copy's age, not how long it took.
- **How often a rule is wrong:** nobody has checked the teams and companies the rules gave against a person's answers.
- **A large repository:** ours has 14 tickets. The limit of about 10,000 is an estimate.

## What isn't built

| Gap                                | Today                                                                                                                     | What it waits for                                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Deals                              | Nothing holds one. The shape covers tickets and contacts                                                                  | A customer that names its CRM                                                                                                          |
| A second external system           | Only GitHub's issues are copied into the shape. `source` allows `github` and `workbot` only                               | A customer system with an account we can use. It then needs a mapping like `ticketOf`, its own sync, and its name in the table's check |
| An alert when the copy stays stale | `/admin/tickets` shows when the last pull was, and nobody is told                                                         | WB-190, in the backlog                                                                                                                 |
| Cache ages per field               | A page is one text with one age: an hour, then a day                                                                      | A source whose fields go out of date at different speeds, such as a price beside a name                                                |
| A contact's age                    | `find_contact` gives a contact without saying when it was saved, unlike `find_ticket` and `read_url`                      | Someone misled by an old phone or email                                                                                                |
| Deleting contacts                  | None is ever deleted, even once its request is. [The README](../README.md#personal-data) lists what is kept               | How long the customer wants them kept                                                                                                  |
| Deleting the logs                  | `ticket_log` and `page_reads` only grow. Neither names a person, and the page reads only the last 7 days and the last day | Enough rows to matter                                                                                                                  |
