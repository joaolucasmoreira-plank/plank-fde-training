import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AdminNav } from "@/components/admin-nav";

const usePathname = vi.hoisted(() => vi.fn(() => "/admin/overview"));
vi.mock("next/navigation", () => ({ usePathname }));
// Made up, so a change to a real entity breaks no test.
vi.mock("@/lib/entity-links", () => ({
  entityLinks: {
    admin: [
      { href: "/admin/badges", label: "Badges" },
      { href: "/admin/suppliers", label: "Suppliers" },
    ],
    user: [],
  },
}));

beforeEach(() => usePathname.mockReturnValue("/admin/overview"));

/** The link to `href`, marked as the current page, whatever the attribute order. */
const currentLink = (href: string) =>
  new RegExp(`<a(?=[^>]*aria-current="page")[^>]*href="${href}"`);

describe("AdminNav", () => {
  it("links to every section, in order", () => {
    const markup = renderToStaticMarkup(<AdminNav />);

    expect(markup).toMatch(/href="\/admin\/overview"[^>]*>Overview</);
    expect(markup).toMatch(/href="\/admin\/inbox"[^>]*>Inbox</);
    expect(markup).toMatch(/href="\/admin\/traces"[^>]*>Traces</);
    expect(markup).toMatch(/href="\/admin\/prompts"[^>]*>Prompts</);
    expect(markup).toMatch(/href="\/admin\/evals"[^>]*>Evals</);
    expect(markup).toMatch(/href="\/admin\/tickets"[^>]*>Tickets</);
    expect(markup).toMatch(/href="\/admin\/users"[^>]*>Users</);
    expect(markup).toMatch(/href="\/admin\/settings"[^>]*>Settings</);
    expect(markup).toMatch(/href="\/admin\/assistant"[^>]*>Assistant</);
    expect(markup.indexOf("Overview")).toBeLessThan(markup.indexOf("Inbox"));
    expect(markup.indexOf("Inbox")).toBeLessThan(markup.indexOf("Traces"));
    expect(markup.indexOf("Traces")).toBeLessThan(markup.indexOf("Prompts"));
    expect(markup.indexOf("Prompts")).toBeLessThan(markup.indexOf("Evals"));
    expect(markup.indexOf("Evals")).toBeLessThan(markup.indexOf("Tickets"));
    expect(markup.indexOf("Tickets")).toBeLessThan(markup.indexOf("Assistant"));
    expect(markup.indexOf("Assistant")).toBeLessThan(markup.indexOf("Users"));
    expect(markup.indexOf("Users")).toBeLessThan(markup.indexOf("Settings"));
  });

  it("links to the generated entities at the end", () => {
    const hrefs = [
      ...renderToStaticMarkup(<AdminNav />).matchAll(/href="([^"]+)"/g),
    ].map(([, href]) => href);

    expect(hrefs.slice(-3)).toEqual([
      "/admin/settings",
      "/admin/badges",
      "/admin/suppliers",
    ]);
  });

  it("marks the assistant as current on its page", () => {
    usePathname.mockReturnValue("/admin/assistant");

    const markup = renderToStaticMarkup(<AdminNav />);

    expect(markup).toMatch(currentLink("/admin/assistant"));
    expect(markup.match(/aria-current/g)).toHaveLength(1);
  });

  it("marks only the section being viewed as current", () => {
    const markup = renderToStaticMarkup(<AdminNav />);

    expect(markup).toMatch(currentLink("/admin/overview"));
    expect(markup.match(/aria-current/g)).toHaveLength(1);
  });

  it("keeps a section current on the pages below it", () => {
    usePathname.mockReturnValue("/admin/overview/anything");

    expect(renderToStaticMarkup(<AdminNav />)).toMatch(
      currentLink("/admin/overview"),
    );
  });

  it("marks nothing on a path that only shares a prefix", () => {
    usePathname.mockReturnValue("/admin/overviews");

    expect(renderToStaticMarkup(<AdminNav />)).not.toContain("aria-current");
  });
});
