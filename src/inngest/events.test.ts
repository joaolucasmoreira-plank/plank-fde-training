import { describe, expect, it } from "vitest";

import {
  documentReceived,
  documentReviewed,
  remindersRequested,
} from "./events";

const itemId = "6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";

describe("documentReceived", () => {
  it("is named document/received", () => {
    expect(documentReceived.name).toBe("document/received");
  });

  it("accepts a stored document's id and name", async () => {
    await expect(
      documentReceived.create({ itemId, name: "invoice.pdf" }).validate(),
    ).resolves.not.toThrow();
  });

  it.each([
    ["an id that isn't a UUID", { itemId: "42", name: "invoice.pdf" }],
    ["a blank name", { itemId, name: "  " }],
    ["no name", { itemId }],
  ])("refuses %s", async (_, data) => {
    await expect(
      // @ts-expect-error: the payloads are malformed on purpose.
      documentReceived.create(data).validate(),
    ).rejects.toThrow();
  });
});

describe("documentReviewed", () => {
  it("is named document/reviewed", () => {
    expect(documentReviewed.name).toBe("document/reviewed");
  });

  it("accepts a decision with the corrected fields", async () => {
    await expect(
      documentReviewed
        .create({
          itemId,
          decision: "approve",
          corrections: { total: 120.5, dueDate: "2026-12-31", vendor: null },
        })
        .validate(),
    ).resolves.not.toThrow();
  });

  it("accepts a rejection with no corrections", async () => {
    await expect(
      documentReviewed
        .create({ itemId, decision: "reject", corrections: {} })
        .validate(),
    ).resolves.not.toThrow();
  });

  it.each([
    ["an unknown decision", { itemId, decision: "maybe", corrections: {} }],
    ["no corrections", { itemId, decision: "approve" }],
    [
      "corrections that aren't by field",
      { itemId, decision: "approve", corrections: [1] },
    ],
    [
      "an id that isn't a UUID",
      { itemId: "x", decision: "approve", corrections: {} },
    ],
  ])("refuses %s", async (_, data) => {
    await expect(
      // @ts-expect-error: the payloads are malformed on purpose.
      documentReviewed.create(data).validate(),
    ).rejects.toThrow();
  });
});

describe("remindersRequested", () => {
  it("is named reminders/requested", () => {
    expect(remindersRequested.name).toBe("reminders/requested");
  });

  it("accepts an empty payload", async () => {
    await expect(
      remindersRequested.create({}).validate(),
    ).resolves.not.toThrow();
  });

  it("refuses a payload with fields", async () => {
    await expect(
      // @ts-expect-error: the payload is malformed on purpose.
      remindersRequested.create({ when: "now" }).validate(),
    ).rejects.toThrow();
  });
});
