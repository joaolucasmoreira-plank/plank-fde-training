import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import PolicyPage, { generateStaticParams } from "./[slug]/page";
import PoliciesPage from "./page";
import { listPolicies } from "@/lib/policies";
import { policySlugs } from "@/lib/policy-slugs";

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({ notFound }));

const params = (slug: string) => ({
  params: Promise.resolve({ slug }),
  searchParams: Promise.resolve({}),
});

describe("/policies", () => {
  it("lists every policy with its owner and date, linking to its page", () => {
    const markup = renderToStaticMarkup(<PoliciesPage />);

    expect(markup).toContain(">Policies</h1>");
    for (const policy of listPolicies()) {
      expect(markup).toContain(
        `href="/policies/${policy.slug}">${policy.title}</a>`,
      );
      expect(markup).toContain(`>${policy.owner}</td>`);
      expect(markup).toContain(`>${policy.updated}</time>`);
    }
  });
});

describe("/policies/[slug]", () => {
  it("prerenders a page for each policy", () => {
    expect(generateStaticParams()).toHaveLength(policySlugs.length);
  });

  it("renders the policy", async () => {
    const markup = renderToStaticMarkup(
      await PolicyPage(params("customer-refunds")),
    );

    expect(markup).toContain('href="/policies"');
    expect(markup).toContain(">Customer refunds</h1>");
    expect(markup).toContain("Support · updated");
    expect(markup).toContain(">Refunds support agents can approve</h2>");
    expect(markup).toContain(
      '<li class="pl-1">Store credit up to $300 per order</li>',
    );
  });

  it("is a 404 for a slug with no policy", async () => {
    await expect(PolicyPage(params("no-such-policy"))).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(notFound).toHaveBeenCalled();
  });
});
