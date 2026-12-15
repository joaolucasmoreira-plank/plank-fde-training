---
title: Incident response
owner: Operations
updated: 2026-09-15
summary: How we declare, run and close an incident that affects customers or our systems.
---

An incident is anything that stops customers from using the product, puts data at risk, or stops a team from working. Anyone can declare one; it's better to declare and stand down than to wait.

## Incident severity levels

- **SEV1:** the product is down, or customer data may be exposed. All hands, around the clock.
- **SEV2:** a major feature is broken for many customers. Worked on during and after hours.
- **SEV3:** a minor feature is broken, or there's a workaround. Fixed in working hours.

## Declaring an incident

1. Post in the incidents channel with what you see and the severity you think it is.
2. The on-call engineer becomes the incident lead and confirms the severity.
3. The lead opens an incident document and posts status updates every 30 minutes for SEV1 and every hour for SEV2.

## Talking to customers during an incident

Only Support posts on the status page or emails customers, using what the incident lead confirms. Don't share causes or timelines before they're confirmed.

## Closing an incident

The lead closes the incident once the fix is confirmed. For SEV1 and SEV2, the lead writes a blameless review within 5 business days, with the timeline, the cause and the follow-up work, each with an owner.
