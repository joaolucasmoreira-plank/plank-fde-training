import type { User } from "@/lib/auth";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import SettingsPage from "./page";
import Home from "@/app/page";
import { AdminNav } from "@/components/admin-nav";
import { DeploymentCard } from "@/components/deployment-card";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { config } from "@/lib/config";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/settings" }));

const requireAdmin = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    admin: true,
  })),
);
vi.mock("@/lib/auth", () => ({ requireAdmin, currentUser: async () => null }));

describe("SettingsPage", () => {
  it("shows the environment and commit this deployment runs to an admin", async () => {
    expect(renderToStaticMarkup(<SettingsPage />)).toContain(">Settings</h1>");

    const markup = renderToStaticMarkup(await DeploymentCard());

    expect(requireAdmin).toHaveBeenLastCalledWith("/admin/settings");
    expect(markup).toContain("Deployment");
    expect(markup).toContain(`>${config.environment}</span>`);
    expect(markup).toContain(`>${config.commit}</dd>`);
  });

  it("shows nothing to anyone else", async () => {
    requireAdmin.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(DeploymentCard()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK");
  });

  it("is what the admin area's Settings link opens; the home page's opens the person's own /settings", () => {
    const [home, header, footer, nav] = [
      <Home key="home" />,
      <SiteHeader key="header" />,
      <SiteFooter key="footer" />,
      <AdminNav key="nav" />,
    ].map((element) => renderToStaticMarkup(element));

    expect(nav).toMatch(/href="\/admin\/settings"[^>]*>Settings</);
    expect(home).toMatch(/href="\/settings"[^>]*>Settings</);
    expect(home + header + footer).not.toContain('href="/admin/settings"');
  });

  it("puts Chat first on the landing page", () => {
    const markup = renderToStaticMarkup(<Home />);

    expect(markup).toMatch(/href="\/chat"[^>]*>Chat</);
    expect(markup.indexOf(">Chat<")).toBeLessThan(markup.indexOf(">Settings<"));
  });
});
