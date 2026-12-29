import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RequestDocuments } from "@/components/request-documents";
import type { StoredDocument } from "@/lib/documents";

vi.mock("@/lib/requests/actions", () => ({}));

const document: StoredDocument = {
  id: "0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
  requestId: "5b0c3f1e-6a4d-4a8e-9f2b-1c2d3e4f5a6b",
  name: "acme-INV-4471.pdf",
  kind: "email",
  data: {
    from: "Dana Reyes",
    email: null,
    phone: null,
    to: [],
    subject: "Chairs arrived broken",
    intent: "complaint",
    actions: [],
    urgency: "high",
  },
  confidence: { from: 0.9, subject: 0.5 },
  review: ["subject"],
  createdAt: "2026-12-17T10:05:00.000Z",
};

describe("RequestDocuments", () => {
  it("renders nothing for a request filed another way", () => {
    expect(renderToStaticMarkup(<RequestDocuments documents={[]} />)).toBe("");
  });

  it("shows each document's kind, name, when it was read and its fields", () => {
    const markup = renderToStaticMarkup(
      <RequestDocuments documents={[document]} />,
    );

    expect(markup).toMatch(/<h2[^>]*>Documents<\/h2>/);
    expect(markup).toContain("Check the marked fields.");
    expect(markup).toContain(">Email</span>");
    expect(markup).toContain("acme-INV-4471.pdf</h3>");
    expect(markup).toContain("17 Dec 2026, 10:05 UTC");
    expect(markup).toContain("Chairs arrived broken");
    expect(markup).toMatch(/Subject<span[^>]*>Check<\/span>/);
  });

  it("says why a large invoice's total needs a check", () => {
    const large = {
      ...document,
      kind: "invoice",
      data: { total: 9000 },
      review: ["total"],
    } as unknown as StoredDocument;

    const markup = renderToStaticMarkup(
      <RequestDocuments documents={[large]} />,
    );

    expect(markup).toContain(
      "Over 5,000, so the finance lead should check it.</p>",
    );
  });
});
