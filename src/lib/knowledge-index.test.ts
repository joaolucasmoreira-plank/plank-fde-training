import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embeddings";
import {
  chunksOf,
  indexKnowledge,
  parseDocument,
  searchIndex,
  type KnowledgeDocument,
} from "./knowledge";

// Each test file has its own in-memory database, so these documents are the
// only ones in its chunks table.

const doc = (
  section: KnowledgeDocument["section"],
  slug: string,
  title: string,
  sections: Record<string, string>,
  opening = "An opening paragraph.",
) =>
  parseDocument(
    section,
    slug,
    `---
title: ${title}
owner: Operations
updated: 2026-08-12
summary: A test document.
---

${opening}
${Object.entries(sections)
  .map(([heading, text]) => `\n## ${heading}\n\n${text}\n`)
  .join("")}`,
  );

const vpn = doc("it", "vpn", "Company VPN", {
  "Connecting to the company VPN": "Open the VPN app and sign in.",
  "Fixing a slow VPN connection": "Restart the VPN app, then your router.",
});
const expenses = doc("manuals", "expenses", "Expense claims", {
  "Submitting an expense claim": "Upload receipts within 30 days.",
  "Expense claims for travel": "Flights, hotels and trains count as travel.",
});
const travel = doc("faq", "travel", "Travel questions", {
  "Who books hotels for business travel?": "Operations books every hotel.",
  "Can I fly business class on a trip?": "Only on flights over 8 hours.",
});

/**
 * An embedder that turns a text into its words: each word lights up one
 * number, so texts that share words are close, as Voyage's texts that share
 * meaning are.
 */
function wordsEmbedder(): Embedder & { embed: ReturnType<typeof vi.fn> } {
  const embedOne = (text: string) => {
    const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
      let bucket = 0;
      for (const char of word)
        bucket = (bucket * 31 + char.charCodeAt(0)) % EMBEDDING_DIMENSIONS;
      vector[bucket] += 1;
    }
    // A text with no words still needs a direction.
    vector[0] += 0.01;
    return vector;
  };
  return {
    model: "words",
    embed: vi.fn(async (texts: readonly string[]) => texts.map(embedOne)),
  };
}

const rows = () =>
  query<{
    path: string;
    position: number;
    heading: string | null;
    embedded: boolean;
  }>(
    `select path, position, heading, embedding is not null as embedded
     from chunks order by path, position`,
  );

beforeEach(async () => {
  await query("delete from chunks");
});

describe("indexKnowledge", () => {
  it("writes every chunk of every document, with no embeddings without an embedder", async () => {
    const report = await indexKnowledge(undefined, {
      documents: [vpn, expenses],
    });
    expect(report).toEqual({
      documents: 2,
      chunks: 6,
      indexed: 2,
      removed: 0,
      embedded: false,
    });
    expect(await rows()).toEqual([
      { path: "it/vpn", position: 0, heading: null, embedded: false },
      {
        path: "it/vpn",
        position: 1,
        heading: "Connecting to the company VPN",
        embedded: false,
      },
      {
        path: "it/vpn",
        position: 2,
        heading: "Fixing a slow VPN connection",
        embedded: false,
      },
      { path: "manuals/expenses", position: 0, heading: null, embedded: false },
      {
        path: "manuals/expenses",
        position: 1,
        heading: "Submitting an expense claim",
        embedded: false,
      },
      {
        path: "manuals/expenses",
        position: 2,
        heading: "Expense claims for travel",
        embedded: false,
      },
    ]);
  });

  it("leaves unchanged documents alone on a second run", async () => {
    await indexKnowledge(undefined, { documents: [vpn, expenses] });
    const report = await indexKnowledge(undefined, {
      documents: [vpn, expenses],
    });
    expect(report).toMatchObject({ chunks: 6, indexed: 0, removed: 0 });
  });

  it("replaces an edited document's chunks and leaves the others", async () => {
    const embedder = wordsEmbedder();
    await indexKnowledge(embedder, { documents: [vpn, expenses] });
    embedder.embed.mockClear();

    // One heading fewer: its last chunk must go.
    const edited = doc(
      "it",
      "vpn",
      "Company VPN",
      {
        "Connecting to the company VPN": "Open the new VPN app.",
        "Fixing a slow VPN connection": "Call #it-help.",
      },
      "",
    );
    const report = await indexKnowledge(embedder, {
      documents: [edited, expenses],
    });
    expect(report).toMatchObject({ chunks: 5, indexed: 1, embedded: true });
    // Only the edited document's chunks were embedded again.
    expect(embedder.embed).toHaveBeenCalledOnce();
    expect(embedder.embed.mock.calls[0][0]).toHaveLength(2);
    const [{ text }] = await query<{ text: string }>(
      `select text from chunks where path = 'it/vpn' and position = 0`,
    );
    expect(text).toBe("Open the new VPN app.");
    expect((await rows()).filter((row) => row.path === "it/vpn")).toHaveLength(
      2,
    );
  });

  it("deletes the chunks of a document that's gone", async () => {
    await indexKnowledge(undefined, { documents: [vpn, expenses] });
    const report = await indexKnowledge(undefined, { documents: [vpn] });
    expect(report).toMatchObject({ documents: 1, chunks: 3, removed: 3 });
    expect(new Set((await rows()).map((row) => row.path))).toEqual(
      new Set(["it/vpn"]),
    );
  });

  it("embeds an index built without embeddings, once an embedder is given", async () => {
    await indexKnowledge(undefined, { documents: [vpn, expenses] });
    const embedder = wordsEmbedder();
    const report = await indexKnowledge(embedder, {
      documents: [vpn, expenses],
    });
    expect(report).toMatchObject({ indexed: 2, embedded: true });
    expect(embedder.embed).toHaveBeenCalledWith(expect.any(Array), "document");
    expect((await rows()).every((row) => row.embedded)).toBe(true);
  });

  it("writes every document again with force", async () => {
    await indexKnowledge(undefined, { documents: [vpn, expenses] });
    expect(
      await indexKnowledge(undefined, {
        documents: [vpn, expenses],
        force: true,
      }),
    ).toMatchObject({ indexed: 2 });
  });

  it("leaves the table as it was when embedding fails", async () => {
    await indexKnowledge(undefined, { documents: [vpn] });
    const failing: Embedder = {
      model: "failing",
      embed: async () => {
        throw new Error("Voyage AI answered 401");
      },
    };
    await expect(
      indexKnowledge(failing, { documents: [vpn, expenses] }),
    ).rejects.toThrow("Voyage AI answered 401");
    expect(await rows()).toHaveLength(3);
  });

  it("writes a document again when a stopped run left old rows behind", async () => {
    await indexKnowledge(undefined, { documents: [vpn] });
    // As if a run stopped after writing the chunks, before deleting old ones.
    await query(
      `insert into chunks (path, position, section, slug, title, heading, text, hash)
       values ('it/vpn', 3, 'it', 'vpn', 'Company VPN', 'Old heading here', 'Old.', 'old')`,
    );
    expect(await indexKnowledge(undefined, { documents: [vpn] })).toMatchObject(
      { indexed: 1, chunks: 3 },
    );
    expect(await rows()).toHaveLength(3);
  });

  it("writes only documents with no chunks when onlyMissing is set", async () => {
    await indexKnowledge(undefined, { documents: [vpn, expenses] });
    const edited = { ...vpn, body: vpn.body.replace("slow", "sluggish") };
    const report = await indexKnowledge(undefined, {
      documents: [edited, travel],
      onlyMissing: true,
    });
    expect(report).toMatchObject({ indexed: 1, removed: 0 });
    const paths = new Set((await rows()).map((row) => row.path));
    expect(paths).toEqual(
      new Set(["it/vpn", "manuals/expenses", "faq/travel"]),
    );
    expect(
      (await rows()).some((row) => row.heading?.includes("sluggish")),
    ).toBe(false);
  });

  const embeddedCount = async () =>
    (await rows()).filter((row) => row.embedded).length;

  it("keeps stored embeddings when a chunk is written again without an embedder", async () => {
    await indexKnowledge(wordsEmbedder(), { documents: [vpn] });
    await indexKnowledge(undefined, { documents: [vpn], force: true });
    expect(await embeddedCount()).toBe(3);
  });

  it.each([
    ["title", (d: KnowledgeDocument) => ({ ...d, title: "Office VPN" })],
    [
      "heading",
      (d: KnowledgeDocument) => ({
        ...d,
        body: d.body.replace("Fixing a slow VPN", "Fixing a sluggish VPN"),
      }),
    ],
    [
      "text",
      (d: KnowledgeDocument) => ({
        ...d,
        body: d.body.replace("then your router", "then your modem"),
      }),
    ],
  ])(
    "leaves a chunk with no embedding when only its %s changed",
    async (_, edit) => {
      await indexKnowledge(wordsEmbedder(), { documents: [vpn] });
      await indexKnowledge(undefined, { documents: [edit(vpn)], force: true });
      expect(await rows()).toHaveLength(3);
      // A title change reaches every chunk; a heading or text change, its own.
      expect(await embeddedCount()).toBeLessThan(3);
    },
  );

  it.each([
    ["longer", 4],
    ["shorter", 3],
  ])(
    "changes, adds and deletes no row when onlyMissing races a %s stored version",
    async (which, count) => {
      const bigger = {
        ...vpn,
        body: `${vpn.body}\n## Another section\n\nMore words here.\n`,
      };
      const [stored, late] = which === "longer" ? [bigger, vpn] : [vpn, bigger];
      const state = () =>
        query(
          `select path, position, title, heading, text, hash, embedding is not null as embedded
         from chunks order by path, position`,
        );
      let before: unknown[] = [];
      const embedder = wordsEmbedder();
      const embed = wordsEmbedder().embed;
      // The write lands between the first search's read and its write.
      embedder.embed.mockImplementation(async (texts, kind) => {
        await indexKnowledge(wordsEmbedder(), { documents: [stored] });
        before = await state();
        return embed(texts, kind);
      });
      await indexKnowledge(embedder, { documents: [late], onlyMissing: true });
      expect(before).toHaveLength(count);
      expect(await state()).toEqual(before);
    },
  );

  it("keeps the same number of rows when two runs overlap", async () => {
    await Promise.all([
      indexKnowledge(undefined, { documents: [vpn, expenses] }),
      indexKnowledge(undefined, { documents: [vpn, expenses] }),
    ]);
    expect(await rows()).toHaveLength(6);
  });
});

describe("searchIndex by words", () => {
  beforeEach(async () => {
    await indexKnowledge(undefined, { documents: [vpn, expenses, travel] });
  });

  it("matches any of the question's words, the chunks with the most first", async () => {
    const { mode, reason, hits } = await searchIndex(
      "How do I book a hotel for my business travel?",
    );
    expect(mode).toBe("words");
    expect(reason).toBeUndefined();
    // "book", "hotel", "business" and "travel" are all in the first.
    expect(hits[0]).toMatchObject({
      path: "faq/travel",
      heading: "Who books hotels for business travel?",
      section: "faq",
      title: "Travel questions",
      text: "Operations books every hotel.",
    });
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
    // A chunk with just one of the words still matches.
    expect(hits.map((hit) => hit.heading)).toContain(
      "Expense claims for travel",
    );
    expect(hits.length).toBeLessThanOrEqual(5);
  });

  it("searches only the allowed sections", async () => {
    const { hits } = await searchIndex("business travel", undefined, [
      "manuals",
    ]);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => hit.section === "manuals")).toBe(true);
  });

  it("finds nothing for a question with no searchable words", async () => {
    expect((await searchIndex("how is the?!")).hits).toEqual([]);
    expect((await searchIndex("&|!(){}:*'")).hits).toEqual([]);
  });

  it("treats tsquery syntax in the question as plain words", async () => {
    const { hits } = await searchIndex("vpn & !router | 'slow' :*");
    expect(hits[0].heading).toBe("Fixing a slow VPN connection");
  });

  it("finds nothing with no allowed sections, and rejects an unknown one", async () => {
    expect((await searchIndex("vpn", undefined, [])).hits).toEqual([]);
    await expect(searchIndex("vpn", undefined, ["legal"])).rejects.toThrow(
      'Unknown section "legal"',
    );
  });
});

describe("searchIndex by vectors", () => {
  it("compares meanings when every chunk has an embedding", async () => {
    const embedder = wordsEmbedder();
    await indexKnowledge(embedder, { documents: [vpn, expenses, travel] });
    embedder.embed.mockClear();

    const { mode, reason, hits } = await searchIndex(
      "my vpn connection is slow",
      embedder,
    );
    expect(mode).toBe("vector");
    expect(reason).toBeUndefined();
    expect(embedder.embed).toHaveBeenCalledWith(
      ["my vpn connection is slow"],
      "query",
    );
    expect(hits[0].heading).toBe("Fixing a slow VPN connection");
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
    expect(hits[0].score).toBeLessThanOrEqual(1);
    // Every chunk of the 3 documents: fewer than the cap of 10.
    expect(hits).toHaveLength(9);
  });

  it("searches only the allowed sections", async () => {
    const embedder = wordsEmbedder();
    await indexKnowledge(embedder, { documents: [vpn, expenses, travel] });
    const { mode, hits } = await searchIndex("my vpn is slow", embedder, [
      "faq",
      "manuals",
    ]);
    expect(mode).toBe("vector");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => ["faq", "manuals"].includes(hit.section))).toBe(
      true,
    );
  });

  it("matches words, saying why, when given an embedder over an index built without embeddings", async () => {
    await indexKnowledge(undefined, { documents: [vpn, expenses, travel] });
    const embedder = wordsEmbedder();
    const { mode, reason, hits } = await searchIndex("slow vpn", embedder);
    expect(mode).toBe("words");
    expect(reason).toMatch(/^9 of 9 chunks .* pnpm knowledge:index/);
    expect(embedder.embed).not.toHaveBeenCalled();
    expect(hits[0].heading).toBe("Fixing a slow VPN connection");
  });
});

describe("searchIndex's limits", () => {
  it("rejects a question over 1,000 characters before embedding it", async () => {
    const embedder = wordsEmbedder();
    await expect(searchIndex("vpn ".repeat(300), embedder)).rejects.toThrow(
      "The question is 1200 characters; the most is 1000.",
    );
    expect(embedder.embed).not.toHaveBeenCalled();
  });

  it("doesn't embed a question with no letters or digits", async () => {
    const embedder = wordsEmbedder();
    await indexKnowledge(embedder, { documents: [vpn] });
    embedder.embed.mockClear();
    expect(await searchIndex(" ?! ", embedder)).toEqual({
      mode: "vector",
      hits: [],
    });
    expect(embedder.embed).not.toHaveBeenCalled();
  });

  it("matches words when the question can't be embedded, keeping Voyage's message out", async () => {
    await indexKnowledge(wordsEmbedder(), { documents: [vpn, expenses] });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: Embedder = {
      model: "voyage-3.5",
      embed: async () => {
        throw new Error("Voyage AI answered 403: account suspended");
      },
    };
    const { mode, reason, hits } = await searchIndex("slow vpn", failing);
    expect(mode).toBe("words");
    expect(reason).toBe(
      "voyage-3.5 couldn't embed the question, so this search matched words.",
    );
    expect(hits[0].heading).toBe("Fixing a slow VPN connection");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("account suspended"),
    );
    error.mockRestore();
  });
});

describe("chunksOf and the index agree", () => {
  it("writes one row per chunk", async () => {
    await indexKnowledge(undefined, { documents: [travel] });
    expect(await rows()).toHaveLength(chunksOf(travel).length);
  });
});
