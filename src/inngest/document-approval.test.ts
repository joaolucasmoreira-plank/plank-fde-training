import { InngestTestEngine, mockCtx } from "@inngest/test";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import type { Invoice } from "@/lib/document-model";
import { listDocuments, saveDocument, toRequest } from "@/lib/documents";
import { getItem, receive, updateItem } from "@/lib/inbox";
import { listNotifications, notify } from "@/lib/notify";
import { listRequests } from "@/lib/requests/store";
import { giveRole } from "@/lib/roles";

import { documentApproval, markFailed } from "./document-approval";

// The steps run for real against the embedded database. Only the model's
// steps, classify and extract, are mocked by id, except where a test runs
// them on a scripted model.

const small = vi.hoisted(() => ({ model: undefined as unknown }));
vi.mock("@/lib/routing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/routing")>()),
  modelFor: () => small.model,
}));

const reviewers = vi.hoisted(() => ({
  emails: ["ada@example.com", "grace@example.com"],
}));
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: {
      ...actual.config,
      get adminEmails() {
        return reviewers.emails;
      },
    },
  };
});

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

const trackAs = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  trackAs,
}));

const uploader = "ana@example.com";

const invoice: Invoice = {
  vendor: "Acme Supplies Co.",
  email: null,
  phone: null,
  number: "INV-4471",
  issueDate: "2026-10-01",
  dueDate: "2026-10-31",
  currency: "USD",
  lines: [
    {
      description: "Ergonomic office chair",
      quantity: 4,
      unitPrice: 310,
      amount: 1240,
    },
  ],
  subtotal: 1240,
  tax: 111.35,
  total: 1351.35,
  terms: "Net 30",
};

const sure = Object.fromEntries(Object.keys(invoice).map((key) => [key, 0.95]));

let itemId: string;

beforeEach(async () => {
  await asOwner("truncate requests, inbox, notifications, roles cascade");
  trackAs.mockClear();
  ({ id: itemId } = await receive({
    name: "acme-INV-4471.pdf",
    uploader,
    mediaType: "application/pdf",
    data: new TextEncoder().encode("%PDF-1.7 Invoice"),
  }));
});

/** A reviewer's answer, as the event waitForEvent returns. */
const answer = (
  decision: "approve" | "reject",
  corrections: Record<string, unknown> = {},
) => ({
  name: "document/reviewed",
  data: { itemId, decision, corrections },
});

/**
 * The engine for this item's run, with classify and extract mocked unless
 * `real` is set. `review` stubs waitForEvent with the reviewer's answer, or
 * null for no answer in time: a mocked waitForEvent step fails the engine's
 * event check before its value is read, so the tool itself is replaced.
 */
function engine({
  read = { data: invoice, confidence: sure, review: [] as string[] },
  real = false,
  review,
}: {
  read?: { data: unknown; confidence: unknown; review: string[] };
  real?: boolean;
  review?: ReturnType<typeof answer> | null;
} = {}) {
  return new InngestTestEngine({
    function: documentApproval,
    events: [
      {
        name: "document/received",
        data: { itemId, name: "acme-INV-4471.pdf" },
      },
    ],
    steps: real
      ? []
      : [
          { id: "classify", handler: () => "invoice" },
          { id: "extract", handler: () => read },
        ],
    transformCtx:
      review === undefined
        ? undefined
        : (raw) => {
            const ctx = mockCtx(raw);
            ctx.step.waitForEvent = vi.fn(async () => review) as never;
            return ctx;
          },
  });
}

/** A fake model that answers from a script, one reply per call, repeating the last one. */
function scripted(...replies: string[]) {
  let next = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        { type: "text", text: replies[Math.min(next++, replies.length - 1)] },
      ],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 10,
          noCache: 10,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}

describe("document-approval", () => {
  it("files a confident document with its record and tells the uploader", async () => {
    const { result, error } = await engine().execute();

    expect(error).toBeUndefined();
    const [request] = await listRequests();
    expect(result).toEqual({ status: "stored", requestId: request.id });
    expect(request).toMatchObject(
      toRequest({ kind: "invoice", data: invoice }),
    );
    expect(request.team).toBe("finance");
    const [document] = await listDocuments(request.id);
    expect(document).toMatchObject({
      kind: "invoice",
      data: invoice,
      name: "acme-INV-4471.pdf",
    });

    expect(await getItem(itemId)).toMatchObject({
      status: "stored",
      requestId: request.id,
      data: invoice,
    });
    expect(await listNotifications()).toEqual([
      expect.objectContaining({
        recipient: uploader,
        link: `/requests/${request.id}`,
        message: expect.stringContaining(request.title),
      }),
    ]);
    expect(trackAs).toHaveBeenCalledExactlyOnceWith(
      itemId,
      "request_submitted",
      {
        requestId: request.id,
        team: "finance",
        priority: "normal",
        status: "open",
        channel: "inbox",
      },
    );
  });

  it("files an invoice read before invoices had an email and a phone", async () => {
    const before: Partial<Invoice> = { ...invoice };
    delete before.email;
    delete before.phone;

    const { error } = await engine({
      read: { data: before, confidence: sure, review: [] },
    }).execute();

    expect(error).toBeUndefined();
    const [request] = await listRequests();
    expect((await listDocuments(request.id))[0].data).toEqual(invoice);
  });

  it("stops a doubtful document at review, tells the admins, and waits 3 days for the answer", async () => {
    const doubtful = {
      data: invoice,
      confidence: { ...sure, total: 0.4 },
      review: ["total"],
    };

    const { ctx } = await engine({ read: doubtful }).executeStep("review");

    expect(ctx.step.waitForEvent).toHaveBeenCalledWith("review", {
      event: expect.objectContaining({ name: "document/reviewed" }),
      match: "data.itemId",
      timeout: "3d",
    });
    expect(await getItem(itemId)).toMatchObject({ status: "awaiting_review" });
    expect(await listRequests()).toEqual([]);
    const notes = await listNotifications();
    expect(notes.map((note) => note.recipient)).toEqual([
      "ada@example.com",
      "grace@example.com",
    ]);
    for (const note of notes) {
      expect(note).toMatchObject({
        message: expect.stringContaining("total"),
        link: "/admin/inbox",
      });
    }
  });

  it("files the reviewer's corrections on an approval", async () => {
    const doubtful = {
      data: invoice,
      confidence: { ...sure, total: 0.4 },
      review: ["total"],
    };

    const { result } = await engine({
      read: doubtful,
      review: answer("approve", { total: 1551.35 }),
    }).execute();

    const [request] = await listRequests();
    expect(result).toEqual({ status: "stored", requestId: request.id });
    expect(request.title).toBe(
      "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
    );
    const [document] = await listDocuments(request.id);
    expect(document.data).toEqual({ ...invoice, total: 1551.35 });
    expect(await getItem(itemId)).toMatchObject({
      status: "stored",
      data: { ...invoice, total: 1551.35 },
    });
  });

  it("files nothing, without retrying, when a correction doesn't fit the schema, and the failure marks the item failed", async () => {
    const doubtful = {
      data: invoice,
      confidence: { ...sure, total: 0.4 },
      review: ["total"],
    };

    const { error } = await engine({
      read: doubtful,
      review: answer("approve", { total: "a lot" }),
    }).execute();

    expect(error).toMatchObject({ name: "NonRetriableError" });
    expect(String((error as Error).message)).toContain("total");
    expect(await listRequests()).toEqual([]);

    await markFailed({
      event: { data: { event: { data: { itemId } } } },
      error: error as Error,
    });
    expect(await getItem(itemId)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("don't fit the invoice schema"),
      requestId: null,
    });
  });

  it("files nothing, without retrying, when a correction names a field the kind doesn't have", async () => {
    const { error } = await engine({
      read: {
        data: invoice,
        confidence: { ...sure, total: 0.4 },
        review: ["total"],
      },
      review: answer("approve", { totla: 1551.35 }),
    }).execute();

    expect(error).toMatchObject({ name: "NonRetriableError" });
    expect(String((error as Error).message)).toContain(
      "fields the invoice schema doesn't have: totla",
    );
    expect(await listRequests()).toEqual([]);
  });

  it.each([
    ["a rejection", answer("reject"), "rejected", "rejected"],
    ["no answer in 3 days", null, "expired", "within 3 days"],
  ])(
    "ends %s without a request and tells the uploader",
    async (_, review, status, words) => {
      const doubtful = {
        data: invoice,
        confidence: { ...sure, total: 0.4 },
        review: ["total"],
      };

      const { result } = await engine({ read: doubtful, review }).execute();

      expect(result).toEqual({ status });
      expect(await listRequests()).toEqual([]);
      expect(await getItem(itemId)).toMatchObject({ status, requestId: null });
      const toUploader = await listNotifications(uploader);
      expect(toUploader).toEqual([
        expect.objectContaining({ message: expect.stringContaining(words) }),
      ]);
      expect(trackAs).not.toHaveBeenCalled();
    },
  );

  it("rejects a document of none of the kinds with the refusal, without reading or retrying it", async () => {
    small.model = scripted('{"kind":"none","confidence":0.97}');

    const { result, error } = await engine({ real: true }).execute();

    expect(error).toBeUndefined();
    expect(result).toEqual({ status: "rejected" });
    expect((small.model as MockLanguageModelV4).doGenerateCalls).toHaveLength(
      1,
    );
    expect(await listRequests()).toEqual([]);
    expect(await getItem(itemId)).toMatchObject({
      status: "rejected",
      error: expect.stringContaining("doesn't look like one"),
      kind: null,
    });
    expect(await listNotifications(uploader)).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("doesn't look like one"),
      }),
    ]);
  });

  it("tells the uploader of a refusal the step saved before it stopped, once, without calling the model", async () => {
    await updateItem(itemId, {
      status: "rejected",
      error: "This doesn't look like one.",
    });
    const model = scripted("{}");
    small.model = model;

    const first = await engine({ real: true }).execute();
    const second = await engine({ real: true }).execute();

    expect(first.result).toEqual({ status: "rejected" });
    expect(second.result).toEqual({ status: "rejected" });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await listNotifications(uploader)).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("This doesn't look like one."),
      }),
    ]);
  });

  it("leaves an item a reviewer rejected alone", async () => {
    await updateItem(itemId, { status: "rejected", kind: "invoice" });
    small.model = scripted("{}");

    const { result } = await engine({ real: true }).execute();

    expect(result).toEqual({ status: "skipped" });
    expect(await listNotifications()).toEqual([]);
  });

  it("marks the item failed with the error once the retries are spent", async () => {
    await markFailed({
      event: { data: { event: { data: { itemId } } } },
      error: new Error("The model API answered 529 four times."),
    });

    expect(await getItem(itemId)).toMatchObject({
      status: "failed",
      error: "The model API answered 529 four times.",
    });
  });

  it("leaves an item the run already ended, and one that doesn't exist, as they are", async () => {
    await engine().execute();
    const failure = (id: string) => ({
      event: { data: { event: { data: { itemId: id } } } },
      error: new Error("The last notice failed."),
    });

    await markFailed(failure(itemId));
    await markFailed(failure("00000000-0000-4000-8000-000000000000"));

    expect(await getItem(itemId)).toMatchObject({
      status: "stored",
      error: null,
    });
  });

  it("fails, without retrying, a run for an item that doesn't exist", async () => {
    const { error } = await new InngestTestEngine({
      function: documentApproval,
      events: [
        {
          name: "document/received",
          data: {
            itemId: "00000000-0000-4000-8000-000000000000",
            name: "gone.pdf",
          },
        },
      ],
    }).execute();

    expect(error).toMatchObject({ name: "NonRetriableError" });
  });

  it("fails a doubtful document, without retrying, when no admin can review it", async () => {
    const admins = reviewers.emails;
    reviewers.emails = [];
    try {
      const doubtful = {
        data: invoice,
        confidence: { ...sure, total: 0.4 },
        review: ["total"],
      };
      const { error } = await engine({ read: doubtful }).execute();

      expect(error).toMatchObject({
        name: "NonRetriableError",
        message: expect.stringContaining("ADMIN_EMAILS"),
      });
      expect(await listNotifications()).toEqual([]);
    } finally {
      reviewers.emails = admins;
    }
  });

  it("writes what the real classify and extract steps read to the item", async () => {
    const reading = JSON.stringify({
      data: invoice,
      confidence: Object.keys(invoice).map((field) => ({
        field,
        score: field === "tax" ? 0.5 : 0.9,
      })),
    });
    small.model = scripted('{"kind":"invoice","confidence":0.98}', reading);

    const { ctx } = await engine({ real: true }).executeStep("extract");

    expect(ctx.step.run).toHaveBeenCalledWith("extract", expect.any(Function));
    expect(await getItem(itemId)).toMatchObject({
      status: "extracted",
      kind: "invoice",
      data: invoice,
      confidence: expect.objectContaining({ tax: 0.5, total: 0.9 }),
      review: ["tax"],
    });
  });

  it("has an admin approve a large invoice, however sure the model was", async () => {
    const reading = JSON.stringify({
      data: { ...invoice, total: 5000.01 },
      confidence: Object.keys(invoice).map((field) => ({ field, score: 1 })),
    });
    small.model = scripted('{"kind":"invoice","confidence":0.98}', reading);

    await engine({ real: true }).executeStep("review");

    expect(await getItem(itemId)).toMatchObject({
      status: "awaiting_review",
      review: ["total"],
    });
    expect(await listRequests()).toEqual([]);
    const notes = await listNotifications();
    expect(notes.map(({ recipient }) => recipient)).toEqual(reviewers.emails);
    expect(notes[0].message).toBe(
      '"acme-INV-4471.pdf" needs a review. Check total. Over 5,000, so the finance lead should check it.',
    );
  });

  it("tells only the finance leads of a large invoice, even with other fields in doubt", async () => {
    await giveRole("grace@example.com", "finance-lead", "ada@example.com");
    const data = { ...invoice, total: 9000 };

    await engine({
      read: { data, confidence: sure, review: ["dueDate", "total"] },
    }).executeStep("review");

    expect((await listNotifications()).map((n) => n.recipient)).toEqual([
      "grace@example.com",
    ]);
  });

  it("tells every admin of a doubtful document that isn't large", async () => {
    await giveRole("grace@example.com", "finance-lead", "ada@example.com");

    await engine({
      read: { data: invoice, confidence: sure, review: ["dueDate"] },
    }).executeStep("review");

    expect((await listNotifications()).map((n) => n.recipient)).toEqual(
      reviewers.emails,
    );
  });

  it("doesn't file a second request when the file step runs again", async () => {
    const { request } = await saveDocument(
      toRequest({ kind: "invoice", data: invoice }),
      {
        kind: "invoice",
        data: invoice,
        name: "acme-INV-4471.pdf",
        confidence: sure,
        review: [],
      },
      { itemId },
    );

    const { result } = await engine().execute();

    expect(result).toEqual({ status: "stored", requestId: request.id });
    expect(await listRequests()).toHaveLength(1);
    expect(trackAs).not.toHaveBeenCalled();
  });

  it("doesn't count the event again when another attempt filed the item after the step's read", async () => {
    // The document is saved, but the item's own link isn't set yet, as when
    // the step reads the item between the other attempt's read and its save.
    const { request } = await saveDocument(
      toRequest({ kind: "invoice", data: invoice }),
      {
        kind: "invoice",
        data: invoice,
        name: "acme-INV-4471.pdf",
        confidence: sure,
        review: [],
      },
      { itemId },
    );
    await query("update inbox set request_id = null where id = $1", [itemId]);

    const { result } = await engine().execute();

    expect(result).toEqual({ status: "stored", requestId: request.id });
    expect(await listRequests()).toHaveLength(1);
    expect(trackAs).not.toHaveBeenCalled();
  });

  it.each([
    "extracted",
    "awaiting_review",
    "stored",
    "rejected",
    "failed",
  ] as const)(
    "leaves an item at %s alone when another event for it starts a run",
    async (status) => {
      await updateItem(itemId, { status });
      const model = scripted("{}");
      small.model = model;

      const { result } = await engine({ real: true }).execute();

      expect(result).toEqual({ status: "skipped" });
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(await getItem(itemId)).toMatchObject({ status, requestId: null });
      expect(await listNotifications()).toEqual([]);
    },
  );

  it("doesn't notify anyone twice when a step that notified runs again", async () => {
    await notify(uploader, "Already told.", "/requests/1", `${itemId}:filed`);
    const doubtful = {
      data: invoice,
      confidence: { ...sure, total: 0.4 },
      review: ["total"],
    };
    await notify(
      "ada@example.com",
      "Already asked.",
      "/admin/inbox",
      `${itemId}:review:ada@example.com`,
    );

    await engine({ read: doubtful, review: answer("approve") }).execute();

    expect((await listNotifications()).map((n) => n.message)).toEqual([
      "Already told.",
      "Already asked.",
      expect.stringContaining("needs a review"),
    ]);
  });
});
