import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RequestsTable } from "@/components/requests-table";
import type { Request } from "@/lib/requests/schema";

const request = (overrides: Partial<Request>): Request => ({
  id: crypto.randomUUID(),
  title: "Badge printer out of labels",
  details: "The printer at reception reports a feed error.",
  team: "operations",
  priority: "normal",
  status: "open",
  createdAt: "2026-12-07T12:00:00.000Z",
  ...overrides,
});

describe("RequestsTable", () => {
  it("shows a row per request, in the order given, with its badges", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable
        requests={[
          request({ title: "Refund for order 4411", team: "finance" }),
          request({
            title: "Guest wifi password rotation",
            team: "it",
            priority: "urgent",
            status: "in_progress",
          }),
        ]}
      />,
    );

    for (const heading of ["Request", "Team", "Priority", "Status"]) {
      expect(markup).toContain(`>${heading}</th>`);
    }
    expect(markup.match(/<tr/g)).toHaveLength(3);
    expect(markup.indexOf("Refund for order 4411")).toBeLessThan(
      markup.indexOf("Guest wifi password rotation"),
    );
    for (const label of ["Finance", "IT", "Normal", "Urgent", "Open"]) {
      expect(markup).toContain(`</svg>${label}</span>`);
    }
    expect(markup).toContain("</svg>In progress</span>");
    expect(markup).not.toContain("No requests yet");
  });

  it("escapes what people typed", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable requests={[request({ title: "<script>x</script>" })]} />,
    );

    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;script&gt;");
  });

  it("offers a new request instead of an empty table", () => {
    const markup = renderToStaticMarkup(<RequestsTable requests={[]} />);

    expect(markup).toContain("No requests yet");
    expect(markup).toMatch(
      /<a[^>]*href="\/requests\/new"[^>]*>New request<\/a>/,
    );
    expect(markup).not.toContain("<table");
  });
});
