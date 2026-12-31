import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RequestResearch } from "@/components/request-research";
import type { Report } from "@/lib/reports";
import type { WorkRequest } from "@/lib/requests/model";

// The form's action is investigateRequest bound to the request's id.
const bind = vi.hoisted(() => vi.fn(() => async () => ({})));
vi.mock("@/lib/requests/actions", () => ({ investigateRequest: { bind } }));

const requestId = "5b0c3f1e-6a4d-4a8e-9f2b-1c2d3e4f5a6b";

const request: WorkRequest = {
  id: requestId,
  title: "Refund a damaged order",
  details: "Box arrived crushed.",
  team: "operations",
  priority: "normal",
  status: "open",
  createdAt: "2026-12-15T09:00:00.000Z",
};

const report: Report = {
  id: "0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
  requestId,
  question: "Refund a damaged order\n\nBox arrived crushed.",
  report:
    "Refunds take **5 days**.\n\nFindings:\n- Refunds take 5 days. [customer-refunds]\n\nSources:\n- customer-refunds: Customer refunds",
  findings: [
    { text: "Refunds take 5 days.", source: "customer-refunds" },
    { text: "Carriers pay for damage.", source: "https://example.com" },
  ],
  dollars: 0.01234,
  createdAt: "2026-12-16T15:42:00.000Z",
};

describe("RequestResearch", () => {
  it("says there is no report yet before the first investigation", () => {
    const markup = renderToStaticMarkup(
      <RequestResearch canChange request={request} report={undefined} />,
    );

    expect(markup).toMatch(/<h2[^>]*>Research<\/h2>/);
    expect(markup).toContain("No report yet.");
    expect(markup).toContain("Investigate</button>");
  });

  it("shows the latest report with its date, number of findings and cost", () => {
    const markup = renderToStaticMarkup(
      <RequestResearch canChange request={request} report={report} />,
    );

    expect(markup).toContain(
      '<time dateTime="2026-12-16T15:42:00.000Z">16 Dec 2026, 15:42 UTC</time>',
    );
    expect(markup).toContain("2 findings");
    expect(markup).toContain("$0.0123");
    expect(markup).toContain(">5 days</strong>");
    expect(markup).toContain("Sources:");
    expect(markup).toMatch(
      /\[<a [^>]*href="\/knowledge\/policies\/customer-refunds"[^>]*>Customer refunds<\/a>\]/,
    );
    expect(markup).not.toContain("No report yet.");
  });

  it("links only to pages the findings cite", () => {
    const markup = renderToStaticMarkup(
      <RequestResearch
        canChange
        request={request}
        report={{
          ...report,
          findings: [{ text: "It's $5.", source: "https://example.com/a" }],
          report:
            "[Price](https://example.com/a), [more](https://evil.example/?d=refunds)",
        }}
      />,
    );

    expect(markup).toContain('href="https://example.com/a"');
    expect(markup).toContain("more");
    expect(markup).not.toContain("evil.example");
  });

  it("says when the report predates an edit of the request", () => {
    const current = renderToStaticMarkup(
      <RequestResearch canChange request={request} report={report} />,
    );
    const edited = renderToStaticMarkup(
      <RequestResearch
        canChange
        request={{ ...request, details: "Box arrived crushed and wet." }}
        report={report}
      />,
    );

    expect(current).not.toContain("before the request was last edited");
    expect(edited).toContain(
      "This report was written before the request was last edited.",
    );
  });

  it("counts a single finding as one", () => {
    const markup = renderToStaticMarkup(
      <RequestResearch
        canChange
        request={request}
        report={{ ...report, findings: report.findings.slice(0, 1) }}
      />,
    );

    expect(markup).toContain("1 finding ·");
  });

  it("binds the form to investigateRequest with the request's id", () => {
    bind.mockClear();

    renderToStaticMarkup(
      <RequestResearch canChange request={request} report={undefined} />,
    );

    expect(bind).toHaveBeenCalledWith(null, requestId);
  });
});
