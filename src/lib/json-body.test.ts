import { describe, expect, it } from "vitest";
import { readForm, readJson } from "./json-body";

const json = { "content-type": "application/json" };

function post(body: BodyInit | null, headers: Record<string, string> = json) {
  return new Request("http://localhost/api/x", {
    method: "POST",
    headers,
    body,
  });
}

/** A body that sends one chunk and then fails, as a dropped connection does. */
function failing() {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"a":'));
    },
    pull() {
      throw new Error("connection dropped");
    },
  });
}

function streamed(
  stream: ReadableStream<Uint8Array>,
  headers: Record<string, string>,
) {
  return new Request("http://localhost/api/x", {
    method: "POST",
    headers,
    body: stream,
    duplex: "half",
  } as RequestInit);
}

async function refusal(result: { ok: boolean; response?: Response }) {
  expect(result.ok).toBe(false);
  const response = result.response!;
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, body: await response.json() };
}

describe("readJson", () => {
  it("refuses invalid UTF-8 as invalid JSON", async () => {
    const bytes = new Uint8Array([0x22, 0x43, 0x61, 0x66, 0xe9, 0x22]);
    const { status, body } = await refusal(await readJson(post(bytes), 100));
    expect(status).toBe(400);
    expect(body).toEqual({
      error: "Invalid request",
      issues: [{ path: [], message: "Body must be valid JSON" }],
    });
  });

  it("reads a byte order mark, accents and an emoji", async () => {
    const text = JSON.stringify({ name: "Café 🚀" });
    const bytes = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode(text),
    ]);
    expect(await readJson(post(bytes), 100)).toEqual({
      ok: true,
      body: { name: "Café 🚀" },
    });
  });

  it("refuses a body whose stream fails partway", async () => {
    const result = await readJson(streamed(failing(), json), 100);
    expect((await refusal(result)).status).toBe(400);
  });

  it("refuses a body over the limit with a Content-Length", async () => {
    const result = await readJson(
      post('{"a":"xxxxxxxxxx"}', { ...json, "content-length": "18" }),
      10,
    );
    expect((await refusal(result)).status).toBe(413);
  });

  it("refuses a body over the limit without a Content-Length", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":"xxxxxxxxxx"}'));
        controller.close();
      },
    });
    const result = await readJson(streamed(stream, json), 10);
    expect((await refusal(result)).status).toBe(413);
  });

  it("refuses a body over the limit when Content-Length is too low", async () => {
    const result = await readJson(
      post('{"a":"xxxxxxxxxx"}', { ...json, "content-length": "2" }),
      10,
    );
    expect((await refusal(result)).status).toBe(413);
  });

  it("refuses another content type", async () => {
    const result = await readJson(
      post("{}", { "content-type": "text/plain" }),
      100,
    );
    expect((await refusal(result)).status).toBe(415);
  });
});

describe("readForm", () => {
  const form = { "content-type": "multipart/form-data; boundary=x" };

  it("refuses a form from another site", async () => {
    const result = await readForm(
      post("", { ...form, "sec-fetch-site": "cross-site" }),
      100,
    );
    expect((await refusal(result)).status).toBe(403);
  });

  it("refuses another content type", async () => {
    const result = await readForm(post("{}"), 100);
    expect((await refusal(result)).status).toBe(415);
  });

  it("refuses a body over the limit", async () => {
    const result = await readForm(post("x".repeat(50), form), 10);
    expect((await refusal(result)).status).toBe(413);
  });

  it("refuses a body whose stream fails partway", async () => {
    const result = await readForm(streamed(failing(), form), 100);
    expect((await refusal(result)).status).toBe(400);
  });
});
