import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RequestsTable } from "@/components/requests-table";
import type { WorkRequest } from "@/lib/requests/model";

const request = (overrides: Partial<WorkRequest>): WorkRequest => ({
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
        canFile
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
      expect(markup).toMatch(new RegExp(`<th[^>]*><a[^>]*>${heading}<svg`));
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

  it("links each heading to sort by its column, in its first direction", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable canFile requests={[request({})]} />,
    );

    expect(markup).toContain('href="?sort=title&amp;dir=asc"');
    expect(markup).toContain('href="?sort=team&amp;dir=asc"');
    expect(markup).toContain('href="?sort=priority&amp;dir=desc"');
    expect(markup).toContain('href="?sort=status&amp;dir=asc"');
    expect(markup).not.toContain("aria-sort");
  });

  it("marks the active column and links it to the reverse order", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable
        canFile
        requests={[request({})]}
        sort={{ key: "priority", dir: "desc" }}
      />,
    );

    expect(markup).toMatch(
      /<th[^>]*aria-sort="descending"[^>]*><a[^>]*href="\?sort=priority&amp;dir=asc"/,
    );
    expect(markup.match(/aria-sort/g)).toHaveLength(1);
    expect(markup).toContain('href="?sort=title&amp;dir=asc"');
  });

  it("has plain headings when it isn't sortable", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable canFile requests={[request({})]} sortable={false} />,
    );

    for (const heading of ["Request", "Team", "Priority", "Status"]) {
      expect(markup).toMatch(new RegExp(`<th[^>]*>${heading}</th>`));
    }
    expect(markup).not.toContain("?sort=");
  });

  it("links each title to its request's page", () => {
    const first = request({ title: "Refund for order 4411" });
    const second = request({ title: "Guest wifi password rotation" });
    const markup = renderToStaticMarkup(
      <RequestsTable canFile requests={[first, second]} />,
    );

    for (const { id, title } of [first, second]) {
      expect(markup).toMatch(
        new RegExp(`<a[^>]*href="/requests/${id}"[^>]*>${title}</a>`),
      );
    }
  });

  it("escapes what people typed", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable
        canFile
        requests={[request({ title: "<script>x</script>" })]}
      />,
    );

    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;script&gt;");
  });

  it("keeps the filters in each sort link", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable
        canFile
        requests={[request({})]}
        filters={{ team: "operations", status: "open" }}
      />,
    );

    expect(markup).toContain(
      'href="?sort=title&amp;dir=asc&amp;team=operations&amp;status=open"',
    );
  });

  it("offers to clear the filters when none match", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable canFile requests={[]} filters={{ status: "done" }} />,
    );

    expect(markup).toContain("No matching requests");
    expect(markup).toMatch(/<a[^>]*href="\/requests"[^>]*>Clear filters<\/a>/);
    expect(markup).not.toContain("No requests yet");
    expect(markup).not.toContain("<table");
  });

  it("keeps the sort when clearing the filters", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable
        canFile
        requests={[]}
        filters={{ team: "it", status: "done" }}
        sort={{ key: "title", dir: "asc" }}
      />,
    );

    expect(markup).toMatch(
      /<a[^>]*href="\?sort=title&amp;dir=asc"[^>]*>Clear filters<\/a>/,
    );
  });

  it("doesn't offer a new request to someone who can't file one", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable canFile={false} requests={[]} />,
    );

    expect(markup).toContain("No requests yet");
    expect(markup).not.toContain("/requests/new");
  });

  it("offers a new request instead of an empty table", () => {
    const markup = renderToStaticMarkup(
      <RequestsTable canFile requests={[]} />,
    );

    expect(markup).toContain("No requests yet");
    expect(markup).toMatch(
      /<a[^>]*href="\/requests\/new"[^>]*>New request<\/a>/,
    );
    expect(markup).not.toContain("<table");
  });
});
