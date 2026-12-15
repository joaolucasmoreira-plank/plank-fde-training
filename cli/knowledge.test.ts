import { describe, expect, it } from "vitest";

import { indexLine, parseIndexArgs } from "./knowledge.ts";

describe("parseIndexArgs", () => {
  it("reads --force", () => {
    expect(parseIndexArgs([])).toEqual({ force: false });
    expect(parseIndexArgs(["--force"])).toEqual({ force: true });
  });

  it("rejects anything else, saying how to use it", () => {
    expect(() => parseIndexArgs(["--forse"])).toThrow(
      "Unknown argument --forse. Usage: pnpm knowledge:index [--force]",
    );
  });
});

describe("indexLine", () => {
  const report = {
    documents: 52,
    chunks: 241,
    indexed: 52,
    removed: 0,
    embedded: true,
  };

  it("reports the documents, chunks and embeddings", () => {
    expect(indexLine(report, "voyage-3.5")).toBe(
      "Indexed 52 documents in 241 chunks (52 written, 0 removed), with voyage-3.5 embeddings: search compares meanings.",
    );
  });

  it("says search matches words without a key", () => {
    expect(indexLine({ ...report, embedded: false })).toBe(
      "Indexed 52 documents in 241 chunks (52 written, 0 removed), without embeddings (VOYAGE_API_KEY isn't set): search matches words.",
    );
  });

  it("says search matches words without a key, even when embeddings are stored", () => {
    expect(indexLine({ ...report, indexed: 0 })).toBe(
      "Indexed 52 documents in 241 chunks (0 written, 0 removed), keeping the stored embeddings, but VOYAGE_API_KEY isn't set: search matches words.",
    );
  });

  it("says so when some chunks still lack embeddings", () => {
    expect(indexLine({ ...report, embedded: false }, "voyage-3.5")).toMatch(
      /but some chunks have no embedding: search matches words\.$/,
    );
  });

  it("writes one document and one chunk in the singular", () => {
    expect(
      indexLine({ ...report, documents: 1, chunks: 1 }, "voyage-3.5"),
    ).toMatch(/^Indexed 1 document in 1 chunk /);
  });
});
