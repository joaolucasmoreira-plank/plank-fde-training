import type { User } from "@/lib/auth";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

import ChatPage from "./page";

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    admin: false,
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/components/chat", () => ({
  Chat: () => <div data-chat />,
}));

async function render() {
  // A rejected requireUser would log as a render error: keep it quiet.
  const { prelude } = await prerender(<ChatPage />, { onError: () => {} });
  return new Response(prelude).text();
}

describe("/chat", () => {
  it("shows the chat to a signed-in person", async () => {
    const markup = await render();

    expect(requireUser).toHaveBeenLastCalledWith("/chat");
    expect(markup).toContain("data-chat");
  });

  it("shows nothing to a visitor, whom requireUser sends to sign in", async () => {
    requireUser.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

    const markup = await render();

    expect(markup).not.toContain("data-chat");
  });
});
