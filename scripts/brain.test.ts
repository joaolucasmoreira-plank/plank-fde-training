import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

// The brain (brain/README.md) is notes for the people and agents who build
// WorkBot. These tests fail when its index or its links go stale.

const brain = path.join(import.meta.dirname, "..", "brain");
const read = (file: string) => readFileSync(path.join(brain, file), "utf8");

const files = readdirSync(brain, { recursive: true, encoding: "utf8" }).filter(
  (file) => file.endsWith(".md"),
);
// An archived note has left the index, but its links still have to work.
const notes = files.filter(
  (file) => file !== "README.md" && !file.startsWith(`archive${path.sep}`),
);

/** The index's rows, `| [Title](path) | What it covers | Reviewed |`. */
const index = [
  ...read("README.md").matchAll(/^\| *\[.+?\]\((.+?)\) *\|.*\|(.*)\|$/gm),
].map(([, note, reviewed]) => ({ note, reviewed: reviewed.trim() }));

/** The files a note links to, without web addresses and #headings. */
const linkedFiles = (file: string) =>
  [...read(file).matchAll(/\]\(([^)]+)\)/g)]
    .map(([, link]) => link.split("#")[0])
    .filter((link) => link !== "" && !/^[a-z]+:/.test(link));

describe("the company brain", () => {
  it("lists every note in the index, once", () => {
    expect(index.map(({ note }) => note).sort()).toEqual(notes.sort());
  });

  it.each(index)("gives $note a valid Reviewed date", ({ reviewed }) => {
    expect(z.iso.date().safeParse(reviewed).success, reviewed).toBe(true);
    // A mistyped year would keep a stale note out of the monthly review.
    expect(Date.parse(reviewed)).toBeLessThanOrEqual(Date.now());
  });

  it.each(files)("links only to files that exist in %s", (file) => {
    const missing = linkedFiles(file).filter(
      (link) => !existsSync(path.join(brain, path.dirname(file), link)),
    );
    expect(missing).toEqual([]);
  });
});
