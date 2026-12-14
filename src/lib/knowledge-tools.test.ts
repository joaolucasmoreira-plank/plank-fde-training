import { describe, expect, it, vi } from "vitest";

import {
  knowledgeTools,
  readPolicy,
  searchKnowledgeBase,
} from "./knowledge-tools.ts";
import type { Policy } from "./policies.ts";

const policies: Policy[] = [
  {
    slug: "customer-refunds",
    title: "Customer refunds",
    owner: "Support",
    updated: "2026-06-30",
    summary: "What support agents can refund.",
    body: "- Refunds up to $200 per order\n- Refunds over $200 go to the support lead",
  },
  {
    slug: "travel-booking",
    title: "Travel booking",
    owner: "Operations",
    updated: "2026-08-12",
    summary: "How to book work travel.",
    body: "Book flights through the portal.",
  },
];

describe("searchKnowledgeBase", () => {
  const search = searchKnowledgeBase(policies);

  it("returns the policies that mention the words, best match first", async () => {
    const matches = JSON.parse(await search.run({ question: "refunds" }));

    expect(matches.map(({ slug }: { slug: string }) => slug)).toEqual([
      "customer-refunds",
    ]);
  });

  it("names the policies when none mentions the words", async () => {
    expect(await search.run({ question: "parking" })).toBe(
      "No policy mentions those words. Try other words. The policies are: customer-refunds, travel-booking.",
    );
  });
});

describe("readPolicy", () => {
  it("returns the policy in full and says which one was read", async () => {
    const onRead = vi.fn();

    expect(
      await readPolicy(policies, onRead).run({ slug: "travel-booking" }),
    ).toBe(
      "# Travel booking\nOwner: Operations. Updated 2026-08-12.\n\nBook flights through the portal.",
    );
    expect(onRead).toHaveBeenCalledExactlyOnceWith("travel-booking");
  });

  it("throws for an unknown slug, naming the policies, and reads nothing", async () => {
    const onRead = vi.fn();

    await expect(
      readPolicy(policies, onRead).run({ slug: "parking" }),
    ).rejects.toThrow(
      'No policy "parking". The policies are: customer-refunds, travel-booking.',
    );
    expect(onRead).not.toHaveBeenCalled();
  });

  it("works without onRead", async () => {
    expect(
      await readPolicy(policies).run({ slug: "customer-refunds" }),
    ).toContain("# Customer refunds");
  });
});

describe("knowledgeTools", () => {
  it("gives both tools, search first", () => {
    expect(knowledgeTools(policies).map(({ name }) => name)).toEqual([
      "search_knowledge_base",
      "read_policy",
    ]);
  });

  it("has object inputs whose shape the Agent SDK's tool() can take", () => {
    const [search, read] = knowledgeTools(policies);

    expect(Object.keys(search.input.shape)).toEqual(["question"]);
    expect(Object.keys(read.input.shape)).toEqual(["slug"]);
  });

  it("passes onRead to read_policy", async () => {
    const onRead = vi.fn();
    const [, read] = knowledgeTools(policies, onRead);

    await read.run({ slug: "customer-refunds" });

    expect(onRead).toHaveBeenCalledWith("customer-refunds");
  });
  it("passes onFound to search_knowledge_base, which hears each policy a search returns", async () => {
    const onFound = vi.fn();
    const [search] = knowledgeTools(policies, undefined, onFound);

    const found = JSON.parse(await search.run({ question: "refund" })) as {
      slug: string;
    }[];

    expect(found.length).toBeGreaterThan(0);
    expect(onFound.mock.calls.map(([slug]) => slug)).toEqual(
      found.map(({ slug }) => slug),
    );
  });
});
