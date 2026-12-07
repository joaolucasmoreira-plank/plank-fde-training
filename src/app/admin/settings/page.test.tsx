import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import SettingsPage from "./page";
import Home from "@/app/page";
import { AdminNav } from "@/components/admin-nav";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { config } from "@/lib/config";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/settings" }));

describe("SettingsPage", () => {
  it("shows the environment and commit this deployment runs", () => {
    const markup = renderToStaticMarkup(<SettingsPage />);

    expect(markup).toContain(">Settings</h1>");
    expect(markup).toContain("Deployment");
    expect(markup).toContain(`>${config.environment}</span>`);
    expect(markup).toContain(`>${config.commit}</dd>`);
  });

  it("is what every Settings link opens, and no link opens the old /settings", () => {
    const markup = [
      <Home key="home" />,
      <SiteHeader key="header" />,
      <SiteFooter key="footer" />,
      <AdminNav key="nav" />,
    ].map((element) => renderToStaticMarkup(element));

    expect(markup.join("")).not.toContain('href="/settings"');
    for (const part of [markup[0], markup[2], markup[3]]) {
      expect(part).toMatch(/href="\/admin\/settings"[^>]*>Settings</);
    }
  });
});
