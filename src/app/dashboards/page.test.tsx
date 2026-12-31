import type { User } from "@/lib/auth";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

import DashboardsPage, { metadata } from "./page";

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/components/generator", () => ({
  Generator: () => <div data-generator />,
}));

async function render() {
  // A rejected requireUser would log as a render error: keep it quiet.
  const { prelude } = await prerender(<DashboardsPage />, {
    onError: () => {},
  });
  return new Response(prelude).text();
}

describe("/dashboards", () => {
  it("shows the heading and the generator to a signed-in person", async () => {
    const markup = await render();

    expect(requireUser).toHaveBeenLastCalledWith("/dashboards", "agent");
    expect(markup).toContain("<h1");
    expect(markup).toContain(">Dashboards</h1>");
    expect(markup).toContain("builds it from the live request data.");
    expect(markup).toContain("data-generator");
    expect(metadata.title).toBe("Dashboards");
  });

  it("shows no generator to a visitor, whom requireUser sends to sign in", async () => {
    requireUser.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

    const markup = await render();

    expect(markup).not.toContain("data-generator");
  });
});
