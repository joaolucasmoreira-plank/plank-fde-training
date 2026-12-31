import type { User } from "@/lib/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { asOwner } from "@/lib/test-database";
import { discard, listInbox, receive, updateItem } from "@/lib/inbox";
import { giveRole } from "@/lib/roles";
import { maxUploadBytes } from "@/lib/upload";

import { reviewDocument, runReminders, uploadDocuments } from "./inbox-actions";

vi.mock("@/lib/inbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inbox")>();
  return { ...actual, discard: vi.fn(actual.discard) };
});

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

const send = vi.hoisted(() =>
  vi.fn<(events: unknown) => Promise<{ ids: string[] }>>(async () => ({
    ids: [],
  })),
);
vi.mock("@/inngest/client", () => ({ inngest: { send } }));

// Signed in as Ada, an admin, unless a test says otherwise; src/lib/auth.test.ts
// tests the check.
const requireAdmin = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    admin: true,
  })),
);
vi.mock("@/lib/auth", () => ({ requireAdmin }));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: {
      ...actual.config,
      adminEmails: ["ada@example.com", "grace@example.com"],
    },
  };
});

/** What requireAdmin does for a signed-in person who isn't an admin. */
const notAnAdmin = () =>
  requireAdmin.mockImplementationOnce(async () => {
    throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  });

beforeEach(async () => {
  await asOwner("truncate inbox, roles");
  send.mockClear();
  refresh.mockClear();
  requireAdmin.mockClear();
});

const pdf = (name: string, size = 100) =>
  new File([new Uint8Array(size).fill(37)], name, { type: "application/pdf" });

function upload(...files: (File | string)[]) {
  const form = new FormData();
  for (const file of files) form.append("documents", file);
  return uploadDocuments({}, form);
}

/** The events of the one send so far. */
const sent = () => {
  expect(send).toHaveBeenCalledOnce();
  return send.mock.calls[0][0];
};

describe("uploadDocuments", () => {
  it("keeps each file in the inbox and starts a run for each, in one send", async () => {
    const png = new File([new Uint8Array(50)], "scan.png", {
      type: "image/png",
    });

    expect(await upload(pdf("a.pdf"), pdf("b.pdf"), png)).toEqual({});

    const items = await listInbox();
    expect(
      items.map((item) => [item.name, item.status, item.uploader]),
    ).toEqual([
      ["scan.png", "received", "ada@example.com"],
      ["b.pdf", "received", "ada@example.com"],
      ["a.pdf", "received", "ada@example.com"],
    ]);
    expect(sent()).toEqual(
      [...items].reverse().map((item) =>
        expect.objectContaining({
          name: "document/received",
          data: { itemId: item.id, name: item.name },
        }),
      ),
    );
    expect(requireAdmin).toHaveBeenCalledWith("/admin/inbox");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("takes 10 files at once", async () => {
    const files = Array.from({ length: 10 }, (_, i) => pdf(`${i}.pdf`));

    expect(await upload(...files)).toEqual({});

    expect(await listInbox()).toHaveLength(10);
    expect(sent()).toHaveLength(10);
  });

  it.each([
    ["no file", [], "Choose the documents to upload."],
    [
      "11 files",
      Array.from({ length: 11 }, (_, i) => pdf(`${i}.pdf`)),
      "Choose at most 10 documents at a time.",
    ],
    [
      "a text file",
      [pdf("a.pdf"), new File(["hello"], "notes.txt", { type: "text/plain" })],
      "Choose PDFs, or PNG, JPEG or WebP images.",
    ],
    ["an empty file", [pdf("a.pdf", 0)], "Choose the documents to upload."],
    ["a field that isn't a file", ["a.pdf"], "Choose the documents to upload."],
    [
      "a batch over 4 MB",
      [pdf("a.pdf", maxUploadBytes / 2), pdf("b.pdf", maxUploadBytes / 2 + 1)],
      "These files come to over 4 MB. Upload fewer at a time.",
    ],
  ])("refuses %s, storing and sending nothing", async (_, files, error) => {
    expect(await upload(...files)).toEqual({ error });

    expect(await listInbox()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("discards the files when the engine can't be told about them", async () => {
    send.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});

    expect(await upload(pdf("a.pdf"), pdf("b.pdf"))).toEqual({
      error: "WorkBot couldn't start reading these documents. Try again.",
    });

    expect(send).toHaveBeenCalledOnce();
    expect(await listInbox()).toEqual([]);
  });

  it("still answers when the cleanup fails too, and logs the ids left behind", async () => {
    send.mockRejectedValueOnce(new Error("connect failed for secret-a.pdf"));
    vi.mocked(discard).mockRejectedValueOnce(
      new Error("delete failed for secret-b.pdf"),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await upload(pdf("secret-a.pdf"), pdf("secret-b.pdf"))).toEqual({
      error: "WorkBot couldn't start reading these documents. Try again.",
    });

    const ids = (await listInbox()).map(({ id }) => id);
    expect(ids).toHaveLength(2);
    const logged = JSON.stringify(log.mock.calls);
    for (const id of ids) expect(logged).toContain(id);
    expect(logged).not.toContain("secret-");
    log.mockRestore();
  });

  it("needs an admin before it stores or sends anything", async () => {
    notAnAdmin();

    await expect(upload(pdf("a.pdf"))).rejects.toThrow("404");

    expect(await listInbox()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

/** An item in the inbox, in `status`. */
async function item(status: "awaiting_review" | "extracted") {
  const { id } = await receive({
    name: "a.pdf",
    uploader: "ana@example.com",
    mediaType: "application/pdf",
    data: new Uint8Array([37]),
  });
  await updateItem(id, { status });
  return id;
}

function review(id: string, decision: string) {
  const form = new FormData();
  form.set("id", id);
  form.set("decision", decision);
  return reviewDocument({}, form);
}

describe("reviewDocument", () => {
  it.each(["approve", "reject"])(
    "sends the decision to %s for a document waiting for one",
    async (decision) => {
      const id = await item("awaiting_review");

      expect(await review(id, decision)).toEqual({});

      expect(sent()).toEqual(
        expect.objectContaining({
          name: "document/reviewed",
          data: { itemId: id, decision, corrections: {} },
        }),
      );
      expect(refresh).toHaveBeenCalledOnce();
    },
  );

  it.each([
    [
      "an id that isn't a UUID",
      () => "nope",
      "approve",
      "That isn't a decision WorkBot takes.",
    ],
    [
      "a decision other than approve or reject",
      null,
      "maybe",
      "That isn't a decision WorkBot takes.",
    ],
    [
      "an unknown item",
      () => "00000000-0000-4000-8000-000000000000",
      "approve",
      "This document isn't waiting for a review.",
    ],
    [
      "an item that isn't waiting for a review",
      null,
      "approve",
      "This document isn't waiting for a review.",
    ],
  ])(
    "refuses %s without sending anything",
    async (_, idOf, decision, error) => {
      const id = idOf
        ? idOf()
        : await item(decision === "maybe" ? "awaiting_review" : "extracted");

      expect(await review(id, decision)).toEqual({ error });

      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(["approve", "reject"])(
    "takes a decision to %s a large invoice only from a finance lead",
    async (decision) => {
      const id = await item("awaiting_review");
      await updateItem(id, { kind: "invoice", data: { total: 9000 } });
      await giveRole("grace@example.com", "finance-lead", "ada@example.com");

      expect(await review(id, decision)).toEqual({
        error: "Only the finance lead can decide on this document.",
      });
      expect(send).not.toHaveBeenCalled();

      await giveRole("ada@example.com", "finance-lead", "ada@example.com");
      expect(await review(id, decision)).toEqual({});
      expect(send).toHaveBeenCalledOnce();
    },
  );

  it("takes any admin's decision on a large invoice while nobody is the finance lead", async () => {
    const id = await item("awaiting_review");
    await updateItem(id, { kind: "invoice", data: { total: 9000 } });

    expect(await review(id, "approve")).toEqual({});
  });

  it("needs an admin before it reads or sends anything", async () => {
    const id = await item("awaiting_review");
    notAnAdmin();

    await expect(review(id, "approve")).rejects.toThrow("404");

    expect(send).not.toHaveBeenCalled();
  });
});

describe("runReminders", () => {
  it("starts the reminders", async () => {
    expect(await runReminders()).toEqual({});

    expect(sent()).toEqual(
      expect.objectContaining({ name: "reminders/requested", data: {} }),
    );
  });

  it("says so when the engine can't be told", async () => {
    send.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});

    expect(await runReminders()).toEqual({
      error: "WorkBot couldn't start the reminders. Try again.",
    });
  });

  it("needs an admin before it sends anything", async () => {
    notAnAdmin();

    await expect(runReminders()).rejects.toThrow("404");

    expect(send).not.toHaveBeenCalled();
  });
});
