import type { User } from "@/lib/auth";
import { use } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

import { DocumentTitlesContext } from "@/components/document-titles";

import ChatPage from "./page";

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/components/chat", () => ({
  createChat: ({ id }: { id: string }) => ({ id }),
  Chat: ({ chat }: { chat: { id: string } }) => (
    <div
      data-chat
      data-id={chat.id}
      data-titles={Object.keys(use(DocumentTitlesContext)).join(" ")}
    />
  ),
}));
// Outside Next.js there's no prerender to hold back: io() resolves at once.
vi.mock("next/cache", () => ({ io: async () => {} }));

async function render() {
  // A rejected requireUser would log as a render error: keep it quiet.
  const { prelude } = await prerender(<ChatPage />, { onError: () => {} });
  return new Response(prelude).text();
}

describe("/chat", () => {
  it("shows the chat to a signed-in person", async () => {
    const markup = await render();

    expect(requireUser).toHaveBeenLastCalledWith("/chat", "agent");
    expect(markup).toContain("data-chat");
    expect(markup).toContain('aria-label="Conversations"');
    expect(markup).toContain("New chat");
  });

  it("gives the chat the documents it may read, and no others", async () => {
    const markup = await render();

    expect(markup).toMatch(/data-titles="[^"]*faq\/faq-expenses/);
    expect(markup).toMatch(/data-titles="[^"]*policies\/customer-refunds/);
    expect(markup).not.toMatch(/data-titles="[^"]*(manuals|people|it)\//);
  });

  it("opens on a new conversation, with a fresh id for each visit", async () => {
    const id = (markup: string) => /data-id="([^"]+)"/.exec(markup)?.[1];

    const first = id(await render());
    const second = id(await render());

    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });

  it("shows nothing to a visitor, whom requireUser sends to sign in", async () => {
    requireUser.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

    const markup = await render();

    expect(markup).not.toContain("data-chat");
  });
});
