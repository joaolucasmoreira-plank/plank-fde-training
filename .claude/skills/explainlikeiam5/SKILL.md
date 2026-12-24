---
name: explainlikeiam5
description: Explains WorkBot features, tickets or code in the plain "explain like I'm five" style, and keeps docs/explain-like-five.md up to date with one entry per finished ticket. Use when the user asks for a simple or ELI5 explanation, or runs /explainlikeiam5 [topic or WB-N].
argument-hint: "[topic, WB-N or nothing]"
---

# Explain like I'm five

Arguments: `$ARGUMENTS`: a topic, a ticket (`WB-N`), or nothing.

- **A topic or a question:** answer it in the style below, in the chat. Change no files.
- **A ticket (`WB-N`):** write or update that ticket's entry in `docs/explain-like-five.md`
  (see "The file"), then show the entry in the chat. A ticket whose PR isn't merged yet
  gets the short "Not built yet" entry; a merged one gets its full entry, moved out of
  "Not built yet".
- **Nothing:** bring the file up to date. Every ticket that is Done in Linear should have
  an entry, and the "Not built yet" section should hold only open tickets. If more than
  10 entries are missing, say how many and ask which to write first. Add, move or fix
  entries, then say what changed.

Read tickets with the Linear MCP server: team **WorkBotJoaoMoreira** (key `WB`), project
**FDE Course**. In the file, name an entry by the ticket's **title**, never its id.

## The style

The reader is smart, but new to the project and its jargon. Explain what the feature does
for the people who use WorkBot, not how the code works.

- **One picture per feature.** Start with the ticket title in bold, then a simple everyday
  picture in brackets: `**Tools (giving it hands).**`, `**Research Chain (doing
homework).**`. The picture is a short noun phrase a child would get: a phone, a
  rulebook, a filing cabinet, a sticky note.
- **Two to five short sentences** after it. Say what you can now do, and why it matters.
  Use everyday words; when a real name matters (a command, a page address, a model name),
  give it in backticks and say what it is in the same sentence.
- **Concrete over abstract.** Prefer real numbers and examples ("up to 8 rounds", "at
  most 2 questions", "files up to 4 MB") to words like "robust", "seamless" or
  "efficient".
- **Steps as a numbered list** only when the feature really works in steps, each step a
  bold word and one sentence.
- **Be honest about what isn't done:** not merged, not built, or a part left for later.
- No ids, no file-by-file detail, no test counts, no emoji.

Example:

> **Voice line (a phone call with WorkBot).** You can open `/voice`, a page in the app, and
> say what you need out loud instead of filling in a form. WorkBot asks at most 2 short
> questions, then files the request for you and says which team has it. If you don't have a
> microphone, you can type instead.

## The file

`docs/explain-like-five.md` holds one entry per ticket, in the style above. Create it, with a
title and one sentence saying what it is, if it doesn't exist yet.

- Entries go under a section that groups related work (`## Requests`, `## The chat`,
  `## The knowledge base`, …), in the order the tickets were built. Add a new section only when a
  ticket starts a new area.
- A ticket that is not finished yet goes under `## Not built yet`, as one or two
  sentences about what it will do. When it is finished, move it to its section and write
  the full entry.
- A ticket built inside another one gets
  its own entry, and says what it was built with.
- Write only what the ticket's acceptance criteria, its PR and the code show. Read them
  first; `gh pr list --state all --search "WB-N in:title"` finds the PR, whose title starts
  with the ticket's id. Never invent a feature or a number.
- Keep the rest of the file as it is.
- Edit only this file, and don't commit it: the user approves every commit.
