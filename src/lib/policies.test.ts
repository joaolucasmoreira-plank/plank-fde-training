import { describe, expect, it } from "vitest";

import {
  getPolicy,
  listPolicies,
  loadPolicies,
  parsePolicy,
  policyOwners,
  validatePolicies,
} from "./policies";
import { policySlugs } from "./policy-slugs";

const valid = `---
title: Travel booking
owner: Operations
updated: 2026-08-12
summary: How to book work travel.
---

Book through the portal.
`;

describe("the company policies", () => {
  it("are one valid policy per slug, sorted by title", () => {
    const policies = loadPolicies();
    expect(policies).toHaveLength(policySlugs.length);
    expect(policies.length).toBeGreaterThanOrEqual(8);
    const titles = policies.map((policy) => policy.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    for (const policy of policies) {
      expect(policyOwners).toContain(policy.owner);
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
});

describe("parsePolicy", () => {
  it("reads the front matter and body", () => {
    expect(parsePolicy("travel-booking", valid)).toEqual({
      slug: "travel-booking",
      title: "Travel booking",
      owner: "Operations",
      updated: "2026-08-12",
      summary: "How to book work travel.",
      body: "Book through the portal.",
    });
  });

  it.each([
    ["an unknown owner", valid.replace("Operations", "Marketing")],
    ["an invalid date", valid.replace("2026-08-12", "12/08/2026")],
    [
      "a missing summary",
      valid.replace("summary: How to book work travel.\n", ""),
    ],
    ["an unknown key", valid.replace("---\n\n", "draft: yes\n---\n\n")],
    ["no body", valid.replace("Book through the portal.\n", "")],
  ])("rejects a policy with %s, naming the file", (_, source) => {
    expect(() => parsePolicy("travel-booking", source)).toThrow(
      'Invalid policy "travel-booking.md"',
    );
  });

  it("rejects a file name that isn't a slug", () => {
    expect(() => parsePolicy("Travel Booking", valid)).toThrow(
      "lowercase words joined by hyphens",
    );
  });
});

describe("validatePolicies", () => {
  it("rejects two policies with the same title", () => {
    expect(() =>
      validatePolicies(
        [
          { slug: "a", source: valid },
          { slug: "b", source: valid },
        ],
        ["a", "b"],
      ),
    ).toThrow('Invalid policy "b.md": duplicate title "Travel booking"');
  });

  it("rejects files that don't match the slug list Proxy uses", () => {
    expect(() =>
      validatePolicies([{ slug: "travel-booking", source: valid }], ["other"]),
    ).toThrow("don't match src/lib/policy-slugs.ts");
  });
});
