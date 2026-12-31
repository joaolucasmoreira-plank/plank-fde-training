# Integrations

How WorkBot reaches each of the customer's systems, what each ticketing route costs, and how to choose the next one. The choice for tickets is D20 in [the decisions](../brain/architecture/decisions.md). [The data layer](data-layer.md) has what happens to the data once it arrives: its shape, the sync, the rules and the web pages we keep.

Two words, used the same way throughout:

- A **request** is WorkBot's own record, in our database.
- A **ticket** is an issue in the customer's ticketing system. For now that is GitHub Issues, in the private repository `workbot-tickets`. This repository is public, so a customer's tickets can't live here. Since Day 28 a request is also saved as a ticket, in [one shape](data-layer.md#one-shape) with GitHub's.

## What is built

Ticketing, on Day 27. [`src/lib/mcp.ts`](../src/lib/mcp.ts) connects to any MCP server, and [`src/lib/github.ts`](../src/lib/github.ts) to GitHub's. [`src/lib/tickets.ts`](../src/lib/tickets.ts) keeps a copy of the tickets in Postgres, [in 3 ways](data-layer.md#how-the-ticket-copy-stays-fresh), and `/admin/tickets` shows it. [`src/lib/ticket-tools.ts`](../src/lib/ticket-tools.ts) holds the tools. The 2 that find are for admins, in the terminal chat and the web chat. The 2 that write are in the terminal chat and, as drafts a person sends, in the admin assistant ([`src/lib/ticket-drafts.ts`](../src/lib/ticket-drafts.ts)).

| Tool                | What it does                                      | Writes?        | What makes it safe to repeat                                     |
| ------------------- | ------------------------------------------------- | -------------- | ---------------------------------------------------------------- |
| `find_ticket`       | Searches our copy and WorkBot's requests by words | No             | It only reads                                                    |
| `find_contact`      | Searches the people and companies we've met       | No             | It only reads                                                    |
| `file_ticket`       | Files a ticket, after a person says yes           | Yes, to GitHub | One write per key. After a lost answer, it looks on GitHub first |
| `comment_on_ticket` | Comments on a ticket, after a person's yes        | Yes, to GitHub | The same, with keys of its own                                   |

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
  Chat["Terminal chat or<br/>admin assistant"]
  Write["file_ticket,<br/>comment_on_ticket"]
  Confirm{"Person agrees<br/>to the whole text?"}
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
- **In the admin assistant, the tools only save a draft.** The page shows the same whole text, as plain text, with Send and Cancel. Send gives the server the draft's id, never the text, so a changed request can't change what is sent. Only the admin who asked can send it, within a day, and each admin can send 10 every 10 minutes. Asking again with the same key replaces the draft. The model isn't told what the person pressed. `/chat` has neither tool, and nor does a service.
- **The person or the model names each write with a key**, such as `REQ-88`. GitHub's tools take none, so we keep a row per key in `filings`. A repeated key gets the first ticket's link, whatever the new text says. A ticket and a comment may share a key.
- **Each write is signed.** Its last line is `Filed by WorkBot (REQ-88).` or `Commented by WorkBot (REQ-88).`, so anyone can find it on GitHub.
- **When GitHub's answer is lost, the next try looks before it writes.** The key is taken only once the connection is open, so a failed connection doesn't use it up. Any failure after that leaves the key as unknown, even an error from GitHub, since the write may have worked. The next try reads the issues changed since then, or the ticket's comments, for the signature as the last line. It records what it finds, and writes only when there's nothing. A call that never came back counts as unknown after 5 minutes. If the look fails, nothing is written.
- **`find_ticket` reads our copy, never GitHub.** Searching stays quick, and works while GitHub is down. It says which source each ticket is from, and how old GitHub's copy is, since a ticket the webhook misses can take an hour to show.
- **A ticket's text is untrusted**, like a web page's: whoever wrote it could have hidden instructions for the model in it. So `find_ticket` gives the id, source, title, state, team and link, and never the text or the original record, and `find_contact` never the original. A title, and a contact's name, are still someone else's words.

**The limits:**

- Keys live in one database. A laptop and production don't share them, so each could file under the same key.
- Someone who edits a ticket's last line before the look hides it, and someone who copies the signature as their own last line is taken for WorkBot. Both matter only after a lost answer.
- The assistant reads web pages, so one could talk it into preparing a bad draft. It can't send it, but a person who presses Send without reading could.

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

## Setting up the webhook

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

## Who a ticket is filed as

GitHub shows the account of the token that wrote. An admin can connect their own, so the tickets and comments they have WorkBot write are filed **as them**. Without one, they're filed as **the app's token's account**, and GitHub can't tell who asked. The hourly pull and the nightly check always use the app's.

**To connect one:**

1. On GitHub, [make a fine-grained token](https://github.com/settings/personal-access-tokens/new) for only the ticketing repository, with the Issues permission set to Read and write. The GitHub account must have access to that repository. Someone who is only an outside collaborator of an organization can't make one that reaches it: [GitHub gives them classic tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens), which WorkBot refuses, since they can't be limited to one repository.
2. Paste it at `/settings`, under Connections, or run `pnpm users connect <email>`, which asks for it. WorkBot reads the repository's tickets with it, and saves it only if that works. It can't check that the token may write without writing, so one that only reads fails at its first ticket.

**Where it's used:** in the assistant at `/admin/assistant`, and in `pnpm chat --as <email>`, from the database that chat reads. A token connected on production isn't in a laptop's database.

**When it stops working,** because it expired, was ended on GitHub or can't be opened, the write fails and says to connect it again. WorkBot never uses the app's token in its place. With no token connected, it does use the app's, and without either it sends nothing and says so.

**To end it:** Disconnect at `/settings`, Revoke at `/admin/users`, or `pnpm users disconnect <email>`. Removing someone, or lowering their level from admin, deletes it too. This deletes WorkBot's copy: end the token itself on GitHub.

GitHub [doesn't recommend personal tokens for production automation](https://github.com/github/github-mcp-server/blob/main/docs/policies-and-governance.md), so for a real customer we would register a GitHub App and have each person sign in through it.

### The key that seals the tokens

`SECRETS_KEY` encrypts each token before it's saved, with AES-256-GCM, bound to its customer and person, so a changed or copied row doesn't open. The key is only in the environment, never in the database. Without it nobody can connect a token, and the rest works as before.

- **To make one:** `openssl rand -base64 32`. Add it to `.env.local`, and on Vercel for Production and Preview, each with a key of its own, so a preview, whose database starts as a copy of production's, can't open production's tokens. Deploy again.
- **To change it:** put the old key in `SECRETS_KEYS_PREVIOUS` and the new one in `SECRETS_KEY`, everywhere that uses the database, and deploy. The old one still opens the saved tokens. Then run `pnpm users reseal` with both keys and that database's `DATABASE_URL`, once for each `CUSTOMER` in it. When it says every token moved, remove `SECRETS_KEYS_PREVIOUS`.
- **If it's lost:** the saved tokens can't be opened. Set a new one, and each admin connects theirs again.
- **What it doesn't stop:** someone with both the key and the database can open every token, and so can whoever runs the app or the terminal with them.

## Where the settings go

- **The repository's name** varies by customer, so it is `ticketRepository` in [`content/customers/fieldstone-supply.json`](../content/customers/fieldstone-supply.json). A customer without one has no ticketing system.
- **The app's token** is a secret, and that file reaches the browser. So the token goes in the environment, read by [`src/lib/config.ts`](../src/lib/config.ts).

## Turning it off, or removing it

- **Off:** unset `GITHUB_MCP_TOKEN` and `GITHUB_WEBHOOK_SECRET`, deploy again, and delete the webhook on GitHub. `/admin/tickets` still lists the requests, and says that no ticketing system is connected. `sync-tickets` still maps the requests and contacts, and applies the rules, every hour, and `reconcile-tickets` does nothing. A terminal without the token keeps `find_ticket` and `find_contact`, which don't need GitHub, and files and comments only with a token [its person connected](#who-a-ticket-is-filed-as). The rows already copied stay in the database, and `find_ticket` still finds them, saying that they may be out of date. With the token back, the sync continues from the last change.
- **Only the webhook off:** delete it in the repository's settings on GitHub, or unset `GITHUB_WEBHOOK_SECRET` and deploy again, and the route answers 503. The hourly pull and the nightly check go on.
- **Rolled back to a version from before Day 28:** first approve or reject the documents waiting in the inbox, since that version fails to file one read by this one. `/admin/tickets` is empty until the next sync.
- **Removed:** revert the code and the schema. The schema never drops a table, so `shared_tickets`, `contacts`, `syncs`, `ticket_log` and `filings` stay in production until someone drops them by hand, and so does the trigger on `requests`. Without `filings`, WorkBot forgets which keys it used. The tickets themselves stay in GitHub.

## Out of scope

- **A CRM through Composio:** the customer has named none, and we've no Composio account.
- **Reminders in a calendar:** we opened no calendar account.
- **Each person signing in to GitHub from WorkBot:** it needs an app registered with GitHub. For now [an admin pastes a token](#who-a-ticket-is-filed-as).

## What the docs didn't settle

- **What GitHub's MCP server costs**, now or later.
- **Whether Nango's free plan asks for a card.** Its pricing page doesn't say.
