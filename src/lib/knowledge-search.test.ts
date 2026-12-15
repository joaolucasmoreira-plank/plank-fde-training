import { describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embeddings";
import {
  chunksOf,
  find,
  indexKnowledge,
  loadKnowledge,
  MAX_RESULTS,
} from "./knowledge";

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
    expect(hits.length).toBeLessThanOrEqual(MAX_RESULTS);

    const [{ after }] = await query<{ after: number }>(
      "select count(*)::int as after from chunks",
    );
    expect(after).toBe(chunks);
  });

  it("finishes a first build that stopped partway, and changes nothing else", async () => {
    // As if a server stopped after writing some documents, with an edit
    // waiting for pnpm knowledge:index.
    await query("delete from chunks where section = 'people'");
    await query(
      "update chunks set text = 'Old text.' where path = 'it/vpn-access' and position = 0",
    );
    delete (globalThis as { workbotKnowledgeBuild?: unknown })
      .workbotKnowledgeBuild;

    await find("parental leave");
    const [{ total, people, old }] = await query<{
      total: number;
      people: number;
      old: number;
    }>(
      `select count(*)::int as total,
         count(*) filter (where section = 'people')::int as people,
         count(*) filter (where text = 'Old text.')::int as old
       from chunks`,
    );
    expect(total).toBe(chunks);
    expect(people).toBeGreaterThan(0);
    expect(old).toBe(1);
    // Put the edit back for the tests below.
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
