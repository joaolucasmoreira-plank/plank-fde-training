import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The docs send the reader from page to page, so a moved page or a renamed
// heading must fail here, not on the reader.

const root = path.join(import.meta.dirname, "..");
const files = [
  "README.md",
  ...["docs", "brain"].flatMap((folder) =>
    readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".md"))
      .map((file) => path.join(folder, file)),
  ),
];

/** A page without its code blocks, where a # or a link means something else. */
const read = (file: string) =>
  readFileSync(path.join(root, file), "utf8").replace(/^```[^]*?^```/gm, "");

/** The #anchors GitHub gives a page's headings. */
function anchors(file: string): Set<string> {
  const seen = new Map<string, number>();
  const found = [...read(file).matchAll(/^#+ (.+)$/gm)].map(([, heading]) => {
    const anchor = heading
      .replace(/\]\([^)]*\)/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    const times = seen.get(anchor) ?? 0;
    seen.set(anchor, times + 1);
    return times === 0 ? anchor : `${anchor}-${times}`;
  });
  return new Set(found);
}

describe("the docs", () => {
  it.each(files)("have no broken link in %s", (file) => {
    const broken = [...read(file).matchAll(/\]\(([^)\s]+)\)/g)]
      .map(([, link]) => link)
      .filter((link) => {
        if (/^[a-z]+:/.test(link)) return false;
        const [to, anchor] = link.split("#");
        const target = to ? path.join(path.dirname(file), to) : file;
        if (!existsSync(path.join(root, target))) return true;
        return (
          anchor !== undefined &&
          target.endsWith(".md") &&
          !anchors(target).has(anchor)
        );
      });
    expect(broken).toEqual([]);
  });
});
