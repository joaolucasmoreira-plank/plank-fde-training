# Company policies

Each `.md` file in this folder is one company policy, shown in the list at `/policies` and on its own page at `/policies/<slug>`. `src/lib/policies.ts` is the only code that reads this folder. It validates every file and fails `pnpm test` and the build if one is wrong, naming the file. It reads every `.md` file here except this `CLAUDE.md`, so keep any other notes out of the folder.

## One policy per file

- The file name, without `.md`, is the policy's slug and its URL: `remote-work.md` is `/policies/remote-work`. Use lowercase words joined by hyphens, nothing else.
- Add the slug to `src/lib/policy-slugs.ts` in the same change, in alphabetical order. Proxy uses that list to answer an unknown slug with 404, and the build fails if the list and the files disagree.
- Renaming a file changes its URL. Update its slug in `src/lib/policy-slugs.ts` too.

## Front matter

Every file starts with front matter: flat `key: value` lines between two `---` lines, each `---` on a line of its own. Exactly these four keys, each once, and no others:

| Key       | What it holds                                                                  | Rules                                                                     |
| --------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `title`   | The policy's name, shown as the page heading and in the list.                  | 1 to 80 characters. No two policies share a title. Sentence case.         |
| `owner`   | The team that keeps the policy up to date.                                     | One of `Engineering`, `Finance`, `IT`, `Operations`, `People`, `Support`. |
| `updated` | When the policy last changed in substance.                                     | A date as `YYYY-MM-DD`.                                                   |
| `summary` | One sentence saying what the policy covers, shown under its title in the list. | 1 to 200 characters.                                                      |

Values are plain text. Quotes are only needed around a value that starts or ends with spaces; quotes that wrap the whole value are removed. There is no nesting, no lists and no comments. To add an owner, add it to `policyOwners` in `src/lib/policies.ts`.

```md
---
title: Remote work
owner: Operations
updated: 2026-04-02
summary: Who can work remotely, the hours we share, and the equipment we provide.
---
```

## Writing a policy

The body is Markdown below the front matter, and it can't be empty. Follow the shape of the existing policies:

1. **An opening paragraph, with no heading**, saying in one or two sentences what the policy is for and the rule that matters most.
2. **Three or four `##` sections**, each one topic a reader looks for: who it applies to, what to do, the limits, the exceptions. Name them for that topic ("Working from abroad"), not generically ("Details").
3. **About 200 words in all.** Link to another policy rather than repeating it.

Write for an employee in a hurry:

- Short sentences in plain words, speaking to the reader as "you" and of the company as "we".
- Concrete rules: numbers, deadlines, amounts and who to contact ("within 30 days", "up to $500 a year", "tell People Operations"), never "reasonable" or "as appropriate" alone.
- Lists for steps and for sets of items; paragraphs for everything else.

What renders: `##` and `###` headings (a `#` heading shows as `##`, since the title is the page's only `h1`), paragraphs, bulleted and numbered lists, bold, and links. Raw HTML is dropped, not rendered. Tables and images aren't styled, so leave them out.

## Checking a policy

1. `pnpm test`: validates every file and checks there is one policy per slug in `src/lib/policy-slugs.ts`.
2. `pnpm dev`, then open `/policies` to see it in the list, sorted by title, and `/policies/<slug>` to read it.
