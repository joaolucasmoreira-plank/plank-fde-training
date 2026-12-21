import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// CI runs with the repository checked out, so every action it uses must be
// the exact code we reviewed: a commit, never a tag or branch that can move.

const root = path.join(import.meta.dirname, "..");
const folder = path.join(root, ".github/workflows");

const uses = readdirSync(folder)
  .filter((file) => /\.ya?ml$/.test(file))
  .flatMap((file) =>
    readFileSync(path.join(folder, file), "utf8")
      .split("\n")
      .filter((line) => /^\s*(-\s+)?uses:/.test(line))
      .map((line) => ({ file, line: line.trim() })),
  );

// `uses: owner/repo@<40 hex> # v1.2.3`
const pinned = /^(-\s+)?uses:\s+[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+#\s+v\d\S*$/;

describe("workflows", () => {
  it("has actions to check", () => {
    expect(uses.length).toBeGreaterThan(0);
  });

  it.each(uses)("$file pins `$line` to a commit", ({ line }) => {
    expect(line).toMatch(pinned);
  });

  it("rejects a tag or a branch", () => {
    expect("uses: actions/checkout@v7").not.toMatch(pinned);
    expect("uses: actions/checkout@main").not.toMatch(pinned);
    expect(
      "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    ).not.toMatch(pinned);
  });
});

describe("dependabot", () => {
  it("updates GitHub Actions once a week, and nothing else", () => {
    const text = readFileSync(
      path.join(root, ".github/dependabot.yml"),
      "utf8",
    );
    expect(text).toMatch(/^version: 2$/m);
    expect([...text.matchAll(/package-ecosystem:\s*(\S+)/g)]).toHaveLength(1);
    expect(text).toMatch(/package-ecosystem:\s*"?github-actions"?\s*$/m);
    expect(text).toMatch(/directory:\s*"\/"\s*$/m);
    expect(text).toMatch(/interval:\s*"?weekly"?\s*$/m);
  });
});
