import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser, type User } from "@/lib/auth";
import { canRun } from "@/lib/routing";
import type { Task } from "@/lib/settings";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { listDocuments } from "@/lib/documents";
import { requestCreationLimit, takeRateLimit } from "@/lib/rate-limit";
import { listRequests } from "@/lib/requests/store";
import { maxUploadBytes } from "@/lib/upload";
import { traced } from "@/lib/tracing";
import { fetchPage } from "@/lib/web";

import { POST } from "./route";
import {
  BadReadingDocumentsResponse,
  InvalidDocumentsResponse,
  PostDocumentsResponse,
  RejectedDocumentsResponse,
  TooManyDocumentsResponse,
  UnauthorizedDocumentsResponse,
  UnavailableDocumentsResponse,
} from "./types";

// Signed in unless a test says otherwise; src/lib/auth.test.ts tests the check.
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
const ana: User = {
  email: "ana@example.com",
  name: "Ana",
  level: "agent",
};

// The small model is a fake a test sets.
const small = vi.hoisted(() => ({
  model: undefined as unknown,
  tasks: [] as Task[],
}));
vi.mock("@/lib/routing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/routing")>()),
  canRun: vi.fn(() => true),
  modelFor: (task: Task) => {
    small.tasks.push(task);
    return small.model;
  },
}));
vi.mock("@/lib/web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/web")>()),
  fetchPage: vi.fn(),
}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

const track = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track,
}));

const email = {
  from: "Dana Reyes <dana@example.com>",
  email: null,
  phone: null,
  to: ["orders@workbot.example"],
  subject: "Chairs arrived broken",
  intent: "complaint",
  actions: ["Send replacements for the 3 broken chairs"],
  urgency: "high",
};

const reading = JSON.stringify({
  data: email,
  confidence: Object.keys(email).map((field) => ({ field, score: 0.9 })),
});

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

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** Posts a file under `document` as multipart form data. */
function upload(
  file: File | string,
  headers: Record<string, string> = {},
  field = "document",
) {
  const form = new FormData();
  form.set(field, file);
  return POST(
    new Request("http://localhost/api/documents", {
      method: "POST",
      headers,
      body: form,
    }),
  );
}

const pdf = () =>
  new File(["%PDF-1.7 Invoice"], "acme-INV-4471.pdf", {
    type: "application/pdf",
  });

let model: MockLanguageModelV4;

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await asOwner("truncate rate_limits");
  vi.mocked(currentUser).mockResolvedValue(ana);
  vi.mocked(canRun).mockReturnValue(true);
  vi.mocked(fetchPage).mockRejectedValue(new Error("fetch failed"));
  model = scripted('{"kind":"email","confidence":0.95}', reading);
  small.model = model;
  small.tasks = [];
  track.mockClear();
  vi.mocked(takeRateLimit).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(console.error).mockRestore();
});

describe("POST /api/documents", () => {
  it("answers 201 with the request a text filed and the document, on the small model", async () => {
    const response = await post({ text: "Hi, the chairs arrived broken." });

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { request, document } = PostDocumentsResponse.parse(
      await response.json(),
    );
    expect(request).toMatchObject({
      title: "Chairs arrived broken",
      team: "support",
      priority: "high",
    });
    expect(document).toMatchObject({
      requestId: request.id,
      kind: "email",
      name: "Text",
      data: email,
      review: [],
    });
    expect(await listRequests()).toEqual([request]);
    expect(small.tasks).toEqual(["triage", "extract"]);
    expect(track).toHaveBeenCalledWith(
      "request_submitted",
      expect.objectContaining({ team: "support", channel: "document" }),
    );
  });

  it("charges its model calls to the caller", async () => {
    await asOwner("truncate traces");
    small.model = traced(model);

    await post({ text: "Hi, the chairs arrived broken." });

    expect(
      await query("select person, name, prompt from traces order by seq"),
    ).toEqual([
      {
        person: "ana@example.com",
        name: "classify",
        prompt: "workbot/classify@1",
      },
      {
        person: "ana@example.com",
        name: "extract",
        prompt: "workbot/extract@2",
      },
    ]);
  });

  it("files a PDF sent as form data, under its name, as a file part", async () => {
    const response = await upload(pdf());

    expect(response.status).toBe(201);
    const { request, document } = PostDocumentsResponse.parse(
      await response.json(),
    );
    expect(document.name).toBe("acme-INV-4471.pdf");
    expect(await listDocuments(request.id)).toEqual([document]);
    const sent = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(sent).toContain('"type":"file"');
    expect(sent).toContain("application/pdf");
  });

  it("answers 401 before reading the body when no one is signed in", async () => {
    vi.mocked(currentUser).mockResolvedValueOnce(null);

    const response = await post("not json");

    expect(response.status).toBe(401);
    UnauthorizedDocumentsResponse.parse(await response.json());
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it.each([
    ["no text", {}],
    ["empty text", { text: "   " }],
    ["text over 20,000 characters", { text: "a".repeat(20_001) }],
    ["text and a URL", { text: "Hi", url: "https://example.com" }],
    ["a URL that isn't one", { url: "nope" }],
    ["a file: URL", { url: "file:///etc/passwd" }],
    ["an internal URL", { url: "http://169.254.169.254/latest" }],
    ["localhost", { url: "http://localhost:3000/" }],
  ])("answers 400 for %s, without calling the model", async (_, body) => {
    const response = await post(body);

    expect(response.status).toBe(400);
    InvalidDocumentsResponse.parse(await response.json());
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(takeRateLimit).not.toHaveBeenCalled();
  });

  it.each([
    ["no file", () => upload("text", {}, "other")],
    ["a field that isn't a file", () => upload("text")],
    [
      "an empty file",
      () => upload(new File([], "a.pdf", { type: "application/pdf" })),
    ],
    [
      "another type",
      () => upload(new File(["<p>"], "a.html", { type: "text/html" })),
    ],
    [
      "a file over 4 MB",
      () =>
        upload(
          new File([new Uint8Array(maxUploadBytes + 1)], "a.pdf", {
            type: "application/pdf",
          }),
        ),
    ],
  ])("answers 400 for %s, without calling the model", async (_, send) => {
    const response = await send();

    expect(response.status).toBe(400);
    InvalidDocumentsResponse.parse(await response.json());
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("answers 413 for a form far over 4 MB, unread", async () => {
    const response = await upload(
      new File([new Uint8Array(maxUploadBytes + 100_000)], "a.pdf", {
        type: "application/pdf",
      }),
    );

    expect(response.status).toBe(413);
    RejectedDocumentsResponse.parse(await response.json());
  });

  it("answers 403 for a form a browser sent from another site", async () => {
    const response = await upload(pdf(), { "Sec-Fetch-Site": "cross-site" });

    expect(response.status).toBe(403);
    RejectedDocumentsResponse.parse(await response.json());
    expect(await listRequests()).toEqual([]);
  });

  it("answers 415 for a body that is neither JSON nor a form", async () => {
    const response = await post("text=hi", {
      "Content-Type": "application/x-www-form-urlencoded",
    });

    expect(response.status).toBe(415);
  });

  it.each([
    [
      "a query string and a fragment",
      "https://files.example.com/inv/4471.html?token=s3cret&x=1#top",
      "https://files.example.com/inv/4471.html",
    ],
    [
      "a username and a password",
      "https://ana:hunter2@files.example.com/inv/4471.html",
      "https://files.example.com/inv/4471.html",
    ],
  ])(
    "names a document filed from an address with %s by its origin and path",
    async (_, url, name) => {
      vi.mocked(fetchPage).mockResolvedValue({
        url,
        html: "Hi, the chairs arrived broken.",
        isHtml: false,
        truncated: false,
      });

      const response = await post({ url });

      expect(response.status).toBe(201);
      expect(vi.mocked(fetchPage).mock.calls[0][0]).toBe(url);
      const { document } = PostDocumentsResponse.parse(await response.json());
      expect(document.name).toBe(name);
      const rows = await query(
        "select to_jsonb(r)::text as r from requests r union all select to_jsonb(d)::text from documents d",
      );
      expect(JSON.stringify(rows)).not.toMatch(/s3cret|hunter2|token=/);
    },
  );

  it("answers 400 for a page that can't be read, at path url", async () => {
    // A public name that never resolves.
    const response = await post({ url: "https://workbot-test.invalid/" });

    expect(response.status).toBe(400);
    const body = InvalidDocumentsResponse.parse(await response.json());
    expect(body.issues[0].path).toEqual(["url"]);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await listRequests()).toEqual([]);
  });

  it.each([
    ["text", () => post({ text: "Q3 planning notes" }), "text"],
    ["a file", () => upload(pdf()), "document"],
  ])(
    "answers 400 at its field and files nothing when %s fits none of the kinds",
    async (_, send, field) => {
      const refusing = scripted('{"kind":"none","confidence":0.9}');
      small.model = refusing;

      const response = await send();

      expect(response.status).toBe(400);
      expect(InvalidDocumentsResponse.parse(await response.json())).toEqual({
        error: "Invalid request",
        issues: [
          {
            path: [field],
            message:
              "WorkBot files invoices, emails, letters and job postings. This doesn't look like one.",
          },
        ],
      });
      expect(refusing.doGenerateCalls).toHaveLength(1);
      expect(await listRequests()).toEqual([]);
      expect(track).not.toHaveBeenCalled();
    },
  );

  it("answers 502 and files nothing when the model's reading doesn't fit", async () => {
    small.model = scripted('{"kind":"email","confidence":0.95}', '{"data":{}}');

    const response = await post({ text: "Hi" });

    expect(response.status).toBe(502);
    BadReadingDocumentsResponse.parse(await response.json());
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("answers 503 without a model key, and when the model doesn't answer", async () => {
    vi.mocked(canRun).mockReturnValueOnce(false);
    let response = await post({ text: "Hi" });
    expect(response.status).toBe(503);
    expect(UnavailableDocumentsResponse.parse(await response.json())).toEqual({
      error: "The model isn't available",
    });

    small.model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });
    response = await post({ text: "Hi" });
    expect(response.status).toBe(503);
    expect(UnavailableDocumentsResponse.parse(await response.json())).toEqual({
      error: "The model didn't answer",
    });
    expect(await listRequests()).toEqual([]);
  });

  it("answers 429 once the limit shared with the form is spent", async () => {
    for (let i = 0; i < requestCreationLimit.limit; i++) {
      await takeRateLimit(requestCreationLimit, ana.email);
    }

    const response = await post({ text: "Hi" });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toMatch(/^\d+$/);
    TooManyDocumentsResponse.parse(await response.json());
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
