import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { listRequests } from "@/lib/requests/store";

import type {
  DocumentRecord,
  Email,
  Invoice,
  JobPosting,
  Letter,
} from "./document-model";
import { copyContacts } from "./document-contacts";
import {
  ingest,
  listDocuments,
  saveDocument,
  toRequest,
  UnreadablePageError,
} from "./documents";
import { BadAnswerError, UnfitDocumentError } from "./extract";
import type { Usage } from "./models";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

type Generate = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

/** One model reply with `text` as its answer. */
function reply(text: string): Generate {
  return {
    content: [{ type: "text", text }],
    finishReason: { unified: "stop", raw: undefined },
    usage: {
      inputTokens: {
        total: 100,
        noCache: 100,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: 20, text: 20, reasoning: undefined },
    },
    warnings: [],
  };
}

/** A model that answers from a script, one reply per call, repeating the last one. */
function scripted(...replies: string[]) {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async () =>
      reply(replies[Math.min(next++, replies.length - 1)]),
  });
}

const invoice: Invoice = {
  vendor: "Acme Supplies Co.",
  email: "AR@Acme.example",
  phone: "+1 207 555 0142",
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
    { description: "Delivery", quantity: null, unitPrice: null, amount: 200 },
  ],
  subtotal: 1440,
  tax: 111.35,
  total: 1551.35,
  terms: "net 30",
};

const email: Email = {
  from: "Dana Reyes <dana@example.com>",
  email: "dana@example.com",
  phone: null,
  to: ["orders@workbot.example"],
  subject: "Chairs arrived broken",
  intent: "complaint",
  actions: ["Send replacements for the 3 broken chairs"],
  urgency: "high",
};

const letter: Letter = {
  from: "Lisbon City Council",
  email: null,
  phone: null,
  to: "WorkBot Ltd",
  date: "2026-09-12",
  subject: null,
  summary: "The council will close the street outside for repairs in October.",
  fields: [],
  requested: ["Move deliveries to the back entrance"],
};

const job: JobPosting = {
  title: "Office manager",
  company: "WorkBot",
  location: "Lisbon, Portugal",
  salary: { min: 30000, max: 36000, currency: "EUR", period: "year" },
  requirements: ["3 years running an office"],
  responsibilities: [],
  workplace: "hybrid",
};

describe("toRequest", () => {
  it("files an invoice for finance, to pay it, with the due date, the terms and the lines", () => {
    expect(toRequest({ kind: "invoice", data: invoice })).toEqual({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      details:
        "Due 2026-10-31. Terms: net 30.\n\n- Ergonomic office chair, 4 at 310.00: 1,240.00\n- Delivery: 200.00",
      team: "finance",
      priority: "normal",
    });
  });

  it("records a receipt, an invoice with no due date or terms, rather than paying it", () => {
    expect(
      toRequest({
        kind: "invoice",
        data: { ...invoice, dueDate: null, terms: null },
      }).title,
    ).toBe("Record Acme Supplies Co. invoice INV-4471, USD 1,551.35");
    expect(
      toRequest({ kind: "invoice", data: { ...invoice, dueDate: null } }).title,
    ).toMatch(/^Pay /);
  });

  it("files a complaint for support, as urgent as the email says", () => {
    expect(toRequest({ kind: "email", data: email })).toEqual({
      title: "Chairs arrived broken",
      details:
        "Complaint from Dana Reyes <dana@example.com>.\n\n- Send replacements for the 3 broken chairs",
      team: "support",
      priority: "high",
    });
  });

  it("files a question for support, and a request or a notice for operations", () => {
    const team = (intent: Email["intent"]) =>
      toRequest({ kind: "email", data: { ...email, intent } }).team;
    expect(team("question")).toBe("support");
    expect(team("request")).toBe("operations");
    expect(team("information")).toBe("operations");
  });

  it("files a letter for operations at normal priority, titled by who wrote it when it has no subject", () => {
    expect(toRequest({ kind: "letter", data: letter })).toEqual({
      title: "Letter from Lisbon City Council",
      details:
        "The council will close the street outside for repairs in October.\n\n- Move deliveries to the back entrance",
      team: "operations",
      priority: "normal",
    });
  });

  it("files a job posting for operations", () => {
    expect(toRequest({ kind: "job", data: job })).toEqual({
      title: "Job posting: Office manager at WorkBot",
      details:
        "Lisbon, Portugal. Workplace: hybrid. Pay: 30,000.00 to 36,000.00 EUR a year.\n\n- 3 years running an office",
      team: "operations",
      priority: "normal",
    });
  });

  it("never leaves the title or the details empty", () => {
    const blank: DocumentRecord = {
      kind: "invoice",
      data: {
        ...invoice,
        vendor: null,
        number: null,
        total: null,
        dueDate: null,
        terms: null,
        lines: [],
      },
    };
    expect(toRequest(blank)).toMatchObject({
      title: "Record invoice",
      details: "Filed from an invoice WorkBot read.",
    });
    expect(
      toRequest({ kind: "email", data: { ...email, subject: "  " } }).title,
    ).toBe("Filed from an email");
  });

  it("cuts a long title to 120 characters and long details to 2,000", () => {
    const filed = toRequest({
      kind: "email",
      data: {
        ...email,
        subject: "Broken ".repeat(40),
        actions: Array.from({ length: 200 }, (_, i) => `Fix chair ${i}`),
      },
    });
    expect(filed.title.length).toBeLessThanOrEqual(120);
    expect(filed.title.endsWith("…")).toBe(true);
    expect(filed.details.length).toBeLessThanOrEqual(2000);
    expect(filed.details.endsWith("…")).toBe(true);
  });
});

const scores = (score: number, ...fields: string[]) =>
  fields.map((field) => ({ field, score }));

/** The model's answer to extract: the invoice, sure of every field but the due date. */
const read = JSON.stringify({
  data: invoice,
  confidence: [
    ...scores(0.95, "vendor", "number", "issueDate", "currency", "lines"),
    ...scores(0.9, "subtotal", "tax", "total", "terms", "email", "phone"),
    ...scores(0.5, "dueDate"),
  ],
});

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await asOwner("truncate contacts");
});

/** One scripted model for both of ingest's calls. */
const both = (model: MockLanguageModelV4) => ({
  triage: model,
  extract: model,
});

describe("ingest", () => {
  it("tells the kind, reads the record, files the request and saves the document with it", async () => {
    const spent: Usage[] = [];
    const model = scripted('{"kind":"invoice","confidence":0.9}', read);

    const { request, document } = await ingest(
      { kind: "text", text: "Invoice INV-4471 from Acme Supplies Co." },
      "acme-INV-4471.pdf",
      both(model),
      { spent },
    );

    expect(model.doGenerateCalls).toHaveLength(2);
    expect(spent).toHaveLength(2);
    expect(request).toMatchObject({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      team: "finance",
      priority: "normal",
      status: "open",
    });
    expect(document).toMatchObject({
      requestId: request.id,
      kind: "invoice",
      name: "acme-INV-4471.pdf",
      data: invoice,
      review: ["dueDate"],
    });
    expect(document.confidence).toMatchObject({ vendor: 0.95, dueDate: 0.5 });
    expect(await listDocuments(request.id)).toEqual([document]);
  });

  it("files a large invoice at once, with its total to check", async () => {
    const large = JSON.parse(read);
    large.data.total = 5000.01;
    const { request, document } = await ingest(
      { kind: "text", text: "A large invoice." },
      "large.pdf",
      both(
        scripted('{"kind":"invoice","confidence":0.9}', JSON.stringify(large)),
      ),
    );

    expect(request.status).toBe("open");
    expect(document.review).toEqual(["dueDate", "total"]);
  });

  it.each([
    ["none", '{"kind":"none","confidence":0.9}'],
    ["a kind at 0.4", '{"kind":"letter","confidence":0.4}'],
  ])(
    "files nothing, after one call, when the model answers %s",
    async (_, answer) => {
      const model = scripted(answer, read);

      await expect(
        ingest(
          { kind: "text", text: "Q3 product requirements" },
          "prd.pdf",
          both(model),
        ),
      ).rejects.toThrow(UnfitDocumentError);

      expect(model.doGenerateCalls).toHaveLength(1);
      expect(await listRequests()).toEqual([]);
      expect(await query("select id from documents")).toEqual([]);
    },
  );

  it("files nothing when the model can't read the document", async () => {
    const model = scripted(
      '{"kind":"invoice","confidence":0.95}',
      '{"data":{}}',
    );

    await expect(
      ingest({ kind: "text", text: "Smudged" }, "scan.png", both(model)),
    ).rejects.toThrow(BadAnswerError);

    expect(await listRequests()).toEqual([]);
  });

  it("files nothing when the model doesn't answer a kind", async () => {
    await expect(
      ingest(
        { kind: "text", text: "Hello" },
        "memo.txt",
        both(scripted('{"kind":"memo","confidence":0.95}')),
      ),
    ).rejects.toThrow(BadAnswerError);

    expect(await listRequests()).toEqual([]);
  });

  it("fetches a page once, so both calls read the same text", async () => {
    const fetch = vi.fn(
      async () =>
        new Response("<p>Invoice INV-4471 from Acme Supplies Co.</p>", {
          headers: { "Content-Type": "text/html" },
        }),
    );
    const model = scripted('{"kind":"invoice","confidence":0.95}', read);

    await ingest(
      { kind: "url", url: "https://example.com/inv" },
      "inv",
      both(model),
      {
        web: { fetch },
      },
    );

    expect(fetch).toHaveBeenCalledOnce();
    const prompts = model.doGenerateCalls.map((call) =>
      JSON.stringify(call.prompt),
    );
    for (const prompt of prompts) expect(prompt).toContain("INV-4471");
  });

  it("throws UnreadablePageError for a page that can't be read, before any model runs", async () => {
    const fetch = vi.fn(async () => new Response("Gone", { status: 404 }));
    const model = scripted('{"kind":"invoice","confidence":0.95}', read);

    await expect(
      ingest(
        { kind: "url", url: "https://example.com/inv" },
        "inv",
        both(model),
        {
          web: { fetch },
        },
      ),
    ).rejects.toThrow(UnreadablePageError);

    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await listRequests()).toEqual([]);
  });

  it("files nothing when the document can't be saved", async () => {
    // The documents table refuses every row.
    await asOwner("alter table documents add constraint no_rows check (false)");
    try {
      await expect(
        ingest(
          { kind: "text", text: "Invoice" },
          "a.pdf",
          both(scripted('{"kind":"invoice","confidence":0.95}', read)),
        ),
      ).rejects.toThrow();
    } finally {
      await asOwner("alter table documents drop constraint no_rows");
    }

    expect(await listRequests()).toEqual([]);
  });
});

describe("saveDocument", () => {
  it("refuses a record that doesn't fit its kind, saving nothing", async () => {
    await expect(
      saveDocument(
        { title: "Pay", details: "Pay it." },
        {
          kind: "email",
          data: invoice as unknown as Email,
          name: "x.pdf",
          confidence: {},
          review: [],
        },
      ),
    ).rejects.toThrow();

    expect(await listRequests()).toEqual([]);
    expect(await query("select id from documents")).toEqual([]);
  });

  it("saves a record with a NUL or half an emoji, without them, and keeps whole emoji and accents", async () => {
    const { document } = await saveDocument(
      { title: "Pay\0 Acme", details: "Pay it." },
      {
        kind: "email",
        data: {
          ...email,
          subject: "Café 😀 a\0b \ud83d half \ude00 end",
          actions: ["Send\0 chairs", "Résumé 🎉"],
        },
        name: "x\0.pdf",
        confidence: { subject: 0.9 },
        review: ["su\0bject"],
      },
    );

    expect(document.data).toMatchObject({
      subject: "Café 😀 ab  half  end",
      actions: ["Send chairs", "Résumé 🎉"],
    });
    expect(document.review).toEqual(["subject"]);
    expect(document.name).toBe("x.pdf");
    const [saved] = await query("select data from documents");
    expect(saved.data).toEqual(document.data);
  });

  it("files an inbox item once, and returns the first request the second time", async () => {
    const [{ id: itemId }] = await query<{ id: string }>(
      `insert into inbox (name, uploader, media_type, file)
       values ('a.pdf', 'ana@example.com', 'application/pdf', ''::bytea)
       returning id`,
    );
    const save = () =>
      saveDocument(
        { title: "Pay Acme", details: "Pay it." },
        {
          kind: "email",
          data: email,
          name: "x.pdf",
          confidence: {},
          review: [],
        },
        { itemId },
      );

    const first = await save();
    const second = await save();

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.request).toEqual(first.request);
    expect(second.document).toEqual(first.document);
    expect(await query("select id from requests")).toHaveLength(1);
    expect(await query("select id from documents")).toHaveLength(1);
  });

  it("files an item again once its request was deleted", async () => {
    const [{ id: itemId }] = await query<{ id: string }>(
      `insert into inbox (name, uploader, media_type, file)
       values ('a.pdf', 'ana@example.com', 'application/pdf', ''::bytea)
       returning id`,
    );
    const save = () =>
      saveDocument(
        { title: "Pay Acme", details: "Pay it." },
        {
          kind: "email",
          data: email,
          name: "x.pdf",
          confidence: {},
          review: [],
        },
        { itemId },
      );
    const first = await save();
    await query("delete from requests where id = $1", [first.request.id]);

    const again = await save();

    expect(again.created).toBe(true);
    expect(again.request.id).not.toBe(first.request.id);
  });

  it("files documents with no item as often as they come", async () => {
    const save = () =>
      saveDocument(
        { title: "Pay Acme", details: "Pay it." },
        {
          kind: "email",
          data: email,
          name: "x.pdf",
          confidence: {},
          review: [],
        },
      );
    await save();
    await save();
    expect(await query("select id from requests")).toHaveLength(2);
  });

  it("is deleted with its request", async () => {
    const { request } = await ingest(
      { kind: "text", text: "Invoice" },
      "a.pdf",
      both(scripted('{"kind":"invoice","confidence":0.95}', read)),
    );

    await query("delete from requests where id = $1", [request.id]);

    expect(await query("select id from documents")).toEqual([]);
  });

  it("lists nothing for an id that isn't one", async () => {
    expect(await listDocuments("not-an-id")).toEqual([]);
  });
});

describe("a document's contact", () => {
  const save = (document: DocumentRecord) =>
    saveDocument(
      { title: "Read it", details: "A document." },
      { ...document, name: "a.pdf", confidence: {}, review: [] },
    );
  const contacts = () =>
    query(
      "select id, source, name, company, email, phone, original, changes from contacts order by id",
    );

  it("is saved with the document, and stays when the request is deleted", async () => {
    const { request, document } = await save({
      kind: "invoice",
      data: invoice,
    });
    const contact = {
      id: "document#ar@acme.example",
      source: "document",
      name: null,
      company: "Acme Supplies Co.",
      email: "ar@acme.example",
      phone: "+12075550142",
      original: {
        kind: "invoice",
        vendor: "Acme Supplies Co.",
        email: "AR@Acme.example",
        phone: "+1 207 555 0142",
        document: document.id,
      },
      changes: [
        {
          rule: "phone-format",
          field: "phone",
          before: "+1 207 555 0142",
          after: "+12075550142",
        },
      ],
    };
    expect(await contacts()).toEqual([contact]);

    await query("delete from requests where id = $1", [request.id]);

    expect(await query("select from documents")).toEqual([]);
    expect(await contacts()).toEqual([contact]);
  });

  it("is one row per email: new details fill the gaps, and replace only a guess", async () => {
    await save({ kind: "email", data: email });
    await save({
      kind: "invoice",
      data: { ...invoice, email: "DANA@example.com" },
    });
    await save({
      kind: "email",
      data: { ...email, from: "D. Reyes", phone: "555" },
    });

    expect(await contacts()).toEqual([
      expect.objectContaining({
        id: "document#dana@example.com",
        name: "Dana Reyes",
        company: "Acme Supplies Co.",
        phone: "+12075550142",
        // The company a rule guessed is gone, and so is its record.
        changes: [expect.objectContaining({ rule: "phone-format" })],
        original: expect.objectContaining({ kind: "email" }),
      }),
    ]);
  });

  it("never lets a guess, or a later document, replace a company a document gave", async () => {
    const from = { ...invoice, email: "dana@example.com" };
    await save({ kind: "invoice", data: from });
    await save({ kind: "email", data: email });
    await save({ kind: "invoice", data: { ...from, vendor: "Other Co." } });

    expect(await contacts()).toEqual([
      expect.objectContaining({ company: "Acme Supplies Co." }),
    ]);
  });

  it("is the document's own without an email, and none for a job", async () => {
    await save({ kind: "letter", data: letter });
    await save({ kind: "letter", data: letter });
    await save({ kind: "job", data: job });

    expect((await contacts()).map(({ name }) => name)).toEqual([
      "Lisbon City Council",
      "Lisbon City Council",
    ]);
  });

  it("is never merged with a GitHub login", async () => {
    await query(
      `insert into contacts (id, source, name, original)
       values ('github#dana', 'github', 'Dana Reyes', '{"login": "Dana Reyes"}')`,
    );
    await save({ kind: "email", data: email });

    expect(await contacts()).toHaveLength(2);
  });

  it("saves the other contacts when one can't be saved, and says so only with all", async () => {
    await save({ kind: "invoice", data: invoice });
    await save({ kind: "letter", data: { ...letter, from: "Dana" } });
    await asOwner("truncate contacts");
    const logged = vi.spyOn(console, "error").mockReturnValue();
    const run: typeof query = (text, params = []) =>
      String(params[0]).includes("Acme")
        ? Promise.reject(new Error("refused"))
        : query(text, params);

    await expect(copyContacts(run, { all: true })).rejects.toThrow(
      "Couldn't save the contacts of 1 documents.",
    );

    expect((await contacts()).map(({ name }) => name)).toEqual(["Dana"]);
    await query("update documents set contact_saved = false");
    await expect(copyContacts(run)).resolves.toBeUndefined();
    logged.mockRestore();
  });

  it("is saved once for documents from before, which still open", async () => {
    const before: Partial<Invoice> = { ...invoice };
    delete before.email;
    delete before.phone;
    const { request } = await save({ kind: "invoice", data: invoice });
    await save({ kind: "letter", data: letter });
    await asOwner("truncate contacts");
    await query(
      `update documents set contact_saved = false,
         data = case kind when 'invoice' then $1::text::jsonb else '{}' end`,
      [JSON.stringify(before)],
    );
    const logged = vi.spyOn(console, "error").mockReturnValue();

    await copyContacts(query);
    await copyContacts(query);
    expect(logged).toHaveBeenCalledOnce();

    // Every document again leaves a contact as it is, and brings back a lost one.
    const saved = () => query("select xmin::text, contacts.* from contacts");
    const [first] = await saved();
    logged.mockClear();
    await copyContacts(query, { all: true });
    expect(await saved()).toEqual([first]);
    await asOwner("truncate contacts");
    logged.mockClear();
    await copyContacts(query, { all: true });

    // The letter's record is broken, which is logged and stops nothing.
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
    expect(await contacts()).toEqual([
      expect.objectContaining({ company: "Acme Supplies Co.", email: null }),
    ]);
    expect((await listDocuments(request.id))[0].data).toEqual({
      ...before,
      email: null,
      phone: null,
    });
  });
});
