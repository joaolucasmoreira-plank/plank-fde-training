import { describe, expect, it, vi } from "vitest";

import {
  batchesOf,
  EMBEDDING_DIMENSIONS,
  VOYAGE_BATCH,
  VOYAGE_BATCH_CHARACTERS,
  voyageEmbedder,
} from "./embeddings";

const vector = (n: number) => new Array(EMBEDDING_DIMENSIONS).fill(n);

/** A Voyage answer with one embedding per text, each filled with its index. */
const answer = (count: number) =>
  Response.json({
    data: Array.from({ length: count }, (_, index) => ({
      index,
      embedding: vector(index),
    })),
  });

/** A fetch that answers each request with one embedding per input text. */
const echoFetch = () =>
  vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const { input } = JSON.parse(String(init?.body)) as { input: string[] };
    return answer(input.length);
  });

const sentBodies = (fetch: ReturnType<typeof echoFetch>) =>
  fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));

describe("voyageEmbedder", () => {
  it("is undefined without a key", () => {
    expect(voyageEmbedder({ apiKey: undefined })).toBeUndefined();
    expect(voyageEmbedder({ apiKey: "" })).toBeUndefined();
  });

  it("sends voyage-3.5, the kind and 1,024 dimensions, with the key as a bearer token", async () => {
    const fetch = echoFetch();
    const embedder = voyageEmbedder({ apiKey: "pa-test", fetch })!;
    expect(embedder.model).toBe("voyage-3.5");

    const embeddings = await embedder.embed(["a", "b"], "query");
    expect(embeddings).toEqual([vector(0), vector(1)]);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.voyageai.com/v1/embeddings");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer pa-test",
    );
    expect(sentBodies(fetch)).toEqual([
      {
        input: ["a", "b"],
        model: "voyage-3.5",
        input_type: "query",
        output_dimension: 1024,
      },
    ]);
  });

  it("puts embeddings back in the texts' order, whatever order Voyage sends them in", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        data: [
          { index: 1, embedding: vector(1) },
          { index: 0, embedding: vector(0) },
        ],
      }),
    );
    const embedder = voyageEmbedder({ apiKey: "pa-test", fetch })!;
    expect(await embedder.embed(["a", "b"], "document")).toEqual([
      vector(0),
      vector(1),
    ]);
  });

  it("sends many texts in batches and returns their embeddings in order", async () => {
    const fetch = echoFetch();
    const embedder = voyageEmbedder({ apiKey: "pa-test", fetch })!;
    const texts = Array.from({ length: VOYAGE_BATCH + 2 }, (_, i) => `t${i}`);
    const embeddings = await embedder.embed(texts, "document");
    expect(embeddings).toHaveLength(texts.length);
    expect(sentBodies(fetch).map((body) => body.input.length)).toEqual([
      VOYAGE_BATCH,
      2,
    ]);
    expect(embeddings[VOYAGE_BATCH]).toEqual(vector(0));
  });

  it("waits and tries again after a 429, using Retry-After", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("slow down", {
          status: 429,
          headers: { "retry-after": "2" },
        }),
      )
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
      .mockResolvedValueOnce(answer(1));
    const sleep = vi.fn(async () => {});
    const embedder = voyageEmbedder({ apiKey: "pa-test", fetch, sleep })!;
    expect(await embedder.embed(["a"], "document")).toEqual([vector(0)]);
    expect(sleep.mock.calls).toEqual([[2000], [60_000]]);
  });

  it("gives up after 6 rate-limited attempts", async () => {
    const fetch = vi.fn(
      async () => new Response("too many requests", { status: 429 }),
    );
    const embedder = voyageEmbedder({
      apiKey: "pa-test",
      fetch,
      sleep: async () => {},
    })!;
    await expect(embedder.embed(["a"], "document")).rejects.toThrow(
      "Voyage AI answered 429: too many requests",
    );
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it("tries a question once, without waiting, when Voyage rate-limits it", async () => {
    const fetch = vi.fn(
      async () => new Response("too many requests", { status: 429 }),
    );
    const sleep = vi.fn(async () => {});
    const embedder = voyageEmbedder({ apiKey: "pa-test", fetch, sleep })!;
    await expect(embedder.embed(["a question"], "query")).rejects.toThrow(
      "Voyage AI answered 429",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("throws with Voyage's status and message on another error", async () => {
    const fetch = vi.fn(
      async () => new Response("Provided API key is invalid.", { status: 401 }),
    );
    const embedder = voyageEmbedder({ apiKey: "pa-test", fetch })!;
    await expect(embedder.embed(["a"], "document")).rejects.toThrow(
      "Voyage AI answered 401: Provided API key is invalid.",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["too few embeddings", { data: [] }, "sent 0 embeddings for 1 texts"],
    ["no data", {}, "sent no embeddings"],
    [
      "a repeated index",
      {
        data: [
          { index: 0, embedding: vector(0) },
          { index: 0, embedding: vector(0) },
        ],
      },
      "sent 2 embeddings for 1 texts",
    ],
    [
      "an index out of range",
      { data: [{ index: 3, embedding: vector(0) }] },
      "invalid index",
    ],
    [
      "a short embedding",
      { data: [{ index: 0, embedding: [0.1, 0.2] }] },
      "isn't 1024 numbers",
    ],
    [
      "a number that isn't finite",
      { data: [{ index: 0, embedding: [...vector(0).slice(1), null] }] },
      "isn't 1024 numbers",
    ],
  ])("rejects an answer with %s", async (_, body, message) => {
    const embedder = voyageEmbedder({
      apiKey: "pa-test",
      fetch: vi.fn(async () => Response.json(body)),
    })!;
    await expect(embedder.embed(["a"], "document")).rejects.toThrow(message);
  });
});

describe("batchesOf", () => {
  it("keeps a batch under the character limit, and sends a longer text alone", () => {
    const half = "x".repeat(VOYAGE_BATCH_CHARACTERS / 2);
    const long = "y".repeat(VOYAGE_BATCH_CHARACTERS + 1);
    expect(
      batchesOf([half, half, "z", long, "z"]).map((batch) =>
        batch.map((text) => text.length),
      ),
    ).toEqual([[half.length, half.length], [1], [long.length], [1]]);
  });

  it("has no batches for no texts", () => {
    expect(batchesOf([])).toEqual([]);
  });
});
