import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Invoice, kinds, schemas } from "./document-model";
import { ingest, UnreadablePageError } from "./documents";
import {
  BadAnswerError,
  classify,
  classifyInstructions,
  content,
  EmptyDocumentError,
  extract,
  fittingKind,
  fromPath,
  maxFileBytes,
  maxTextChars,
  UnfitDocumentError,
} from "./extract";
import type { Usage } from "./models";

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

/** A model that thinks until the token limit and answers nothing. */
function silent() {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      ...reply(""),
      content: [{ type: "reasoning", text: "" }],
      finishReason: { unified: "length", raw: undefined },
    }),
  });
}

const invoice = {
  vendor: "Acme Plumbing",
  email: null,
  phone: null,
  number: "INV-4411",
  issueDate: "2026-09-01",
  dueDate: "2026-10-01",
  currency: "USD",
  lines: [],
  subtotal: 1000,
  tax: 250,
  total: 1250,
  terms: "Net 30",
};

const scores = (score: number, ...fields: string[]) =>
  fields.map((field) => ({ field, score }));

const good = JSON.stringify({
  data: invoice,
  confidence: [
    ...scores(0.95, "vendor", "number", "issueDate", "currency", "lines"),
    ...scores(0.9, "subtotal", "tax", "total", "terms"),
    ...scores(0.95, "email", "phone"),
    ...scores(0.5, "dueDate"),
  ],
});

const stringTotal = JSON.stringify({
  data: { ...invoice, total: "1,250.00" },
  confidence: [],
});

const source = {
  kind: "text",
  text: "Invoice INV-4411 from Acme Plumbing",
} as const;

describe("extract", () => {
  it("sends an answer that doesn't fit back with the reason, and takes the corrected one", async () => {
    const model = scripted(stringTotal, good);
    const spent: Usage[] = [];
    const result = await extract(source, Invoice, model, { spent });

    expect(model.doGenerateCalls).toHaveLength(2);
    const prompt = model.doGenerateCalls[1].prompt;
    const [assistant, user] = prompt.slice(-2);
    expect(assistant).toEqual({
      role: "assistant",
      content: [{ type: "text", text: stringTotal }],
      providerOptions: undefined,
    });
    expect(user.role).toBe("user");
    const said = (user.content as Array<{ type: string; text: string }>)[0]
      .text;
    expect(said).toMatch(/^That did not match the schema: /);
    expect(said).toContain("total");
    expect(said).toContain("expected number");

    expect(result.data).toEqual(invoice);
    expect(result.attempts).toBe(2);
    expect(spent).toHaveLength(2);
  });

  it("throws with the last reason after 3 misses", async () => {
    const model = scripted(stringTotal);
    const spent: Usage[] = [];
    await expect(extract(source, Invoice, model, { spent })).rejects.toThrow(
      /didn't match the schema after 3 attempts: [\s\S]*expected number/,
    );
    await expect(
      extract(source, Invoice, scripted(stringTotal)),
    ).rejects.toThrow(BadAnswerError);
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(spent).toHaveLength(3);
  });

  it("sends back an answer that isn't JSON with the parser's message", async () => {
    const model = scripted("not json", good);
    await extract(source, Invoice, model);
    const prompt = model.doGenerateCalls[1].prompt;
    const user = prompt[prompt.length - 1];
    const said = (user.content as Array<{ text: string }>)[0].text;
    expect(said).toMatch(/^That did not match the schema: .*JSON/);
  });

  it("says an answer cut off at the token limit was cut off, not that its JSON broke", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        ...reply('{"data": {"vendor": "Acme'),
        finishReason: { unified: "length", raw: undefined },
      }),
    });
    await expect(
      extract(source, Invoice, model, { attempts: 1 }),
    ).rejects.toThrow(
      /after 1 attempt: The answer was cut off at 4000 tokens\./,
    );
  });

  it("throws BadAnswerError when the model gives no answer, such as one cut off while thinking", async () => {
    await expect(extract(source, Invoice, silent())).rejects.toThrow(
      new BadAnswerError("The model gave no answer."),
    );
  });

  it("sends back an answer that scores one field twice", async () => {
    const twice = JSON.stringify({
      data: invoice,
      confidence: [...scores(0.3, "total"), ...scores(0.95, "total")],
    });
    const model = scripted(twice, good);
    const result = await extract(source, Invoice, model);
    expect(model.doGenerateCalls).toHaveLength(2);
    const prompt = model.doGenerateCalls[1].prompt;
    const said = (
      prompt[prompt.length - 1].content as Array<{ text: string }>
    )[0].text;
    expect(said).toContain("one confidence entry");
    expect(result.attempts).toBe(2);
  });

  it("keys confidence by field and lists the fields under the threshold", async () => {
    const result = await extract(source, Invoice, scripted(good));
    expect(result.confidence).toMatchObject({
      vendor: 0.95,
      total: 0.9,
      dueDate: 0.5,
    });
    expect(Object.keys(result.confidence)).toEqual(Object.keys(invoice));
    expect(result.review).toEqual(["dueDate"]);
    expect(result.attempts).toBe(1);

    const strict = await extract(source, Invoice, scripted(good), {
      threshold: 0.92,
    });
    expect(strict.review).toEqual([
      "dueDate",
      "subtotal",
      "tax",
      "total",
      "terms",
    ]);
  });

  it("scores 0 a field the model gave no confidence for, so it's checked", async () => {
    const partial = JSON.stringify({
      data: invoice,
      confidence: scores(1, "vendor"),
    });
    const result = await extract(source, Invoice, scripted(partial));
    expect(result.confidence.vendor).toBe(1);
    expect(result.confidence.total).toBe(0);
    expect(result.review).not.toContain("vendor");
    expect(result.review).toContain("total");
  });
});

describe("content", () => {
  it("sends a page's text as a text part", async () => {
    const parts = await content(
      { kind: "url", url: "https://example.com/invoice" },
      {
        fetch: async () =>
          new Response(
            "<html><body><h1>Invoice INV-4411</h1><script>x()</script><p>Total $1,250</p></body></html>",
            { headers: { "content-type": "text/html" } },
          ),
      },
    );
    expect(parts).toHaveLength(1);
    expect(parts[0].type).toBe("text");
    const text = (parts[0] as { text: string }).text;
    expect(text).toContain("Invoice INV-4411");
    expect(text).toContain("Total $1,250");
    expect(text).not.toContain("<");
    expect(text).not.toContain("x()");
  });

  it("sends a PDF's bytes as a file part", async () => {
    const data = new TextEncoder().encode("%PDF-1.7");
    const model = scripted(good);
    await extract(
      { kind: "file", data, mediaType: "application/pdf" },
      Invoice,
      model,
    );
    const user = model.doGenerateCalls[0].prompt.find(
      (message) => message.role === "user",
    );
    expect(user?.content).toEqual([
      expect.objectContaining({
        type: "file",
        mediaType: "application/pdf",
        data: { type: "data", data },
      }),
    ]);
  });

  it(`cuts text at ${maxTextChars} characters, and says so`, async () => {
    const parts = await content({
      kind: "text",
      text: "a".repeat(maxTextChars + 10),
    });
    const text = (parts[0] as { text: string }).text;
    expect(text.startsWith("a".repeat(maxTextChars) + "\n")).toBe(true);
    expect(text).toContain("cut short");
  });
});

describe("a document with no text", () => {
  const shell = async () =>
    new Response(
      '<html><body><div id="root"></div><script>render()</script></body></html>',
      { headers: { "content-type": "text/html" } },
    );

  it("refuses a page with no text before any model call", async () => {
    const model = scripted(good);
    await expect(
      extract({ kind: "url", url: "https://example.com/app" }, Invoice, model, {
        web: { fetch: shell },
      }),
    ).rejects.toThrow(EmptyDocumentError);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("refuses blank text before any model call", async () => {
    const model = scripted(good);
    await expect(
      extract({ kind: "text", text: " \n\t " }, Invoice, model),
    ).rejects.toThrow(/no text/);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("gives ingest's error for an unreadable page", async () => {
    const model = scripted(good);
    await expect(
      ingest(
        { kind: "url", url: "https://example.com/app" },
        "app",
        { triage: model, extract: model },
        {
          web: { fetch: shell },
        },
      ),
    ).rejects.toThrow(UnreadablePageError);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("never cuts an emoji in half", async () => {
    const model = scripted(good);
    const text = "a".repeat(maxTextChars - 1) + "😀 end";
    await extract({ kind: "text", text }, Invoice, model);
    const user = model.doGenerateCalls[0].prompt.find(
      (message) => message.role === "user",
    );
    const sent = JSON.stringify(user?.content);
    expect(sent).toContain("cut short");
    const part = (user?.content as { text: string }[])[0].text;
    expect(part.isWellFormed()).toBe(true);
  });
});

describe("fromPath", () => {
  let dir: string;
  const write = async (name: string, data: string | Uint8Array) => {
    const file = path.join(dir, name);
    await writeFile(file, data);
    return file;
  };

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "extract-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.each([
    ["doc.pdf", "application/pdf"],
    ["scan.png", "image/png"],
    ["scan.jpg", "image/jpeg"],
    ["scan.JPEG", "image/jpeg"],
    ["scan.webp", "image/webp"],
  ])("reads %s as a %s file", async (name, mediaType) => {
    const file = await write(name, new Uint8Array([1, 2, 3]));
    expect(await fromPath(file)).toEqual({
      kind: "file",
      data: Buffer.from([1, 2, 3]),
      mediaType,
    });
  });

  it("reads .html as the page's text", async () => {
    const file = await write(
      "page.html",
      "<p>Dear team,</p><style>p{}</style><p>Thanks</p>",
    );
    const source = await fromPath(file);
    expect(source.kind).toBe("text");
    const text = (source as { text: string }).text;
    expect(text).toContain("Dear team,");
    expect(text).not.toContain("<p>");
    expect(text).not.toContain("p{}");
  });

  it.each(["page.htm", "page.HTM", "page.HTML"])(
    "reads %s as the page's text",
    async (name) => {
      const file = await write(name, "<p>Dear team,</p>");
      expect(await fromPath(file)).toEqual({
        kind: "text",
        text: "Dear team,",
      });
    },
  );

  it("reads anything else as text", async () => {
    const file = await write("email.txt", "Subject: <broken chairs>");
    expect(await fromPath(file)).toEqual({
      kind: "text",
      text: "Subject: <broken chairs>",
    });
  });

  it(`refuses a file over ${maxFileBytes / 1024 / 1024} MB`, async () => {
    const file = await write("big.pdf", new Uint8Array(maxFileBytes + 1));
    await expect(fromPath(file)).rejects.toThrow(/over the 10 MB limit/);
  });
});

describe("classify", () => {
  const email = {
    kind: "text",
    text: "From: Dana\nSubject: Broken chairs",
  } as const;

  it("answers a kind and its confidence, counting its tokens", async () => {
    const spent: Usage[] = [];
    const model = scripted('{"kind":"email","confidence":0.95}');
    expect(await classify(email, model, { spent })).toEqual({
      kind: "email",
      confidence: 0.95,
    });
    expect(spent).toEqual([
      { model: "claude-haiku-5-5", inputTokens: 100, outputTokens: 20 },
    ]);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("answers none for a document of no kind", async () => {
    expect(
      await classify(email, scripted('{"kind":"none","confidence":0.9}')),
    ).toEqual({ kind: "none", confidence: 0.9 });
  });

  it.each([
    ['{"kind":"memo","confidence":0.9}', "isn't a kind"],
    ['{"kind":"email","confidence":1.5}', "has a confidence over 1"],
    ['{"kind":"email"}', "has no confidence"],
  ])(
    "throws on an answer that %s, still counting its tokens",
    async (answer) => {
      const spent: Usage[] = [];
      await expect(
        classify(email, scripted(answer), { spent }),
      ).rejects.toThrow(
        new BadAnswerError(
          "The model didn't answer one of invoice, email, letter, job or none, with a confidence from 0 to 1.",
        ),
      );
      expect(spent).toEqual([
        { model: "claude-haiku-5-5", inputTokens: 100, outputTokens: 20 },
      ]);
    },
  );

  it("lets the model think before it answers", async () => {
    const model = scripted('{"kind":"letter","confidence":1}');
    await classify(email, model);
    expect(model.doGenerateCalls[0].maxOutputTokens).toBe(1_000);
  });

  it("throws BadAnswerError when the model gives no answer, such as one cut off while thinking", async () => {
    await expect(classify(email, silent())).rejects.toThrow(
      new BadAnswerError("The model gave no answer."),
    );
  });

  it("describes each kind by its schema", () => {
    for (const kind of kinds) {
      expect(classifyInstructions).toContain(
        `- ${kind}: ${schemas[kind].description}`,
      );
    }
    expect(classifyInstructions).toContain("- none: anything else");
  });
});

describe("fittingKind", () => {
  it("gives the kind told at the threshold or above", () => {
    expect(fittingKind({ kind: "letter", confidence: 0.9 })).toBe("letter");
    expect(fittingKind({ kind: "letter", confidence: 0.7 })).toBe("letter");
  });

  it.each([
    { kind: "none", confidence: 0.95 },
    { kind: "letter", confidence: 0.4 },
    { kind: "letter", confidence: 0.69 },
  ] as const)("refuses $kind at $confidence", (classification) => {
    let error: unknown;
    try {
      fittingKind(classification);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(UnfitDocumentError);
    expect((error as UnfitDocumentError).message).toBe(
      "WorkBot files invoices, emails, letters and job postings. This doesn't look like one.",
    );
    expect((error as UnfitDocumentError).classification).toEqual(
      classification,
    );
  });
});
