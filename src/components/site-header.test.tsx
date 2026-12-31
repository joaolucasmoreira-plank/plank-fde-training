import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AccountNav } from "@/components/account-nav";
import { SiteHeader } from "@/components/site-header";
import { currentUser, type User } from "@/lib/auth";

vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
vi.mock("@/lib/auth-actions", () => ({ signOut: async () => {} }));

const ana: User = { email: "ana@example.com", name: "Ana", level: "agent" };
const ada: User = { email: "ada@example.com", name: "Ada", level: "admin" };

const account = async (user: User | null) => {
  vi.mocked(currentUser).mockResolvedValueOnce(user);
  return renderToStaticMarkup(await AccountNav());
};

describe("SiteHeader", () => {
  it("links home, and leaves every other link to the account links", () => {
    const markup = renderToStaticMarkup(<SiteHeader />);

    expect(markup).toContain("WorkBot");
    expect(markup).toContain('href="/"');
    expect(markup).not.toContain('href="/requests"');
    expect(markup).not.toContain('href="/policies"');
    expect(markup).not.toContain("Settings");
  });
});

describe("AccountNav", () => {
  it("offers only to sign in when no one is", async () => {
    const markup = await account(null);

    expect(markup).toMatch(/href="\/sign-in"[^>]*>Sign in</);
    expect(markup).not.toContain('href="/chat"');
    expect(markup).not.toContain('href="/requests"');
    expect(markup).not.toContain('href="/policies"');
    expect(markup).not.toContain('href="/dashboards"');
    expect(markup).not.toContain('href="/admin"');
    expect(markup).not.toContain('href="/settings"');
    expect(markup).not.toContain("Sign out");
    expect(markup).not.toContain("<details");
  });

  it("puts every link under a menu with the person's name", async () => {
    const markup = await account(ana);

    expect(markup).toMatch(/<details[^>]*>\s*<summary[^>]*>.*Ana.*<\/summary>/);
    const menu = markup.slice(markup.indexOf("</summary>"));
    for (const href of [
      "/chat",
      "/requests",
      "/voice",
      "/policies",
      "/knowledge",
      "/dashboards",
      "/settings",
    ]) {
      expect(menu).toContain(`href="${href}"`);
    }
    expect(menu).toContain("ana@example.com");
    expect(menu).toContain("Sign out");
    expect(markup.indexOf("Sign out")).toBeLessThan(
      markup.indexOf("</details>"),
    );
  });

  it("offers to sign out, without the admin link, to a signed-in person", async () => {
    const markup = await account(ana);

    expect(markup).toMatch(/href="\/chat"[^>]*>Chat</);
    expect(markup).toMatch(/href="\/requests"[^>]*>Requests</);
    expect(markup).toMatch(/href="\/policies"[^>]*>Policies</);
    expect(markup.indexOf('href="/chat"')).toBeLessThan(
      markup.indexOf('href="/requests"'),
    );
    expect(markup).toMatch(/href="\/voice"[^>]*>Voice</);
    expect(markup.indexOf('href="/requests"')).toBeLessThan(
      markup.indexOf('href="/voice"'),
    );
    expect(markup.indexOf('href="/voice"')).toBeLessThan(
      markup.indexOf('href="/policies"'),
    );
    expect(markup).toMatch(/href="\/knowledge"[^>]*>Knowledge base</);
    expect(markup.indexOf('href="/policies"')).toBeLessThan(
      markup.indexOf('href="/knowledge"'),
    );
    expect(markup).toMatch(/href="\/dashboards"[^>]*>Dashboards</);
    expect(markup.indexOf('href="/knowledge"')).toBeLessThan(
      markup.indexOf('href="/dashboards"'),
    );
    expect(markup).toMatch(/href="\/settings"[^>]*>Settings</);
    expect(markup.indexOf('href="/dashboards"')).toBeLessThan(
      markup.indexOf('href="/settings"'),
    );
    expect(markup.indexOf('href="/settings"')).toBeLessThan(
      markup.indexOf("Sign out"),
    );
    expect(markup).toContain("Sign out");
    expect(markup).toContain('title="ana@example.com"');
    expect(markup).not.toContain('href="/admin"');
    expect(markup).not.toContain('href="/sign-in"');
  });

  it("shows the name and the level, and only what a viewer can open", async () => {
    expect(await account(ada)).toMatch(/>Ada<\/span><span>· (<!-- -->)?admin</);
    const markup = await account({ ...ana, level: "viewer" });

    expect(markup).toMatch(/>Ana<\/span><span>· (<!-- -->)?viewer</);
    expect([...markup.matchAll(/href="([^"]*)"/g)].map(([, to]) => to)).toEqual(
      ["/requests", "/policies", "/knowledge", "/settings"],
    );
  });

  it("links to the admin area for an admin", async () => {
    const markup = await account(ada);

    expect(markup).toMatch(/href="\/admin"[^>]*>Admin</);
    expect(markup.indexOf('href="/dashboards"')).toBeLessThan(
      markup.indexOf('href="/admin"'),
    );
    expect(markup.indexOf('href="/admin"')).toBeLessThan(
      markup.indexOf('href="/settings"'),
    );
    expect(markup.indexOf('href="/settings"')).toBeLessThan(
      markup.indexOf("Sign out"),
    );
  });
});
