# Add a customer, a rule or an entity

Most changes for a customer need no code. This page says where each one goes and how to make it.

| To                                                           | Go to                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------- |
| Know whether a change is configuration, generated or code    | [What goes where](#what-goes-where)                     |
| Know which value wins when 2 places set it                   | [The levels](#the-levels)                               |
| Serve another company                                        | [Add a customer](#add-a-customer)                       |
| Clean contacts, sort tickets or have a large invoice checked | [Add a rule](#add-a-rule)                               |
| Keep a new kind of record, such as vendors                   | [Add an entity](#add-an-entity)                         |
| Look up how a rule is written                                | [The language of the rules](#the-language-of-the-rules) |
| Know what a change costs                                     | [The numbers](#the-numbers)                             |
| Know what can't be done yet                                  | [What isn't built](#what-isnt-built)                    |

## What goes where

| It is             | When                                                                   | Where                                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Configuration** | Customers differ in it, or someone who doesn't write code decides it   | `content/customers/<id>.json` and `<id>.rules`, `content/defaults.json`, `content/rules.rules`. The web chat's prompt is at `/admin/prompts` |
| **Generated**     | It's the same code each time, with other names                         | The files `pnpm generate` writes from `content/entities`. Edit the description, never those files                                            |
| **Code**          | It's how WorkBot behaves, the same for every customer and every entity | `src`, `cli` and `mcp`                                                                                                                       |

Never write a customer's name, team or limit in code. [D31](../brain/architecture/decisions.md#d31-configuration-for-values-generated-code-for-shapes-code-for-behavior) says why the lines are drawn here.

Secrets and what belongs to one deployment, such as `DATABASE_URL`, are environment variables: `.env.example` lists them.

## The levels

A setting is decided in this order, and the last one that names it wins:

1. **The product's defaults,** `content/defaults.json`: each task's models, and how long a web page counts as fresh and is kept, and how many days data is kept.
2. **The customer,** `settings` in its file. It replaces one task's models, one age or one period, and leaves the rest.
3. **The deployment,** the `ROUTES` variable, for models only. Its model goes first for its task, with the others behind it.

`resolve` in [`src/lib/settings.ts`](../src/lib/settings.ts) holds that order. An unknown name in any of them fails the build.

The rules work differently: the product's run first, then the customer's, and none replaces another.

## Add a customer

A deployment serves one customer, named by `CUSTOMER` as the app is built.

1. Copy `content/customers/harbor-dental.json` to `content/customers/<id>.json` and change what it says. The `<id>` is lowercase words joined by hyphens, such as `harbor-dental`, of at most 43 characters.
2. Write its rules in `content/customers/<id>.rules`, as in [Add a rule](#add-a-rule). For none, leave the file empty, but it has to exist.
3. Build it, which checks both files, and try it on an empty database that goes away when it stops:

   ```
   CUSTOMER=<id> pnpm build && DATABASE_URL=memory:// pnpm start
   ```

   Its name for the assistant is on the home page, at http://localhost:3000, or another port with `PORT=3055` before `pnpm start`, which ignores `CUSTOMER`, since the build carries it.

   To sign in, build with the Neon Auth settings and start it on a database you can fill, not `memory://`: run `CUSTOMER=<id> pnpm users add <email> admin "<name>"` on it first. Without those settings, pages such as Requests are built as signed out, and always send you to sign in, even if you add the settings later.

   A wrong file fails the build. Look for "is wrong" in the output, which says the file and the problem, several times over: `content/customers/<id>.json is wrong. filing.invoice: There is no team "finance".` Warnings about "Dynamic filesystem access" are harmless.

4. Run `pnpm check` and merge. The check builds the customer in `CUSTOMER`, Fieldstone Supply when it's unset, so for a new one it finds only a typo in the rules or the wrong formatting. A wrong setting, team or role shows in step 3. It also replaces your build with that one, so repeat step 3 before you start the app again.
5. To put it online, give it a deployment of its own, set up as [the README](../README.md#set-it-up-once) says, with `CUSTOMER=<id>`. Give it its own database, Neon Auth, and Inngest account or environment, with its own keys. If 2 customers do share a database, [each reads only its own rows](data-layer.md#each-customers-rows). Each has its own list of who may sign in. Nothing keeps them apart in the rest, so one's jobs would reach the other.

What its file holds. Everything is required, unless it says otherwise:

| Setting            | What it is                                                                                                                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `company`          | Its `name`, and a `description` that follows the name in a sentence: "a dental practice that treats patients by appointment"                                                                                                                                                                |
| `assistant`        | What the assistant is called on every page and in every prompt                                                                                                                                                                                                                              |
| `teams`            | Each with an `id` in letters `a` to `z` only, the `label` people see, what it `files`, for the models to choose by, and whether it `helpsEmployees`, as at least one must. The chat sends people only to those                                                                              |
| `roles`            | What an admin can be made responsible for: an `id` such as `finance-lead`, and a `name` that follows "the". `[]` for none. A role does something only when [a review rule](#the-kinds-of-rule) names it                                                                                     |
| `defaultTeam`      | The team that gets what fits no other                                                                                                                                                                                                                                                       |
| `alertTeam`        | The team told when model calls fail or cost too much                                                                                                                                                                                                                                        |
| `exampleMatter`    | An example for the chat's prompt: a `matter`, such as "Insurance claims", and the `team` it goes to, which must help employees                                                                                                                                                              |
| `filing`           | The team for each kind of document: `invoice`, `complaintEmail`, `questionEmail`, `otherEmail`, `letter` and `job`                                                                                                                                                                          |
| `publicSections`   | The knowledge base's sections a tool reads for a caller with no access level, at least one of `policies`, `manuals`, `it`, `faq` and `people`. It doesn't limit the web chat: anyone signed in can read every document, there and at `/knowledge`. The page at `/policies` is always public |
| `ticketRepository` | Optional. The GitHub repository that holds its tickets, as `<owner>/<repository>`. [Integrations](integrations.md) says how to connect it                                                                                                                                                   |
| `settings`         | Optional. What it changes in `content/defaults.json`, in the same shape: [its models and page ages](#models-and-page-ages), and [how long data is kept](#how-long-data-is-kept)                                                                                                             |

### Models and page ages

- **`routes`** gives a task its whole list of models, tried in order: `anthropic/small`, `anthropic/large`, `google/small` or `google/large`. The tasks are the ones in `content/defaults.json`, and [Model routing](routing.md#the-routes) says what each does. Leave Google out for a real customer's data: on its free tier, Google may use what it's sent.
- **`webPages`** has 2 ages in hours. Under `freshHours`, a kept page is used as it is. From then until `keptHours`, it's used while a new one is fetched, and after that it's dropped. To keep pages for 6 hours, set `keptHours` to 6.

### How long data is kept

**`retention`** has 3 periods, in whole days. Every night at 4:00 UTC, [`delete-old-data`](../src/inngest/delete-old-data.ts) deletes what is older, for good.

| Setting      | What is deleted                                                                                                               | Default |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------- |
| `traceDays`  | The traces of model calls                                                                                                     | 90      |
| `logDays`    | The logs of page reads and ticket arrivals. At least 7, since `/admin/tickets` shows the last 7 days                          | 30      |
| `uploadDays` | An uploaded document's file, counted from the end of its run. Without a request, the fields read from it and its error go too | 30      |

A customer can only shorten them, as in `"settings": { "retention": { "traceDays": 30 } }`. A longer period fails the build: to keep something longer for everyone, change the default. After a shorter one is deployed, the next night deletes everything past it.

### Change a customer

Edit its files, build it as in step 3 above, and merge. A new wording reaches the prompts in the code at once, but a database that has a version of the web chat's prompt keeps its text: add a version at `/admin/prompts`. When the wording is part of a prompt, also raise that prompt's version in the code, so `/admin/traces` compares the two. Don't remove or rename a team that still has requests: their pages fail, and after a rename the database doesn't open.

## Add a rule

A rule cleans a contact, gives a GitHub ticket a team, or has a person check an invoice. It works without a model, as each one is saved. [The rules we have](data-layer.md#the-rules) are in the data layer's page.

To change or remove one, edit it where it is, then go on from step 3.

1. Choose the file: `content/rules.rules` for every customer, or `content/customers/<id>.rules` for one. A rule that names a team or a role goes in the customer's, since the product's file runs for every customer, and the build of one without that team fails.
2. Copy the example that does the same thing from [the kinds of rule](#the-kinds-of-rule), or [have a model write it](#have-a-model-write-it). A title is matched on whole words, so list each form, such as `"parcel", "parcels"`. Give it a name no other rule has, and say why it's there in a comment, after `#`.
3. Put it where it should be tried: of the team rules, the first that fits a ticket wins, and so does the first review rule that fits an invoice. With 2 limits on a total, put the higher one first.
4. For one of the product's rules or Fieldstone Supply's, add its row to [the table](data-layer.md#the-rules), in the same order. A test fails when the two differ.
5. Run `pnpm check`. It reads the product's rules and those of the customer in `CUSTOMER`, so for another customer's, also run `CUSTOMER=<id> pnpm build`. After changing the product's, build every customer.
6. Merge. Once it's deployed, new records follow the rule at once, and saved tickets and contacts within the hour, or with Sync now at `/admin/tickets`. An invoice already filed isn't flagged again.

A new kind of action is code, in [`src/lib/rules.ts`](../src/lib/rules.ts), and grammar, in [`src/lib/rule-language.ts`](../src/lib/rule-language.ts) and [below](#the-grammar).

### Have a model write it

```
CUSTOMER=<id> pnpm rule "Send tickets about access, accounts, passwords or laptops to IT"
```

It writes for Fieldstone Supply when `CUSTOMER` is unset, needs `ANTHROPIC_API_KEY` in `.env.local`, and costs about a cent.

1. **It proposes.** A model gets [the language](#the-language-of-the-rules), what a rule can read, the customer's teams and roles, and the current rules. It gets no ticket, contact or invoice. It writes one rule, which is checked as the files are. A wrong one goes back once with the error, and a second wrong one is refused. A sentence no rule can express is refused too, with the reason.
2. **It tries the rule,** after the current ones, on up to 100 of the latest records in `DATABASE_URL`'s database: GitHub's tickets, contacts from documents, or invoices already filed. It lists what would change, before and after, and saves nothing.
3. **You decide.** A yes typed in the terminal adds the rule at the end of the customer's file. Any other answer adds nothing. `--approve` is that yes given in advance, for someone who will read the change in a pull request.

Then go on from step 3 above. The dry run only knows the records in that database, often a developer's own, so a rule that changes nothing there can still change something live. [D28](../brain/architecture/decisions.md#d28-a-model-proposes-a-rule-and-a-person-approves-it) says why a person decides.

## Add an entity

An entity is a kind of record WorkBot keeps, such as vendors. Every customer gets every entity, and its records can be added and listed, not edited or deleted.

1. Write `content/entities/<name>.json`, as below.
2. Run `pnpm generate`. It prints each file it writes.
3. Add its table to [the security page's list](security.md#data), with what it holds and how long it's kept, then run `pnpm format`. `pnpm test` fails without it. The table is called by the `plural`, with `_` for each hyphen.
4. Run `pnpm check`, and commit the description with the generated files.

The table is made the next time the database opens. [Entities](entities.md) says how to change one, and what is generated.

```json
{
  "name": "location",
  "plural": "locations",
  "label": "Locations",
  "access": "admin",
  "fields": [
    { "name": "name", "label": "Name", "type": "text", "required": true },
    {
      "name": "kind",
      "label": "Kind",
      "type": "choice",
      "options": ["Warehouse", "Office", "Store"],
      "default": "Warehouse"
    }
  ]
}
```

| Setting  | What it is                                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`   | One record, in lowercase words joined by hyphens. The file has the same name, and the button says "Add location"                                       |
| `plural` | Several. It names the table and the addresses                                                                                                          |
| `label`  | The page's title and its link                                                                                                                          |
| `access` | `admin`: at `/admin/<plural>` and `/api/admin/<plural>`, for admins. `user`: at `/<plural>` and `/api/<plural>`, where viewers read and agents add too |
| `fields` | In the order of the form and the table, at least one of them required                                                                                  |

Every field has a `name` in camelCase, a `label` and a `type`, and can be `required`:

| Type     | What it takes                                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `text`   | Up to `maxLength` characters: 200 when it isn't given, or 2,000 with `multiline`, which gives it several lines and the form's full width |
| `email`  | An email address                                                                                                                         |
| `phone`  | 7 to 15 digits, with spaces, `-`, `.`, `/` and brackets between them, and a `+` only at the start. It's saved as typed                   |
| `choice` | One of `options`, which are saved as they're written. `default` is what an empty one gets, so a required one can't have it               |

A description is refused, with its file and the problem, when it breaks one of these rules or takes a name that WorkBot or Postgres already uses. No two fields can share a label, and none can be labeled "Added", the table's last column.

## The language of the rules

The rules are in a small language of our own.

### The kinds of rule

Every rule has a name, what it's on and what to do. Some also have a condition.

Write a phone in the international format:

```rules
rule phone-format
  on contact phone
  do format-phone
```

Name a contact's company after the domain of its email. `except`, which can be left out, lists the domains that name no company:

```rules
rule company-from-email
  on contact company
  do name-from-email except "gmail.com", "outlook.com"
```

Give a ticket the team that one of its labels names:

```rules
rule team-from-label
  on ticket team
  do take-label
```

Give it a team when its title has one of the words, each in lowercase:

```rules
rule team-finance
  on ticket team
  when title has "invoice", "refund"
  do set finance
```

Have a person check an invoice whose total is over a limit, and say why. `by` names the role that checks it. Without it, any admin does:

```rules
rule large-invoice
  on invoice total
  when over 5000
  do review by finance-lead because "Over 5,000, so the finance lead should check it."
```

### The grammar

In BNF: `::=` defines a name, `|` separates choices, and what is in double quotes is written as it is. `""` is nothing, and `<any>` is any character.

```bnf
<file>     ::= "" | <rule> <file>
<rule>     ::= "rule" <name> "on" <body>
<body>     ::= "contact" "phone" "do" "format-phone"
             | "contact" "company" "do" "name-from-email" <except>
             | "ticket" "team" "do" "take-label"
             | "ticket" "team" "when" "title" "has" <texts> "do" "set" <name>
             | "invoice" "total" "when" "over" <number> "do" "review" <by> "because" <text>
<except>   ::= "" | "except" <texts>
<by>       ::= "" | "by" <name>
<texts>    ::= <text> | <text> "," <texts>

<name>     ::= <letters> | <letters> "-" <name>
<letters>  ::= <letter> | <letter> <letters>
<letter>   ::= "a" | "b" | ... | "z"
<number>   ::= <digits> | <digits> "." <digit> | <digits> "." <digit> <digit>
<digits>   ::= <digit> | <digit> <digits>
<digit>    ::= "0" | "1" | ... | "9"
<text>     ::= '"' <chars> '"'
<chars>    ::= "" | <char> <chars>
<char>     ::= '\"' | '\\' | <any>
```

What BNF can't say:

- **Spaces:** they separate words, and so do line breaks and comments, as many as you like. There are none inside a name or a number.
- **Comments:** `#` starts one, outside quotes, and it ends with the line. Printing rules drops them.
- **Keywords:** the words in double quotes above can't be names. A longer name can contain one, such as `team-from-label`. So a team or a role called `review` can't be named in a rule.
- **Numbers:** a limit is an amount of money, so it has 2 decimals at most, and no thousands separator.
- **Quoted text:** `\"` is a quote and `\\` a backslash. Any other backslash stays as written, so `"\d"` is `\d`. The text can't go past the end of its line, or have a quote without a backslash.
- **An empty file** means no rules.

### When a file is wrong

The build fails, and so does every program that reads the rules, with the file and the place:

- **A typo** stops the reading there: `content/rules.rules is wrong. Line 6, column 6: expected "format-phone".`
- **A wrong name or value** is reported where its rule starts, all of them at once: `content/customers/fieldstone-supply.rules is wrong. Line 4, column 1: There is no team "legal".` So is a repeated rule, a word that isn't one lowercase word, a domain that isn't one and an empty reason.

[D27](../brain/architecture/decisions.md#d27-the-rules-have-a-language-of-their-own) says why the rules have a language, and why Ohm reads it.

## The numbers

Counted on 2026-12-30:

| To add                                      | You write                                                              | Files that change                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A customer                                  | 2 files                                                                | 2                                                                                 |
| A rule                                      | 1 file, and a row in the docs for the product's or Fieldstone Supply's | 1 or 2                                                                            |
| An entity                                   | 1 file, and a row on the security page                                 | 8: the description, 4 of its own, 2 that list every entity, and the security page |
| A field on an entity                        | 1 file                                                                 | 2, or 3 when it's required                                                        |
| A field on a request, which isn't an entity | [20 files](architecture.md#the-counts)                                 | 20, or 12 for plain text                                                          |

A customer whose documents need other folders or owners takes [4 files of code more](architecture.md#the-counts).

`pnpm check`, measured on 2026-12-30: 80 s on a quiet laptop with an empty cache, 0.2 s with nothing changed. In CI, 171 s with an empty cache, and 230 s with only the site's tasks restored. [The checks](checks.md#the-times) has every run.

## What isn't built

| Gap                                     | Today                                                                                                            | What it waits for                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Each customer's own documents           | Every customer answers from the same 52 sample documents, so an answer can name a team the customer lacks        | WB-192, in the backlog                                                                   |
| Editing or deleting an entity's records | They can be added and listed                                                                                     | Someone who needs to correct one                                                         |
| Choosing a customer's entities          | Every customer gets every entity                                                                                 | A customer who shouldn't have one                                                        |
| Settings per person                     | The levels stop at the deployment                                                                                | Someone who asks for one                                                                 |
| A shared-code layout                    | The app is at the root and the site in `site/`. It would be `apps/` for both and `packages/` for what they share | The 2 apps sharing code. [The checks](checks.md#when-the-apps-share-code) has the layout |
