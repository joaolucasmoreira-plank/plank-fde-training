import { describe, expect, it } from "vitest";

import {
  formatExtraction,
  formatUnfit,
  parseExtractArgs,
  sourceFor,
} from "./extraction";

describe("parseExtractArgs", () => {
  it("reads the document and --as", () => {
    expect(parseExtractArgs(["email-1.txt", "--as", "email"])).toEqual({
      target: "email-1.txt",
      kind: "email",
    });
    expect(parseExtractArgs(["--as=invoice", "https://x.test/i"])).toEqual({
      target: "https://x.test/i",
      kind: "invoice",
    });
  });

  it("leaves the kind to the model without --as", () => {
    expect(parseExtractArgs(["email-1.html"])).toEqual({
      target: "email-1.html",
    });
  });

  it.each([
    [[], /Give the file or URL/],
    [["a.txt", "b.txt", "--as", "email"], /one document/],
    [["a.txt", "--as"], /--as takes a kind/],
    [["a.txt", "--as", "memo"], /one of invoice, email, letter, job/],
    [["a.txt", "--as", "email", "--fast"], /Unknown option --fast/],
  ])("refuses %j with the usage line", (argv, reason) => {
    expect(() => parseExtractArgs(argv)).toThrow(reason);
    expect(() => parseExtractArgs(argv)).toThrow(/Usage: pnpm extract/);
  });
});

describe("sourceFor", () => {
  it("reads an http or https address as a page", async () => {
    expect(await sourceFor("https://example.com/a")).toEqual({
      kind: "url",
      url: "https://example.com/a",
    });
  });

  it("reads anything else as a file", async () => {
    await expect(sourceFor("/no/such/file.txt")).rejects.toThrow(/ENOENT/);
  });
});

describe("formatExtraction", () => {
  it("prints the kind, the record, a confidence per field and what to check", () => {
    const text = formatExtraction("email", {
      data: { subject: "Broken chairs", intent: "complaint" },
      confidence: { subject: 0.95, intent: 0.5 },
      review: ["intent"],
      attempts: 2,
    });
    expect(text).toBe(
      [
        "email (2 attempts to fit)",
        JSON.stringify(
          { subject: "Broken chairs", intent: "complaint" },
          null,
          2,
        ),
        "",
        "Confidence:",
        "  subject  0.95",
        "  intent   0.50",
        "",
        "Check: intent.",
      ].join("\n"),
    );
  });

  it("says when there is nothing to check", () => {
    const text = formatExtraction("job", {
      data: { title: "Engineer" },
      confidence: { title: 1 },
      review: [],
      attempts: 1,
    });
    expect(text.startsWith("job\n")).toBe(true);
    expect(text.endsWith("Nothing to check.")).toBe(true);
  });

  it("says when the model told the kind", () => {
    const text = formatExtraction(
      "email",
      { data: {}, confidence: {}, review: [], attempts: 1 },
      true,
    );
    expect(text.startsWith("email (told by the model)\n")).toBe(true);
  });
});

describe("formatUnfit", () => {
  it("says the document fits no kind, with the model's answer", () => {
    expect(formatUnfit({ kind: "letter", confidence: 0.45 })).toBe(
      "Fits none of the 4 kinds (letter at 0.45).",
    );
    expect(formatUnfit({ kind: "none", confidence: 0.9 })).toBe(
      "Fits none of the 4 kinds (none at 0.90).",
    );
  });
});
