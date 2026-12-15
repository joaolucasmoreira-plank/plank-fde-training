import { describe, expect, it } from "vitest";

import {
  formatRecords,
  formatReport,
  maxScrapePages,
  parseScrapeArgs,
  scrapeUsage,
  Supplier,
} from "./suppliers";

describe("Supplier", () => {
  it("takes a supplier with null for what its page doesn't state", () => {
    const record = {
      name: "Acme Plumbing",
      hours: "Mon–Fri 8am–6pm",
      services: null,
      prices: "From $95/hr",
      contact: null,
    };

    expect(Supplier.parse(record)).toEqual(record);
  });

  it("refuses a supplier without a name, or with a missing field", () => {
    expect(
      Supplier.safeParse({
        hours: null,
        services: null,
        prices: null,
        contact: null,
      }).success,
    ).toBe(false);
    expect(Supplier.safeParse({ name: "Acme", hours: null }).success).toBe(
      false,
    );
  });

  it("tells the model to copy each value as written", () => {
    const schema = Supplier.toJSONSchema() as {
      properties: Record<string, { description?: string }>;
    };

    for (const field of ["name", "hours", "services", "prices", "contact"]) {
      expect(schema.properties[field].description).toContain(
        "exactly as the page writes it",
      );
    }
  });
});

describe("parseScrapeArgs", () => {
  it("reads an address, with 1 page by default", () => {
    expect(parseScrapeArgs(["https://example.com"])).toEqual({
      url: "https://example.com",
      pages: 1,
    });
  });

  it.each([
    [["https://example.com", "--pages", "3"]],
    [["--pages", "3", "https://example.com"]],
    [["https://example.com", "--pages=3"]],
  ])("reads --pages in %j", (argv) => {
    expect(parseScrapeArgs(argv)).toEqual({
      url: "https://example.com",
      pages: 3,
    });
  });

  it.each([
    [[], "Give the address"],
    [["a", "b"], "Give one address"],
    [["a", "--pages"], "whole number"],
    [["a", "--pages", "two"], "whole number"],
    [["a", "--pages", "1.5"], "whole number"],
    [["a", "--pages", "0"], "from 1 to"],
    [["a", "--pages", String(maxScrapePages + 1)], "from 1 to"],
    [["a", "--limit", "5"], "Unknown option --limit"],
  ])("refuses %j with the usage line", (argv, problem) => {
    expect(() => parseScrapeArgs(argv)).toThrow(problem);
    expect(() => parseScrapeArgs(argv)).toThrow(scrapeUsage);
  });
});

const acme = {
  name: "Acme",
  hours: null,
  services: "Plumbing",
  prices: null,
  contact: "555-0100",
};

describe("formatRecords", () => {
  it("prints the records as JSON", () => {
    const printed = formatRecords({ items: [acme], pages: [] });

    expect(JSON.parse(printed)).toEqual([acme]);
  });

  it("prints an empty list for no records", () => {
    expect(formatRecords({ items: [], pages: [] })).toBe("[]");
  });
});

describe("formatReport", () => {
  it("says what each page gave, then the tokens and dollars", () => {
    const report = formatReport({
      items: [acme, acme, acme],
      pages: [
        {
          url: "https://a.example/",
          found: 2,
          dropped: 1,
          inputTokens: 20_000,
          outputTokens: 3_000,
        },
        {
          url: "https://a.example/?p=2",
          found: 1,
          dropped: 0,
          inputTokens: 10_000,
          outputTokens: 1_000,
        },
      ],
    });

    expect(report.split("\n")).toEqual([
      "Page 1: https://a.example/: 2 records, 1 left out for not fitting",
      "Page 2: https://a.example/?p=2: 1 record",
      "3 records from 2 pages, 30,000 tokens in and 4,000 out, $0.0050 on claude-haiku-5-5.",
    ]);
  });

  it("says why a page gave no records", () => {
    const report = formatReport({
      items: [],
      pages: [
        {
          url: "https://a.example/",
          found: 0,
          dropped: 0,
          error: "The model's answer wasn't a list of records.",
          inputTokens: 0,
          outputTokens: 0,
        },
      ],
    });

    expect(report.split("\n")[0]).toBe(
      "Page 1: https://a.example/: no records. The model's answer wasn't a list of records.",
    );
  });
});
