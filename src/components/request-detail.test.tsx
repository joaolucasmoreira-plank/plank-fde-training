import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RequestDetail } from "@/components/request-detail";
import type { WorkRequest } from "@/lib/requests/model";

const request: WorkRequest = {
  id: "5b0c3f1e-6a4d-4a8e-9f2b-1c2d3e4f5a6b",
  title: "Badge printer out of labels",
  details:
    "The printer at reception has been out since Monday.\nIt reports a feed error.",
  team: "operations",
  priority: "high",
  status: "open",
  createdAt: "2026-10-25T23:30:00.000Z",
};

describe("RequestDetail", () => {
  it("shows the title as the heading, with the details in full", () => {
    const markup = renderToStaticMarkup(
      <RequestDetail canChange request={request} />,
    );

    expect(markup).toMatch(/<h1[^>]*>Badge printer out of labels<\/h1>/);
    expect(markup).toContain(
      "The printer at reception has been out since Monday.\nIt reports a feed error.",
    );
  });

  it("shows badges for the team, priority and status", () => {
    const markup = renderToStaticMarkup(
      <RequestDetail canChange request={request} />,
    );

    for (const label of ["Operations", "High", "Open"]) {
      expect(markup).toContain(`</svg>${label}</span>`);
    }
  });

  it("shows the filing date in UTC", () => {
    const markup = renderToStaticMarkup(
      <RequestDetail canChange request={request} />,
    );

    expect(markup).toContain(
      'Filed <time dateTime="2026-10-25T23:30:00.000Z">25 Oct 2026</time>',
    );
  });

  it("offers buttons to move the request to the other statuses", () => {
    const markup = renderToStaticMarkup(
      <RequestDetail canChange request={request} />,
    );

    expect(markup).toMatch(/<button[^>]*>Mark in progress<\/button>/);
    expect(markup).toMatch(/<button[^>]*>Mark done<\/button>/);
  });

  it("links back to the list of requests", () => {
    const markup = renderToStaticMarkup(
      <RequestDetail canChange request={request} />,
    );

    expect(markup).toMatch(/<a[^>]*href="\/requests"[^>]*>.*Requests<\/a>/);
  });

  it("links to the request's edit page", () => {
    const markup = renderToStaticMarkup(
      <RequestDetail canChange request={request} />,
    );

    expect(markup).toMatch(
      new RegExp(`<a[^>]*href="/requests/${request.id}/edit"[^>]*>.*Edit</a>`),
    );
  });

  it("offers to delete the request, asking first", () => {
    const markup = renderToStaticMarkup(
      <RequestDetail canChange request={request} />,
    );

    // The dialog only renders once the button opens it.
    expect(markup).toMatch(/<button[^>]*>.*Delete<\/button>/);
    expect(markup).not.toContain("Delete this request?");
  });
});
