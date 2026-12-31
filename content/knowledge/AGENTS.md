# Knowledge base

The company's knowledge base: 52 Markdown documents that WorkBot searches to answer questions. `src/lib/knowledge.ts` is the only code that reads this folder, and it keeps the search index of it in the database's `chunks` table. `pnpm test` validates every document and fails, naming the file, if one is wrong, so `pnpm check` and CI fail too. The build reads only the policies section, but the web chat's route and the `/knowledge` pages ship the whole folder, since they read it at runtime. The folder holds this `CLAUDE.md` and the 5 section folders below, nothing else, so keep any other notes out of it.

## Sections

Each document lives in `content/knowledge/<section>/<slug>.md`, in one of 5 sections:

| Section    | What it holds                                                                        | Shape                                            |
| ---------- | ------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `policies` | The rules the company runs on. Shown at `/policies` and `/policies/<slug>`.          | The rule that matters most, then its limits.     |
| `manuals`  | How to do one task from start to finish, such as filing an expense claim.            | Numbered steps under each heading.               |
| `it`       | Devices, accounts, access and security: what IT provides and what you must do.       | Rules and steps, with who to contact.            |
| `faq`      | The questions people ask most about one topic, each answered in a few sentences.     | Every heading is a question, such as "Can I…?".  |
| `people`   | Leave, benefits, growth, conduct and the other things People Operations looks after. | What you get, how to ask for it, and the limits. |

Only the `policies` section shows on the public site, at `/policies`, and `src/lib/policies.ts` is a thin view of it. Signed-in people see all 5 sections at `/knowledge`, a table per section, and each document at `/knowledge/<section>/<slug>`. Models read the knowledge base through the tools in `src/lib/knowledge-tools.ts` (`find`, `ls`, `cat`, `grep`). They read all 5 sections for anyone with an access level, in the web chat too, and only `faq` and `policies` (`publicSections` in the customer's file) for a call that names none, so never put anything there that the public mustn't read. `pnpm chat`, `/investigate` and `/reply` see all 5 sections; `/research` still reads only the policies. A new policy also needs its slug in `src/lib/policy-slugs.ts`, in alphabetical order: Proxy uses that list to answer an unknown `/policies/<slug>` with 404, and the build fails if the list and the files disagree.

## One document per file

- The file name, without `.md`, is the document's slug: lowercase words joined by hyphens, nothing else. A slug is unique across all 5 sections, because answers cite a document by its slug alone, as `[remote-work]`.
- Renaming a policy changes its URL. Update its slug in `src/lib/policy-slugs.ts` too.

## Front matter

Every file starts with front matter: flat `key: value` lines between two `---` lines, each `---` on a line of its own. Exactly these four keys, each once, and no others:

| Key       | What it holds                                                        | Rules                                                                     |
| --------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `title`   | The document's name, shown as its heading and in lists.              | 1 to 80 characters. Unique across all sections. Sentence case.            |
| `owner`   | The team that keeps the document up to date.                         | One of `Engineering`, `Finance`, `IT`, `Operations`, `People`, `Support`. |
| `updated` | When the document last changed in substance.                         | A date as `YYYY-MM-DD`.                                                   |
| `summary` | One sentence saying what the document covers, shown under its title. | 1 to 200 characters.                                                      |

Values are plain text. Quotes are only needed around a value that starts or ends with spaces; quotes that wrap the whole value are removed. There is no nesting, no lists and no comments. To add an owner, add it to `owners` in `src/lib/knowledge-layout.ts`.

```md
---
title: Remote work
owner: Operations
updated: 2026-04-02
summary: Who can work remotely, the hours we share, and the equipment we provide.
---
```

## Headings stand on their own

Search returns a document one `##` section at a time: the heading and the text under it, without the rest of the document. So each heading must say what its section is about even when read alone, as if it were the title of a short page.

- Name the subject in the heading: "Refunds support agents can approve", not "What agents can approve"; "Booking hotels for business travel", not "Hotels".
- At least 3 words, and no other heading in the knowledge base has the same text. `pnpm test` fails on a shorter or repeated heading, which is how "Details", "Exceptions" or "Who it applies to" get caught.
- Write the section so it can be read alone too: name the thing ("the refund", "your laptop") rather than "it" or "this" pointing back to an earlier section.

## Writing a document

The body is Markdown below the front matter:

1. **An opening paragraph, with no heading**, saying in one or two sentences what the document is for and what matters most.
2. **2 to 5 `##` sections**, each one topic a reader looks for.
3. **About 200 words in all.** Link to another document by name rather than repeating it, and never contradict it: a manual or FAQ about refunds gives the same limits as the refunds policy.

Write for an employee in a hurry:

- Short sentences in plain words, speaking to the reader as "you" and of the company as "we".
- Concrete rules: numbers, deadlines, amounts and who to contact ("within 30 days", "up to $500 a year", "tell People Operations"), never "reasonable" or "as appropriate" alone.
- Lists for steps and for sets of items; paragraphs for everything else.

### Fictional content only

Everything here is made up, and stays free of anything a leak could expose:

- No names of people. Point to a team, a role or a channel instead: "the support lead", "People Operations", "#it-help".
- No email addresses, phone numbers, street addresses or personal details of any kind.
- No passwords, keys, tokens, internal URLs or anything that looks like one, even as an example.

What renders on the policy pages: `##` and `###` headings (a `#` heading shows as `##`, since the title is the page's only `h1`), paragraphs, bulleted and numbered lists, bold, and links. Raw HTML is dropped, not rendered. Tables and images aren't styled, so leave them out.

## Checking a document

1. `pnpm test`: validates every document, its slug, title and headings, and the number of documents in each section.
2. `pnpm knowledge:index`: writes the documents you changed to the search index, one chunk for the opening and one per `##` section, and leaves the rest alone. Only this command writes edits and embeddings: a search writes only the documents missing from the index, and without embeddings.
3. For a policy, `pnpm dev`, then open `/policies` to see it in the list, sorted by title, and `/policies/<slug>` to read it.
