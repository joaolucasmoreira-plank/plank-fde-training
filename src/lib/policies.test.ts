import { describe, expect, it } from "vitest";

import { owners } from "./knowledge";
import {
  getPolicy,
  listPolicies,
  loadPolicies,
  validatePolicies,
} from "./policies";
import { policySlugs } from "./policy-slugs";

const valid = (title: string) => `---
title: ${title}
owner: Operations
updated: 2026-08-12
summary: How to book work travel.
---

Book through the portal.

## Booking business travel early

Book 2 weeks ahead.

## Booking ${title.toLowerCase()} hotels

Stay near the office.
`;

describe("the company policies", () => {
  it("are one valid policy per slug, sorted by title", () => {
    const policies = loadPolicies();
    expect(policies).toHaveLength(policySlugs.length);
    expect(policies).toHaveLength(8);
    const titles = policies.map((policy) => policy.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    for (const policy of policies) {
      expect(owners).toContain(policy.owner);
      expect(policy).not.toHaveProperty("section");
      expect(policy.body.length).toBeGreaterThan(0);
    }
  });

  it("list without their bodies", () => {
    const [first] = listPolicies();
    expect(first).not.toHaveProperty("body");
    expect(first).toMatchObject({ slug: "customer-refunds", owner: "Support" });
  });

  it("are found by slug, and an unknown slug is null", () => {
    expect(getPolicy("expense-reimbursement")?.title).toBe(
      "Expense reimbursement",
    );
    expect(getPolicy("nope")).toBeNull();
    expect(getPolicy("../package")).toBeNull();
  });

  it("don't include documents from the other sections", () => {
    expect(getPolicy("laptop-setup")).toBeNull();
    expect(getPolicy("faq-expenses")).toBeNull();
  });
});

describe("validatePolicies", () => {
  it("reads each file as a document of the policies section", () => {
    expect(
      validatePolicies(
        [{ slug: "travel-booking", source: valid("Travel booking") }],
        ["travel-booking"],
      ),
    ).toEqual([
      {
        slug: "travel-booking",
        title: "Travel booking",
        owner: "Operations",
        updated: "2026-08-12",
        summary: "How to book work travel.",
        body: expect.stringContaining("## Booking business travel early"),
      },
    ]);
  });

  it("rejects an invalid policy, naming the file", () => {
    expect(() =>
      validatePolicies(
        [
          {
            slug: "travel-booking",
            source: valid("Travel booking").replace("Operations", "Marketing"),
          },
        ],
        ["travel-booking"],
      ),
    ).toThrow('Invalid document "policies/travel-booking.md"');
  });

  it("rejects two policies with the same title", () => {
    expect(() =>
      validatePolicies(
        [
          { slug: "a", source: valid("Travel booking") },
          { slug: "b", source: valid("Travel booking") },
        ],
        ["a", "b"],
      ),
    ).toThrow('duplicate title "Travel booking"');
  });

  it("rejects files that don't match the slug list Proxy uses", () => {
    expect(() =>
      validatePolicies(
        [{ slug: "travel-booking", source: valid("Travel booking") }],
        ["other"],
      ),
    ).toThrow("don't match src/lib/policy-slugs.ts");
  });
});
