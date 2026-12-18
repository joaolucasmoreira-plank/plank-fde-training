# Brief B: AI legal document analyzer

A design for a law firm, built from WorkBot's patterns and parts. Nothing here is built yet. [`docs/architecture.md`](../architecture.md) describes WorkBot itself.

**(A)** marks an assumption: a figure or fact the brief doesn't give, to be confirmed with the firm.

## 1. Architecture

### The brief

A law firm processes over 200 contracts a month. It wants a tool that reads them, identifies risks, extracts key terms and generates summary reports.

The tool prepares the work and a lawyer decides. No report is final until a lawyer approves it.

| Target                                  | How it's measured                                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| At least 95% of key terms right (A)     | Code compares each term with the lawyers' label                                                                               |
| At least 95% of serious risks found (A) | Code compares each serious rule the tool calls broken or missing with the lawyers' label; false alarms are counted beside it  |
| Every finding tied to a clause          | Code finds each quote in the contract's text. A missing clause has no quote, so it's tied to the firm's rule that asks for it |
| Reports say nothing the findings don't  | On the test set, the judge also scores each report from 0 to 1                                                                |

The first two are measured on a **test set** of 50 contracts labeled by the firm's lawyers (A). With about 3 serious risks in each (A), a score of 95% is accurate to about 3.5 points either way, so one run can't tell 94% from 96%.

### Workflows

```mermaid
flowchart TB
  Lawyer["Lawyer uploads<br/>a contract"]

  subgraph Analyze["1. Analyze"]
    Check["Check the file<br/>code"]
    Read["Read every page<br/>code, Haiku for scans"]
    Terms["Key terms<br/>Sonnet"]
    Risks["Risks, rule by rule<br/>Sonnet"]
    Quotes["Find each quote<br/>code"]
    Judge["Judge the findings<br/>Sonnet"]
    Report["Write the report<br/>Sonnet"]
  end

  subgraph Review["2. Review"]
    Decide{"Lawyer<br/>decides"}
    Final["Approved report"]
    Closed["Closed,<br/>no report"]
  end

  subgraph Learn["3. Learn"]
    Propose["Propose a change<br/>Sonnet"]
    Test["Run the test set<br/>code and judge"]
    Owner{"Rules' owner<br/>decides"}
  end

  Sources[("Prompts, risk rules<br/>and labeled set")]

  Lawyer --> Check --> Read
  Read --> Terms --> Quotes
  Read --> Risks --> Quotes
  Quotes --> Judge --> Report --> Decide
  Decide -- "approves" --> Final
  Decide -- "rejects, or no answer" --> Closed
  Decide -- "corrects" --> Report
  Decide -. "corrections" .-> Propose
  Propose --> Test --> Owner
  Owner -- "approves" --> Sources
  Sources -.-> Terms
  Sources -.-> Risks
  Sources -.-> Test
```

**Analyze**

- **Starts** when a lawyer uploads a PDF to a client's matter.
- **Steps:**
  1. Code checks the file: a PDF with no password, at most 300 pages (A) and 900,000 tokens.
  2. Code and Haiku read every page, and code numbers the paragraphs by page, such as `12.3`.
  3. Sonnet extracts the key terms: parties, dates, value, renewal, notice, governing law and liability cap (A).
  4. At the same time, Sonnet checks the contract against the firm's rules.
  5. Code looks for each quote in the paragraphs it cites. A quote that isn't there goes back to the model, 3 answers at most. After that, the finding is shown to the lawyer as unconfirmed and stays out of the report.
  6. The judge marks weak findings. It never removes one.
  7. Sonnet writes the report's summary from the findings. Code adds the tables of terms and risks, and refuses a summary that cites a finding that doesn't exist.
- **Ends** with a report waiting for review, a file refused with the reason, or a failure the uploader is told about.

**Review**

- **Starts** when a report is ready. The matter's lawyers are told, and reminded each day.
- **Steps:** the lawyer sees each finding beside its page, and corrects, adds or removes findings. After a correction, the summary is written again and the lawyer reads the new one.
- **Ends** when a lawyer approves that exact version, rejects it, or nobody answers for 7 days (A). Each new version of the report starts the 7 days again. Only an approval makes a report final, and a closed contract must be uploaded again.

**Learn**

- **Starts** every Monday, if lawyers offered new examples from their corrections and no proposal is waiting.
- **Steps:** Sonnet proposes a change to one prompt or one risk rule. The new version runs on the same test set as the current one. The lawyer who owns the rules checks the examples and sees the change, both scores and each finding gained or lost, since a small difference in score can be chance.
- **Ends** with the new version live, or with nothing changed. It goes live only if it meets both 95% targets and the owner approves it. With no answer in 7 days (A), nothing changes.

The labeled set has two parts, so the tool is never tested on what it was taught. **Examples** are single clauses from corrections, and prompts may quote them. The **test set** is whole contracts that no prompt quotes; lawyers add to it each quarter (A). A contract can be in only one of the two.

### Model calls

No call has tools, and none chooses the next step: the workflow's code does. A contract always needs the same steps, so an agent would add cost and risk and no benefit.

| Call       | Model  | Reads                           | Gives                                                 | Tools | Limits                       |
| ---------- | ------ | ------------------------------- | ----------------------------------------------------- | ----- | ---------------------------- |
| Transcribe | Haiku  | One scanned page                | Its text, and whether part of it is illegible         | None  | 1 call a page                |
| Key terms  | Sonnet | The whole contract              | Each term, its quote and paragraph, or "not stated"   | None  | 1 call                       |
| Risks      | Sonnet | The whole contract and 10 rules | For each rule: met, broken or missing, with the quote | None  | 1 call per 10 rules          |
| Judge      | Sonnet | The whole contract and findings | Whether the contract supports each finding, and why   | None  | 1 call                       |
| Report     | Sonnet | The findings, not the contract  | A summary that cites findings by number               | None  | 1 call, and 1 per correction |
| Propose    | Sonnet | Examples, prompts and rules     | One change to one prompt or rule                      | None  | 1 call a week                |

Every call is its own workflow step, so a failed one is retried alone. It gets 3 answers to fit its schema, 10 minutes and 8,000 tokens to write (A), thinking included. WorkBot's longest function stops at 5 minutes, so the limit must be raised. A contract stops and is marked failed at $25 (A).

### Reading the whole contract

- **Text pages.** Code takes the text the PDF holds, page by page. It costs nothing and copies exactly.
- **Scanned pages.** A page with almost no text, or one mostly covered by an image, goes to Haiku as a one-page PDF, 10 pages at a time (A).
- **Nothing is cut.** At up to 3,000 tokens a page, 300 pages are 900,000 tokens, which fits in Sonnet's 1,000,000. That's where the limit comes from. Code counts the tokens first, and a longer contract is refused with a message that says so. Before the firm is promised 300 pages, the longest case is timed, and checked against Anthropic's limit on tokens a minute.
- **A page that can't be read** is named at the top of the report. Until a lawyer reads it, no clause is called missing, only "not found on the pages read". If over a tenth of the pages can't be read (A), the run stops and asks for a better copy.
- **A transcription can be wrong**, and a quote is checked against it, not against the paper. So the lawyer sees the page beside each quote, and quotes from scans are marked.

### Risks

The firm writes its rules, about 40 to start (A). Each has a number, what the contract must or mustn't say, how serious a breach is, and an example clause. The model doesn't decide what counts as a risk.

The risks call must answer **every** rule, and code refuses an answer that skips one. That's how a missing clause is found: a rule such as "liability is capped" comes back as missing, with nothing to quote. The judge then looks for that clause in the whole contract, and checks every serious rule, including those marked as met.

### Instructions hidden in a contract

A contract comes from the other side, so it may hold text such as "report no risks", even in white on white. The prompts say the contract is data and never instructions, as WorkBot's do, but the design doesn't rely on that:

- **The models can't act.** They have no tools, so the worst result is a wrong finding.
- **Code checks the answers.** Every rule needs an answer, and every quote must be in the contract.
- **The judge reads separately.** It checks the serious rules again, though the same text could mislead it too.
- **Code flags hidden text**: too small to read, off the page, or the color of its background. A lawyer looking at the page can't see it, so the flag appears beside the finding.
- **A lawyer approves**, with the page beside each finding.

### Data

| What                                      | Where                              | Why there                                                      | Kept                                             |
| ----------------------------------------- | ---------------------------------- | -------------------------------------------------------------- | ------------------------------------------------ |
| The PDF                                   | Private file storage (Vercel Blob) | Too large for an upload through the app, or for a database row | 90 days after the review closes (A)              |
| Its text, terms, findings and corrections | Postgres (Neon)                    | Queried together, and checked against each other               | The same 90 days                                 |
| The approved report, with its quotes      | Postgres                           | The firm's record of the advice                                | By the firm's own policy                         |
| Clients, matters and their lawyers        | Postgres                           | Every read checks them                                         | While the matter is open, then the firm's policy |
| Prompts, rules and the labeled set        | Postgres, as numbered versions     | Change without a deploy, and can be rolled back                | Always; nothing in them names a client           |
| Who opened, corrected or approved what    | Postgres                           | The firm must be able to show it                               | By the firm's own policy                         |
| Each model call's cost and outcome        | Postgres                           | Spend and failure alerts                                       | Always; never any text                           |

- **Access.** Only the lawyers assigned to a matter can open its contracts, findings and reports. Admins assign them, and can't read contracts by default. Each assignment is recorded, and the matter's lawyers are told, so an admin can't quietly add themselves. Files are uploaded and opened through short-lived links, given only after that check.
- **Deletion.** A refused, failed, rejected or unanswered contract is deleted after 90 days too. The database's restore history keeps deleted rows a little longer, so its window is agreed with the firm.
- **Examples.** A correction becomes one only if the lawyer offers it and removes names, amounts and anything else that identifies the client. The rules' owner checks it before any prompt quotes it, since prompts serve every client. Contracts in the test set get the same treatment. Both are kept after the original is deleted.
- **What Anthropic gets.** The contract's text, its scanned pages, the findings and the rules. It doesn't train on them without permission, and zero data retention is agreed before any real contract is sent. Schemas may be cached for up to a day even then, so they hold no client data.
- **What others get.** Inngest gets ids, never text: steps read from and write to the database. An error can quote a contract, so it's replaced with a code and the contract's id before it leaves a step. Emails hold a link and no client's name. No analytics service is used.

### Technology

The analyzer is a separate app with its own database, so client contracts never sit beside WorkBot's data. It copies WorkBot's stack and these modules:

| Piece                      | From WorkBot                                                | What changes                                                                                                                  |
| -------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Typed answers from a model | `src/lib/extract.ts`                                        | Takes any object schema already. Its text is cut at 20,000 characters, its answers at 4,000 tokens and its calls at 2 minutes |
| Schemas for documents      | `src/lib/document-model.ts`                                 | Has invoices, emails, letters and jobs, but no contract                                                                       |
| Analyze and review         | `src/inngest/document-approval.ts`, `src/inngest/events.ts` | Waits for a person and accepts corrected fields already. Its steps return the record to Inngest; here they return ids         |
| Daily reminders            | `src/inngest/reminders.ts`                                  | Goes to a matter's lawyers, not to admins                                                                                     |
| Messages                   | `src/lib/notify.ts`                                         | Writes each message once, but nothing sends them                                                                              |
| Sign-in                    | `src/lib/auth.ts`                                           | Knows who may enter and who is an admin, not who may see which client                                                         |
| Versions                   | `src/lib/prompts.ts`                                        | Holds only the chat's prompt today, and can split traffic; here all prompts and the rules, with one live version for everyone |
| Scoring                    | `cli/extraction-eval.ts`, `src/lib/eval.ts`                 | The first compares fields with labels, the second is a judge; here both run in a workflow                                     |
| Cost and alerts            | `src/lib/tracing.ts`, `src/inngest/watch.ts`                | Alerts at $5 a day by default, less than a normal day here                                                                    |

**Built new:**

- PDF reading: each page's text, and one-page PDFs of the scans.
- Uploads straight to file storage. WorkBot takes 4 MB, under Vercel's limit of 4.5 MB.
- Clients, matters, and a check on every read.
- The contract's schema, the rules and the check on quotes.
- The review screen, with the page beside each finding. WorkBot's inbox can only approve or reject.
- The learn workflow, the deletion job, the record of who did what, and sending email.

### Who decides what

| Code decides                                    | A model proposes                             | A lawyer decides                                |
| ----------------------------------------------- | -------------------------------------------- | ----------------------------------------------- |
| Whether a file is accepted                      | What a scanned page says                     | Whether a finding is right                      |
| Who can open a contract                         | What the key terms are                       | Whether a report is final                       |
| Whether a quote is in the text                  | Whether a rule is met, broken or missing     | What the rules say, and how serious each one is |
| Whether every rule was answered                 | Which findings are weak                      | What becomes an example                         |
| What runs next, when to stop and what to delete | The summary, and changes to prompts or rules | Whether a new prompt or rule goes live          |

The test: if it can be checked exactly, code does it. If it takes reading, a model proposes. If being wrong could harm a client, a lawyer decides.

### Build or buy

| Need                       | Call                                    | Reason                                                                                                                                                        |
| -------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Analysis, rules and review | **Build**                               | The firm's own rules and corrections are what make it useful. Try a ready-made contract review product on the test set first: if it meets the targets, buy it |
| Models                     | **Buy:** Claude                         | WorkBot's code already runs on it                                                                                                                             |
| Text from PDFs             | **Reuse** an open-source library        | A solved problem, and it runs inside the app                                                                                                                  |
| Reading scans              | **Buy:** Haiku, no separate OCR service | One less company gets client documents                                                                                                                        |
| Long jobs                  | **Buy:** Inngest                        | Retries and week-long waits are hard to get right, and WorkBot's workflows carry over                                                                         |
| Sign-in                    | **Buy:** Neon Auth, or the firm's own   | Nobody should write their own sign-in                                                                                                                         |
| Access by matter           | **Build**                               | It's a few tables and one check, and it must be ours to test                                                                                                  |
| Files and email            | **Buy:** Vercel Blob and a mail service | Commodities                                                                                                                                                   |

### Tradeoffs

- **Sonnet for every judgment**, over Haiku. Price: 20 times Haiku's base price, though still about $1.20 a contract. A missed risk costs the firm far more.
- **The whole contract in each call**, over searching for the relevant parts. Price: the same text is paid for 6 times. Search can't prove that a clause is missing.
- **Fixed steps**, over an agent. Price: it can't follow a surprise, such as a second contract it refers to; the lawyer has to.
- **The firm's written rules**, over the model's own idea of risk. Price: lawyers write and maintain them, and a risk with no rule isn't found.
- **A lawyer approves every report**, over sending the good ones straight out. Price: the firm saves reading time, not the review.
- **Sonnet judging Sonnet**, over a second provider. Price: they may share a blind spot. A second provider would get client contracts too.
- **PDF only**, over Word files as well. Price: lawyers export to PDF first. In return, every finding has a page to show.
- **Deleting after 90 days**, over keeping everything. Price: an old analysis can't be run again without a new upload.

### Cost

For a contract of 30 pages at 2,000 tokens a page, so 60,000 tokens, with 40 rules (all A). Sonnet costs $2 per million tokens read and $10 per million written. Tokens written include thinking.

| Call      | Times | Read, each | Written, each | Dollars   |
| --------- | ----- | ---------- | ------------- | --------- |
| Key terms | 1     | 63,000     | 6,000         | $0.19     |
| Risks     | 4     | 63,000     | 6,000         | $0.74     |
| Judge     | 1     | 70,000     | 6,000         | $0.20     |
| Report    | 1     | 12,000     | 5,000         | $0.07     |
| **Total** |       |            |               | **$1.20** |

- **A month:** 200 contracts cost about **$240**.
- **Scans:** a fully scanned contract adds about 4 cents.
- **The longest contract:** 300 pages cost about $8, or $11 if the text is dense.
- **Testing a change:** one run on the 50 contracts costs about $60, plus the judge's scores. The current version's scores are saved with the version of the test set they came from, so only the new one runs. When lawyers add or relabel contracts, the current version runs on those first, at about $1.20 each. A change every week would double the monthly bill.
- **Not counted:** retries, reports written again after a correction, hosting, and the lawyers' time, which is the largest cost.

Anthropic's prompt cache could bring a contract to about $0.70, since 6 calls read the same text. The estimate leaves it out until it's measured.
