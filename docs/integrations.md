# Integrations

How WorkBot will reach each of the customer's systems, decided on Day 27 before any code. **The connection to GitHub's MCP server and the sync are built**: [`src/lib/mcp.ts`](../src/lib/mcp.ts) connects to any MCP server, [`src/lib/github.ts`](../src/lib/github.ts) to GitHub's, and [`src/lib/tickets.ts`](../src/lib/tickets.ts) copies the tickets, which `/admin/tickets` shows. The filing and the chat's search are still a plan. The choice of GitHub's MCP server for tickets is D20 in [the decisions](../brain/architecture/decisions.md).

Two words, used the same way throughout:

- A **request** is WorkBot's own record, in our database.
- A **ticket** is an issue in the customer's ticketing system. For now that is GitHub Issues, in the private repository `workbot-tickets`. This repository is public, so a customer's tickets can't live here.

## The routes

| System         | Route                                                   | What it needs                                                                                | Result                                                                                                            |
| -------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Ticketing      | GitHub's MCP server, and our own sync                   | A GitHub account, and a fine-grained token that reaches the issues of `workbot-tickets` only | The connection and the paging are [measured](#what-we-measured). The filing will be, by the ticket that builds it |
| Calendar       | Composio's Google Calendar tools. Not connected         | A Composio account and API key, and each person's sign-in with Google                        | From the docs                                                                                                     |
| Email and chat | Composio's Gmail, Outlook or Slack tools. Not connected | A Composio account and API key, and a sign-in for the account that sends                     | From the docs                                                                                                     |

- **Calendar:** we opened no calendar account, so the [reminders](../src/inngest/reminders.ts) from Day 18 keep their own schedule, every day at 9:00 UTC.
- **Email and chat:** messages stay in [the outbox](../src/lib/notify.ts), which nothing sends from.
- **Why Composio for these two:** Composio [runs the OAuth app](https://docs.composio.dev/toolkits/managed-auth.md) for Google Calendar, Gmail, Outlook and Slack, so we'd register none, and it keeps each person's calendar sign-in. It's the likely route, not a decision.

## The options, from their docs

Read on 2026-12-28. We installed neither Composio nor Nango.

|               | GitHub's MCP server                                                                                                                                                                      | Composio                                                                                                                     | Nango                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Sign-in**   | [A token, or OAuth](https://github.com/github/github-mcp-server/blob/main/docs/policies-and-governance.md) through an app we register                                                    | [Each person connects an account](https://docs.composio.dev/docs/authentication.md). Composio keeps and refreshes the tokens | [Nango's OAuth app, our own, or a GitHub App](https://nango.dev/docs/api-integrations/github.md)                                   |
| **Tools**     | GitHub's only. [Headers](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md#optional-headers) narrow them to issues, or to reading                              | [More than 2,000 apps](https://composio.dev/pricing), GitHub included                                                        | [Ready-made GitHub tools](https://nango.dev/docs/api-integrations/github.md), issues included                                      |
| **Sync**      | None. It [lists issues](https://github.com/github/github-mcp-server#tools), up to 100 a page, from a date                                                                                | None that we found in [its docs](https://docs.composio.dev/llms.txt)                                                         | [Yes](https://nango.dev/docs/guides/syncs/overview.md), into Nango's cache, which our app then reads. It has one for GitHub issues |
| **Free plan** | No price or limit named in [the README](https://github.com/github/github-mcp-server) or [the server's page](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md) | [10,000 tool calls a month, 5 connections](https://composio.dev/pricing), no card                                            | [10 connections, 10,000 tool calls and 10 compute hours of sync a month](https://nango.dev/pricing)                                |

**Why GitHub's:** we need one system, and GitHub already serves its tools. Composio and Nango earn their place when there are many systems, or when each person signs in with their own account. For one system with one token, each would be another service between us and GitHub that can fail and that holds our access.

## The flow

```mermaid
flowchart LR
  Person["Person"]
  Chat["Web chat"]
  Write["file_ticket,<br/>comment_on_ticket"]
  Filings[("filings<br/>one row per key")]
  Confirm{"Person confirms<br/>the preview?"}
  GitHub["GitHub Issues<br/>through GitHub's MCP server"]
  Sync["sync-tickets<br/>every hour"]
  Tickets[("tickets<br/>our copy")]
  Find["find_ticket"]
  Stop["Nothing is sent"]

  Person --> Chat
  Chat --> Write
  Write == "WRITE: the preview,<br/>with a new key" ==> Filings
  Filings -- "shows the preview" --> Confirm
  Confirm -- "no" --> Stop
  Confirm == "WRITE: issue_write,<br/>add_issue_comment" ==> GitHub
  GitHub -- "list_issues, 100 a page" --> Sync
  Sync == "WRITE: new and changed tickets" ==> Tickets
  Chat --> Find
  Tickets -- "reads" --> Find
```

Thick arrows marked WRITE change something. Every other arrow reads or passes control. Only one write leaves WorkBot: the one to GitHub, after the person confirms.

- **The preview comes first.** The tool saves exactly what it would send, whole, with a new key and the person's email, and shows it. It shows plain text, not rendered Markdown, which would hide a comment or an image's address. The confirmation sends back only the key. The server then checks that the same person is confirming, and sends what it saved. So neither the model nor the browser can change it after the person has read it.
- **Code holds the write, not the prompt.** The chat reads web pages, and a malicious one could tell the model to file something. Confirmations also get a limit per person, like [the app's other limits](architecture.md#reliability).
- **A key is sent once.** GitHub's tools take no key of their own. The row in `filings` says whether its preview is waiting, being sent, filed or failed, so a second click sends nothing. After a clear refusal from GitHub, such as an expired token, the person can try again.
- **`find_ticket` reads our copy, never GitHub.** Searching stays quick, and works while GitHub is down. A ticket can take up to an hour to show, unless an admin presses Sync now.
- **Everyone signed in can find and comment on every ticket**, as they can already read every request. Nothing that some of them mustn't see belongs in `workbot-tickets`.
- **A ticket's text is untrusted**, like a web page's: whoever wrote it could have hidden instructions for the model in it. They can't file anything without a confirmation. But the chat's replies can link anywhere today, so a link could carry a ticket's words out when someone clicks it. Limit the chat's links, as [a request's report](architecture.md#what-delegation-costs) already does, before `find_ticket` ships.

## What we measured

On 2026-12-28, from a laptop, against the real server with 5 sample tickets:

| What                                  | Result                                       |
| ------------------------------------- | -------------------------------------------- |
| Tools with no headers                 | 47                                           |
| Tools with `X-MCP-Toolsets: issues`   | 11: 6 that read and 5 that write             |
| Tools with `X-MCP-Readonly: true` too | 6, which is what WorkBot connects with today |
| Time to connect                       | Median 416 ms of 10 runs, 776 ms at most     |
| Time to list the 6 tools              | Median 223 ms, 246 ms at most                |
| Time to read a page of 5 issues       | Median 910 ms, 1,032 ms at most              |

- **`since` compares the date of the last change.** An issue edited after it was created came back for a time between the two, and the unedited ones didn't. `orderBy: UPDATED_AT` with `direction: ASC` gives the oldest change first.
- **The answer is one text part that holds JSON**, with no structured content, so whoever reads it must parse and check it.
- **A page's cursor holds the date and id of its last issue**, not a page number. So a ticket that changes between 2 pages makes the sync skip nothing: when we assigned one after reading its page, every other ticket still came, and the changed one came again at the end.
- **Empty fields are left out.** An issue with no labels has no `labels`. Labels and assignees are lists of names, and no answer carries the issue's link, so we build it from the repository and the number.
- **GitHub opens a session for each connection.** The client ends it on closing, which took 217 ms in one run.
- **A bad token fails on connecting**, with a 401 and "unauthorized: token authentication failed". A repository that doesn't exist connects, and then the tool answers with an error.

## Who syncs

**We do**, with an Inngest function, [`sync-tickets`](../src/inngest/sync-tickets.ts), every hour, and with the Sync now button at `/admin/tickets`. It asks GitHub for the issues changed since 5 minutes before the newest change in our copy, 100 a page and oldest change first, and saves each page in `tickets`. So a run that stops partway starts again from the last change saved. Two pulls can run at once, since a ticket is only replaced by the same version or a newer one. Its connection can only read, set by the `X-MCP-Readonly` header.

- **Why not Nango:** it would run the schedule and keep a cache, but we'd still copy that cache into Postgres. We already run Inngest and Postgres.
- **Why every hour:** the course's reference is every 15 minutes, but each sync wakes the database on Neon, which then stays up for at least 5 minutes. We estimate that every 15 minutes would take the scheduled jobs from about 15 to 61 of the free plan's 100 compute hours a month. On the hour, `watch` has already woken it, so the sync adds almost nothing. On a paid plan, a shorter wait is a change to one line.
- **Why 5 minutes before:** GitHub's dates stop at the second. A ticket edited twice in one second, while a pull runs, can leave the first edit in our copy under the second one's date. The next pull reads those minutes again and corrects it, unless the pull took longer than that.
- **The limits:** asking for what changed never shows what was deleted, so a deleted issue stays in our copy. An expired token leaves the copy stale: the page shows its age, and no alert is raised.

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

## What the docs didn't settle

- **How often we may call the server.** We found no limit for it.
- **Whether Nango's free plan asks for a card.** Its pricing page doesn't say.
- **What to do when GitHub's answer is lost.** The issue may or may not exist by then, so sending it again could file it twice. Whoever builds the filing has to decide.
