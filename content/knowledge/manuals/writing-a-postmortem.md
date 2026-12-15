---
title: Writing a postmortem
owner: Engineering
updated: 2026-10-05
summary: How the incident lead writes and shares a blameless postmortem after a SEV1 or SEV2 incident.
---

Every SEV1 and SEV2 incident gets a blameless postmortem within 5 working days of closing. A postmortem looks for what let the problem happen, never for someone to blame.

## When a postmortem is required

- Every SEV1 and SEV2 incident, written by the incident lead.
- A SEV3 when the lead or the team asks for one.
- The 5 working days start when the incident closes.

## Drafting the postmortem document

1. Start from the incident document and its timeline.
2. Write a short summary: what broke, for how long and who it affected.
3. Lay out the timeline, from the first sign to the confirmed fix.
4. Explain the cause, and what made it hard to spot or fix.
5. List the follow-up work, each item with an owner and a due date.
6. Write about systems and decisions, not people. Leave out who made a mistake.

## Reviewing and sharing a postmortem

1. Ask the engineers who worked on the incident to check the timeline and the cause.
2. Share the finished postmortem in #incidents.
3. Track the follow-up work like any other work until each item is done.
4. Never share a postmortem with customers directly; Support decides what customers hear, using what the incident lead confirms.
