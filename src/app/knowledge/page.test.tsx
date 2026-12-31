import type { User } from "@/lib/auth";
import type { ReactNode } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

import KnowledgeDocumentPage from "./[section]/[slug]/page";
import KnowledgePage, { metadata } from "./page";
import { listDocuments } from "@/lib/knowledge";

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({ notFound }));

async function render(page: ReactNode) {
  // A rejected requireUser or notFound would log as a render error: keep it quiet.
  const { prelude } = await prerender(page, { onError: () => {} });
  return new Response(prelude).text();
}

const params = (section: string, slug: string) => ({
  params: Promise.resolve({ section, slug }),
  searchParams: Promise.resolve({}),
});

describe("/knowledge", () => {
  it("lists every document under its section, linking to its page", async () => {
    const markup = await render(<KnowledgePage />);

    expect(requireUser).toHaveBeenLastCalledWith("/knowledge", "viewer");
    expect(metadata.title).toBe("Knowledge base");
    expect(markup).toContain(">Knowledge base</h1>");
    const headings = ["Policies", "Manuals", "IT", "FAQ", "People"].map(
      (heading) => markup.indexOf(`>${heading}</h2>`),
    );
    expect(headings.every((at) => at > 0)).toBe(true);
    expect(headings).toEqual([...headings].sort((a, b) => a - b));

    const documents = listDocuments();
    expect(documents).toHaveLength(52);
    for (const document of documents) {
      expect(markup).toContain(
        `href="/knowledge/${document.path}">${document.title}</a>`,
      );
    }
    expect(markup.match(/<tr/g)).toHaveLength(52 + 5);
    // A document sits under its own section's heading.
    const accessReviews = markup.indexOf('href="/knowledge/it/access-reviews"');
    expect(accessReviews).toBeGreaterThan(headings[2]);
    expect(accessReviews).toBeLessThan(headings[3]);
  });

  it("shows no documents to a visitor, whom requireUser sends to sign in", async () => {
    requireUser.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

    const markup = await render(<KnowledgePage />);

    expect(markup).toContain(">Knowledge base</h1>");
    expect(markup).not.toContain('href="/knowledge/');
  });
});

describe("/knowledge/[section]/[slug]", () => {
  it("renders the document", async () => {
    const markup = await render(
      <KnowledgeDocumentPage {...params("it", "access-reviews")} />,
    );

    expect(requireUser).toHaveBeenLastCalledWith(
      "/knowledge/it/access-reviews",
      "viewer",
    );
    expect(markup).toContain('href="/knowledge"');
    expect(markup).toContain("IT<!-- --> · updated");
    expect(markup).toContain(">2026-10-05</time>");
    expect(markup).toContain(">Access reviews</h1>");
    expect(markup).toContain(
      "How you get access to company systems, how managers review it every quarter",
    );
    expect(markup).toContain(">Requesting access to a company system</h2>");
  });

  it("is not found for a path with no document", async () => {
    for (const [section, slug] of [
      ["it", "nope"],
      ["foo", "bar"],
      ["policies", "access-reviews"],
    ]) {
      notFound.mockClear();
      const markup = await render(
        <KnowledgeDocumentPage {...params(section, slug)} />,
      );
      expect(notFound).toHaveBeenCalled();
      expect(markup).not.toContain("<h1");
    }
  });

  it("shows no document to a visitor", async () => {
    requireUser.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

    const markup = await render(
      <KnowledgeDocumentPage {...params("it", "access-reviews")} />,
    );

    expect(markup).not.toContain("Access reviews");
  });
});
