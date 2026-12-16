import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RequestResearch } from "@/components/request-research";
import type { Report } from "@/lib/reports";

// The form's action is investigateRequest bound to the request's id.
const bind = vi.hoisted(() => vi.fn(() => async () => ({})));
vi.mock("@/lib/requests/actions", () => ({ investigateRequest: { bind } }));

const requestId = "5b0c3f1e-6a4d-4a8e-9f2b-1c2d3e4f5a6b";

const report: Report = {
  id: "0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
  requestId,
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
      <RequestResearch requestId={requestId} report={undefined} />,
    );

    expect(markup).toMatch(/<h2[^>]*>Research<\/h2>/);
    expect(markup).toContain("No report yet.");
    expect(markup).toContain("Investigate</button>");
  });

  it("shows the latest report with its date, number of findings and cost", () => {
    const markup = renderToStaticMarkup(
      <RequestResearch requestId={requestId} report={report} />,
    );

    expect(markup).toContain(
      '<time dateTime="2026-12-16T15:42:00.000Z">16 Dec 2026, 15:42 UTC</time>',
    );
    expect(markup).toContain("2 findings");
    expect(markup).toContain("$0.0123");
    expect(markup).toContain(">5 days</strong>");
    expect(markup).toContain("Sources:");
    expect(markup).not.toContain("No report yet.");
  });

  it("counts a single finding as one", () => {
    const markup = renderToStaticMarkup(
      <RequestResearch
        requestId={requestId}
        report={{ ...report, findings: report.findings.slice(0, 1) }}
      />,
    );

    expect(markup).toContain("1 finding ·");
  });

  it("binds the form to investigateRequest with the request's id", () => {
    bind.mockClear();

    renderToStaticMarkup(
      <RequestResearch requestId={requestId} report={undefined} />,
    );

    expect(bind).toHaveBeenCalledWith(null, requestId);
  });
});
