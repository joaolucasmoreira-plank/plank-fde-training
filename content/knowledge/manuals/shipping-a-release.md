---
title: Shipping a release
owner: Engineering
updated: 2026-10-20
summary: The steps to get a release reviewed, ship it in the allowed window, and roll it back if it goes wrong.
---

We ship releases on weekdays before 15:00, never on Fridays, after review and passing CI. Every release has a rollback plan before it goes out.

## Preparing a release for production

1. Get the change reviewed and approved by another engineer.
2. Make sure CI passes on the exact version you'll ship.
3. Write the rollback plan: how to undo the release and who will do it.
4. Note any database or configuration change, and whether it can be undone.

## Release windows for production

1. Ship Monday to Thursday, before 15:00.
2. Never ship on a Friday, a weekend or a public holiday.
3. Stay online for at least an hour after shipping, to watch for problems.

## Rolling back a bad release

1. If the release breaks something for customers, roll back first and investigate after.
2. Follow the rollback plan you wrote before shipping.
3. If customers are affected, post in #incidents with what you see and the severity you think it is.
4. After a SEV1 or SEV2, the incident lead writes a blameless postmortem within 5 working days.
