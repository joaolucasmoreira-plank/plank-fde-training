import { describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embeddings";
import { chunksOf, find, indexKnowledge, loadKnowledge } from "./knowledge";

// The real knowledge base, through find. This file's database starts with an
// empty chunks table, so the first find builds the index.

describe("find over the real knowledge base", () => {
  const chunks = loadKnowledge().flatMap(chunksOf).length;

  it("builds the index on the first search, then matches words", async () => {
    const [{ before }] = await query<{ before: number }>(
      "select count(*)::int as before from chunks",
    );
    expect(before).toBe(0);

    const { mode, hits } = await find("How do I connect to the VPN?");
    expect(mode).toBe("words");
    expect(hits[0].path).toBe("it/vpn-access");
    expect(hits.length).toBeLessThanOrEqual(5);

    const [{ after }] = await query<{ after: number }>(
      "select count(*)::int as after from chunks",
    );
    expect(after).toBe(chunks);
  });

  it("leaves a table that has chunks as it is", async () => {
    await query("delete from chunks where path = 'it/vpn-access'");
    await find("vpn");
    const [{ count }] = await query<{ count: number }>(
      "select count(*)::int as count from chunks where path = 'it/vpn-access'",
    );
    expect(count).toBe(0);
    // Put it back for the tests below.
    await indexKnowledge();
  });

  it("searches only the allowed sections", async () => {
    const { hits } = await find("expense claim receipts", undefined, ["faq"]);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => hit.section === "faq")).toBe(true);
  });

  it("rejects an unknown section before searching", async () => {
    await expect(find("vpn", undefined, ["legal"])).rejects.toThrow(
      'Unknown section "legal"',
    );
  });

  it("matches words, saying so, when given an embedder over an index built without embeddings", async () => {
    const embedder: Embedder = {
      model: "never",
      embed: vi.fn(async (texts: readonly string[]) =>
        texts.map(() => new Array(EMBEDDING_DIMENSIONS).fill(0.1)),
      ),
    };
    const { mode, reason, hits } = await find(
      "How many days of annual leave do I get?",
      embedder,
    );
    expect(mode).toBe("words");
    expect(reason).toBe(
      `${chunks} of ${chunks} chunks in the index have no embedding, so this search matched words. Run pnpm knowledge:index with VOYAGE_API_KEY set to embed them.`,
    );
    // The index was built in the first test; this search didn't embed it.
    expect(embedder.embed).not.toHaveBeenCalled();
    expect(hits.some((hit) => hit.section === "people")).toBe(true);
  });
});
