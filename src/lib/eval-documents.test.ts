import { describe, expect, it } from "vitest";

import { parseExpected, same } from "./eval-documents";

describe("same", () => {
  it("matches numbers and dates exactly", () => {
    expect(same(2592, 2592)).toBe(true);
    expect(same(2592, 2592.01)).toBe(false);
    expect(same(2592, "2592")).toBe(false);
    expect(same("2026-12-02", "2026-12-02")).toBe(true);
    expect(same("2026-12-02", "2026-12-20")).toBe(false);
    expect(same("2026-12-02", "December 2, 2026")).toBe(false);
  });

  it("matches text regardless of case and spacing, and when one holds the other", () => {
    expect(same("Net 30", "net  30")).toBe(true);
    expect(
      same(
        "Harbor Light Electrical",
        "Accounts receivable, Harbor Light Electrical <ar@harborlight.example>",
      ),
    ).toBe(true);
    expect(
      same("Senior Backend Engineer (Payments)", "Senior Backend Engineer"),
    ).toBe(true);
    expect(same("Barista", "Waiter")).toBe(false);
    expect(same("Barista", "")).toBe(false);
  });

  it("matches whole words only, accented letters included", () => {
    expect(same("INV-2026-118", "INV-2026-1184")).toBe(false);
    expect(same("5521", "55")).toBe(false);
    expect(same("Remote", "e")).toBe(false);
    expect(same("Jos", "José")).toBe(false);
    expect(same("José", "Jos")).toBe(false);
    expect(same("José", "Sr. José Ruiz")).toBe(true);
    expect(same(["INV-2026-118"], ["INV-2026-1184"])).toBe(false);
  });

  it("doesn't match part of a longer number", () => {
    expect(same("12.5", "12")).toBe(false);
    expect(same("12.5", "5")).toBe(false);
    expect(same("1,200,000", "1,200")).toBe(false);
    expect(same("INV-2026-1184", "INV-2026")).toBe(false);
    expect(same("2026/0931", "2026")).toBe(false);
    expect(same("5521", "Invoice 5521, 3 pages")).toBe(true);
    expect(same("AB-0457", "0457")).toBe(true);
  });

  it("matches a list with the same items in any order", () => {
    expect(same(["a@x.test", "b@x.test"], ["B@x.test", "a@x.test"])).toBe(true);
    expect(same(["a@x.test", "b@x.test"], ["a@x.test"])).toBe(false);
    expect(same(["a@x.test", "a@x.test"], ["a@x.test", "c@x.test"])).toBe(
      false,
    );
    expect(same([], [])).toBe(true);
  });

  it("matches a list whatever the order when one item holds another", () => {
    const expected = ["Alex", "Alex Smith"];
    expect(same(expected, ["Alex Smith", "Alex Jones"])).toBe(true);
    expect(same(expected, ["Alex Jones", "Alex Smith"])).toBe(true);
    expect(same(expected, ["Alex Smith Jr.", "Alex Jones"])).toBe(true);
    expect(same(expected, ["Alex Jones", "Alex Smith Jr."])).toBe(true);
    expect(same(expected, ["Alex Jones", "Sam Smith"])).toBe(false);
  });

  it("matches an object on the keys the expected one names", () => {
    expect(
      same(
        { description: "Espresso", amount: 14 },
        { description: "Espresso x2", quantity: 2, unitPrice: 7, amount: 14 },
      ),
    ).toBe(true);
    expect(same({ amount: 14 }, { amount: 15 })).toBe(false);
    expect(same({ amount: 14 }, [14])).toBe(false);
  });

  it("matches a null only with a null", () => {
    expect(same(null, null)).toBe(true);
    expect(same(null, "")).toBe(false);
    expect(same(null, 0)).toBe(false);
    expect(same(null, [])).toBe(false);
    expect(same("Net 30", null)).toBe(false);
    expect(same({ min: 19 }, null)).toBe(false);
  });
});

describe("parseExpected", () => {
  const label = {
    kind: "job",
    fields: { title: "Barista", company: "Northwind", workplace: "onsite" },
    source: "golden",
  };

  it("takes a label for each document", () => {
    expect(parseExpected({ "job-1": label }, ["job-1"])).toEqual({
      "job-1": label,
    });
  });

  it.each([
    [{}, /job-1 has no label/],
    [
      { "job-1": label, "job-2": label },
      /job-2 is labeled, but there's no such document/,
    ],
    [{ "job-1": { ...label, kind: "memo" } }, /kind/],
    [
      {
        "job-1": {
          ...label,
          fields: { title: "Barista", vendor: "X", total: 1 },
        },
      },
      /job has no field vendor/,
    ],
    [
      { "job-1": { ...label, fields: { title: "Barista" } } },
      /at least 3 fields/,
    ],
    [{ "job-1": { ...label, notes: "x" } }, /notes/],
    [{ "job-1": { ...label, source: undefined } }, /source/],
    [{ "job-1": { kind: "none", source: "golden", smoke: true } }, /smoke/],
    [{ "job-1": { ...label, kind: "none" } }, /fields/],
  ])("refuses %j", (json, reason) => {
    expect(() => parseExpected(json, ["job-1"])).toThrow(reason);
  });

  it("takes a document labeled none, with no fields to check", () => {
    const none = { "other-1": { kind: "none", source: "golden" } };
    expect(parseExpected(none, ["other-1"])).toEqual(none);
  });
});
