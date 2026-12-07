import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RequestFilters } from "@/components/request-filters";

/** Matches a link with exactly this href and text. */
const link = (href: string, label: string) =>
  new RegExp(`<a[^>]*href="${href.replace("?", "\\?")}"[^>]*>${label}</a>`);

describe("RequestFilters", () => {
  it("lists every team and status after an 'All' option", () => {
    const markup = renderToStaticMarkup(<RequestFilters filters={{}} />);

    expect(markup).toContain('aria-label="Filter by team"');
    expect(markup).toContain('aria-label="Filter by status"');
    for (const label of [
      "All teams",
      "Operations",
      "Engineering",
      "Finance",
      "People",
      "IT",
      "All statuses",
      "Open",
      "In progress",
      "Done",
    ]) {
      expect(markup).toContain(`>${label}</a>`);
    }
    expect(markup).toMatch(link("?team=finance", "Finance"));
    expect(markup).toMatch(link("?status=in_progress", "In progress"));
  });

  it("marks the 'All' options when nothing is filtered", () => {
    const markup = renderToStaticMarkup(<RequestFilters filters={{}} />);

    expect(markup.match(/aria-current="true"/g)).toHaveLength(2);
    expect(markup).toMatch(/aria-current="true"[^>]*>All teams</);
    expect(markup).toMatch(/aria-current="true"[^>]*>All statuses</);
  });

  it("marks the active filters and keeps them and the sort in each link", () => {
    const markup = renderToStaticMarkup(
      <RequestFilters
        filters={{ team: "it", status: "open" }}
        sort={{ key: "title", dir: "asc" }}
      />,
    );

    expect(markup).toMatch(/aria-current="true"[^>]*>IT</);
    expect(markup).toMatch(/aria-current="true"[^>]*>Open</);
    expect(markup).toMatch(
      link(
        "?team=finance&amp;status=open&amp;sort=title&amp;dir=asc",
        "Finance",
      ),
    );
    expect(markup).toMatch(
      link("?status=open&amp;sort=title&amp;dir=asc", "All teams"),
    );
    expect(markup).toMatch(
      link("?team=it&amp;sort=title&amp;dir=asc", "All statuses"),
    );
  });
});
