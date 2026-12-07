import { describe, expect, it } from "vitest";

import { splitFrontMatter } from "./front-matter";

describe("splitFrontMatter", () => {
  it("reads flat key: value pairs and returns the body after them", () => {
    const { data, body } = splitFrontMatter(
      '---\ntitle: Travel\nowner: "Operations"\n---\n\nBody text\n',
    );
    expect(data).toEqual({ title: "Travel", owner: "Operations" });
    expect(body).toBe("\nBody text\n");
  });

  it("only strips quotes that wrap the whole value", () => {
    const { data } = splitFrontMatter(
      `---\na: "quoted"\nb: 'single'\nc: "a" and "b"\n---\n`,
    );
    expect(data).toEqual({ a: "quoted", b: "single", c: '"a" and "b"' });
  });

  it("accepts a file that ends right after the closing ---", () => {
    expect(splitFrontMatter("---\ntitle: Travel\n---")).toEqual({
      data: { title: "Travel" },
      body: "",
    });
  });

  it("keeps colons inside values", () => {
    const { data } = splitFrontMatter("---\nsummary: Rule: be kind\n---\n");
    expect(data.summary).toBe("Rule: be kind");
  });

  it("throws when the front matter is missing, malformed or repeats a key", () => {
    expect(() => splitFrontMatter("# No front matter")).toThrow(
      "Missing front matter",
    );
    expect(() =>
      splitFrontMatter("---\ntitle: Travel\n---extra\nBody"),
    ).toThrow("Missing front matter");
    expect(() => splitFrontMatter("---\nnot a pair\n---\n")).toThrow(
      'Invalid front matter line: "not a pair"',
    );
    expect(() => splitFrontMatter("---\na: 1\na: 2\n---\n")).toThrow(
      'Duplicate front matter key "a"',
    );
  });
});
