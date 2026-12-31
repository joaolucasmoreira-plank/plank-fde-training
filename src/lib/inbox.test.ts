import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { createRequest, deleteRequest } from "@/lib/requests/store";

import {
  discard,
  fileOf,
  getItem,
  listInbox,
  receive,
  updateItem,
  waitingSince,
} from "./inbox";
import { maxUploadBytes } from "./upload";

const bytes = new TextEncoder().encode("%PDF-1.7 Invoice");
const upload = (name = "acme-INV-4471.pdf") =>
  receive({
    name,
    uploader: "ana@example.com",
    mediaType: "application/pdf",
    data: bytes,
  });

beforeEach(async () => {
  await asOwner("truncate requests, inbox cascade");
});

describe("receive", () => {
  it("keeps the file's bytes and starts the item as received", async () => {
    const item = await upload("  acme\0.pdf  ");

    expect(item).toMatchObject({
      name: "acme.pdf",
      uploader: "ana@example.com",
      mediaType: "application/pdf",
      status: "received",
      kind: null,
      data: null,
      requestId: null,
    });
    expect(await fileOf(item.id)).toEqual({
      kind: "file",
      data: bytes,
      mediaType: "application/pdf",
    });
  });

  it.each([
    ["an empty file", { data: new Uint8Array() }],
    ["a file over the limit", { data: new Uint8Array(maxUploadBytes + 1) }],
    ["a type WorkBot doesn't read", { mediaType: "text/html" }],
    ["a blank name", { name: " \0 " }],
    ["an uploader that isn't an email", { uploader: "ana" }],
  ])("refuses %s", async (_, change) => {
    await expect(
      receive({
        name: "a.pdf",
        uploader: "ana@example.com",
        mediaType: "application/pdf",
        data: bytes,
        ...change,
      } as Parameters<typeof receive>[0]),
    ).rejects.toThrow();
    expect(await listInbox()).toEqual([]);
  });
});

describe("updateItem", () => {
  it("writes a step's outcome, JSON included, and leaves the rest", async () => {
    const { id } = await upload();

    const item = await updateItem(id, {
      status: "extracted",
      kind: "invoice",
      data: { vendor: "Acme", note: 'it\'s "quoted"' },
      confidence: { vendor: 0.9 },
      review: ["total"],
    });

    expect(item).toMatchObject({
      status: "extracted",
      kind: "invoice",
      data: { vendor: "Acme", note: 'it\'s "quoted"' },
      confidence: { vendor: 0.9 },
      review: ["total"],
      name: "acme-INV-4471.pdf",
    });
    expect(await getItem(id)).toEqual(item);
  });

  it("saves NULs and unpaired surrogates out of a record, keeping emoji and accents", async () => {
    const { id } = await upload();

    const item = await updateItem(id, {
      data: {
        vendor: "Ac\0me \ud83d é 😀",
        lines: [{ "de\0sc": "a\ude00b" }],
      },
      confidence: { "ven\0dor": 0.9 },
      review: ["to\0tal"],
    });

    expect(item).toMatchObject({
      data: { vendor: "Acme  é 😀", lines: [{ desc: "ab" }] },
      confidence: { vendor: 0.9 },
      review: ["total"],
    });
    expect(await getItem(id)).toEqual(item);
  });

  it("refuses a status outside the list and an item that doesn't exist", async () => {
    const { id } = await upload();

    await expect(updateItem(id, { status: "done" as never })).rejects.toThrow();
    await expect(
      updateItem("00000000-0000-4000-8000-000000000000", { status: "failed" }),
    ).rejects.toThrow("No inbox item");
    await expect(updateItem("nope", { status: "failed" })).rejects.toThrow(
      "No inbox item",
    );
  });

  it("keeps the item when its request is deleted, without the link", async () => {
    const { id } = await upload();
    const request = await createRequest({
      title: "Pay Acme",
      details: "Invoice INV-4471.",
    });
    await updateItem(id, { status: "stored", requestId: request.id });

    await deleteRequest(request.id);

    expect(await getItem(id)).toMatchObject({
      status: "stored",
      requestId: null,
    });
  });
});

describe("reading the inbox", () => {
  it("answers undefined, or throws for the file, for an unknown id", async () => {
    expect(await getItem("nope")).toBeUndefined();
    expect(
      await getItem("00000000-0000-4000-8000-000000000000"),
    ).toBeUndefined();
    await expect(fileOf("nope")).rejects.toThrow("No inbox item nope.");
  });

  it("lists the items newest first", async () => {
    const first = await upload("first.pdf");
    const second = await upload("second.pdf");

    expect((await listInbox()).map((item) => item.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect((await listInbox(1)).map((item) => item.id)).toEqual([second.id]);
  });

  it("keeps every item waiting for a review past the limit", async () => {
    const waiting = await upload("waiting.pdf");
    await updateItem(waiting.id, { status: "awaiting_review" });
    await upload("old.pdf");
    const newest = await upload("newest.pdf");

    expect((await listInbox(1)).map((item) => item.id)).toEqual([
      newest.id,
      waiting.id,
    ]);
  });

  it("finds the items waiting for a reviewer since before a time, oldest first", async () => {
    const old = await upload("old.pdf");
    const older = await upload("older.pdf");
    const fresh = await upload("fresh.pdf");
    const filed = await upload("filed.pdf");
    for (const { id } of [old, older, fresh]) {
      await updateItem(id, { status: "awaiting_review" });
    }
    await query(
      `update inbox set updated_at = now() - interval '4 days' where id = $1`,
      [old.id],
    );
    await query(
      `update inbox set updated_at = now() - interval '5 days' where id = $1`,
      [older.id],
    );
    await query(
      `update inbox set status = 'stored', updated_at = now() - interval '9 days' where id = $1`,
      [filed.id],
    );

    const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    expect((await waitingSince(cutoff)).map((item) => item.name)).toEqual([
      "older.pdf",
      "old.pdf",
    ]);
    expect((await waitingSince(cutoff, 1)).map((item) => item.name)).toEqual([
      "older.pdf",
    ]);
  });
});

describe("discard", () => {
  it("deletes the items with these ids and leaves the rest", async () => {
    const kept = await upload("kept.pdf");
    const gone = await upload("gone.pdf");
    const alsoGone = await upload("also-gone.pdf");

    await discard([gone.id, alsoGone.id]);
    await discard([]);

    expect((await listInbox()).map((item) => item.id)).toEqual([kept.id]);
  });
});
