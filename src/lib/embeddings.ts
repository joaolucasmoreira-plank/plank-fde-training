import "server-only";

// A relative path with its extension: cli/knowledge-index.ts runs this file
// in Node.
import { config } from "./config.ts";

// Embeddings turn a text into numbers, so texts that mean the same thing end
// up close together. The knowledge base stores one per chunk
// (src/lib/knowledge.ts) and compares a question's against them.

/** How many numbers an embedding has: voyage-3.5's default, and the schema's vector(1024). */
export const EMBEDDING_DIMENSIONS = 1024;

/**
 * What a text is for. Voyage embeds a stored chunk ("document") and a
 * question ("query") a little differently, so the two match better.
 */
export type EmbeddingKind = "document" | "query";

/** Turns texts into embeddings of EMBEDDING_DIMENSIONS numbers, in order. */
export type Embedder = {
  /** The model's name, shown when indexing. */
  model: string;
  embed(texts: readonly string[], kind: EmbeddingKind): Promise<number[][]>;
};

const VOYAGE_URL = "https://api.voyageai.com/v1/embeddings";
// Changing the model leaves the stored embeddings from the old one, which
// a question embedded by the new one can't be compared with: run
// pnpm knowledge:index --force after changing it.
const VOYAGE_MODEL = "voyage-3.5";

/** The most texts sent in one request. Voyage takes up to 1,000. */
export const VOYAGE_BATCH = 128;

/**
 * The most characters sent in one request, about 6,000 tokens. An account
 * without a payment method may send 10,000 tokens a minute, so a bigger
 * batch would be refused however long it waited.
 */
export const VOYAGE_BATCH_CHARACTERS = 24_000;

/** How many times a rate-limited request is tried before giving up. */
const ATTEMPTS = 6;

// A question is embedded while someone waits: one try, with a short timeout,
// and search matches words if it fails.
const QUERY_TIMEOUT_MS = 10_000;

export type VoyageOptions = {
  apiKey?: string;
  fetch?: typeof fetch;
  /** Waits before trying a rate-limited request again; tests skip the wait. */
  sleep?: (ms: number) => Promise<void>;
};

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * How long to wait after a 429: Voyage's Retry-After, else a minute, the
 * window its rate limits count in.
 */
function retryDelay(response: Response): number {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds, 60) * 1000
    : 60_000;
}

/**
 * Splits texts into batches of at most VOYAGE_BATCH texts and
 * VOYAGE_BATCH_CHARACTERS characters; a longer text goes alone.
 */
export function batchesOf(texts: readonly string[]): string[][] {
  const batches: string[][] = [];
  let size = Infinity;
  for (const text of texts) {
    const last = batches.at(-1);
    if (
      last === undefined ||
      last.length === VOYAGE_BATCH ||
      size + text.length > VOYAGE_BATCH_CHARACTERS
    ) {
      batches.push([text]);
      size = text.length;
    } else {
      last.push(text);
      size += text.length;
    }
  }
  return batches;
}

/** Checks that Voyage sent one embedding of the right size per text. */
function embeddingsOf(body: unknown, count: number): number[][] {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data) || data.length !== count) {
    throw new Error(
      `Voyage AI sent ${Array.isArray(data) ? data.length : "no"} embeddings for ${count} texts.`,
    );
  }
  const embeddings: number[][] = new Array(count);
  for (const item of data as { index?: unknown; embedding?: unknown }[]) {
    const { index, embedding } = item ?? {};
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= count ||
      embeddings[index] !== undefined
    ) {
      throw new Error("Voyage AI sent an embedding with an invalid index.");
    }
    if (
      !Array.isArray(embedding) ||
      embedding.length !== EMBEDDING_DIMENSIONS ||
      !embedding.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
      throw new Error(
        `Voyage AI sent an embedding that isn't ${EMBEDDING_DIMENSIONS} numbers.`,
      );
    }
    embeddings[index] = embedding;
  }
  return embeddings;
}

/**
 * Voyage AI's voyage-3.5, through its HTTP API, or undefined when there's no
 * VOYAGE_API_KEY. Texts go in batches (batchesOf). A rate-limited batch of
 * documents waits and tries again, up to 6 times in all; a question is tried
 * once, with a 10-second timeout.
 */
export function voyageEmbedder(
  options: VoyageOptions = {},
): Embedder | undefined {
  const apiKey = "apiKey" in options ? options.apiKey : config.voyageApiKey;
  if (apiKey === undefined || apiKey === "") return undefined;
  const fetcher = options.fetch ?? fetch;
  const sleep = options.sleep ?? wait;

  async function embedBatch(
    texts: readonly string[],
    kind: EmbeddingKind,
  ): Promise<number[][]> {
    const query = kind === "query";
    for (let attempt = 1; ; attempt++) {
      const response = await fetcher(VOYAGE_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          input: texts,
          model: VOYAGE_MODEL,
          input_type: kind,
          output_dimension: EMBEDDING_DIMENSIONS,
        }),
        signal: AbortSignal.timeout(query ? QUERY_TIMEOUT_MS : 60_000),
      });
      if (response.status === 429 && !query && attempt < ATTEMPTS) {
        await sleep(retryDelay(response));
        continue;
      }
      if (!response.ok) {
        // Voyage's message says what's wrong, such as a bad key; it never
        // holds the key itself.
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        throw new Error(
          `Voyage AI answered ${response.status}${detail ? `: ${detail}` : ""}`,
        );
      }
      return embeddingsOf(await response.json(), texts.length);
    }
  }

  return {
    model: VOYAGE_MODEL,
    async embed(texts, kind) {
      const embeddings: number[][] = [];
      for (const batch of batchesOf(texts)) {
        embeddings.push(...(await embedBatch(batch, kind)));
      }
      return embeddings;
    },
  };
}
