import type { User } from "@/lib/auth";
import { use } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

import { DocumentTitlesContext } from "@/components/document-titles";

import AssistantPage from "./page";

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    level: "admin",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));
const createChat = vi.hoisted(() =>
  vi.fn(({ id }: { id: string; onMessages: unknown }) => ({ id })),
);
vi.mock("@/components/chat", () => ({
  createChat,
  Chat: ({ chat, path }: { chat: { id: string }; path: string }) => (
    <div
      data-chat
      data-id={chat.id}
      data-path={path}
      data-titles={Object.keys(use(DocumentTitlesContext)).join(" ")}
    />
  ),
}));
// Outside Next.js there's no prerender to hold back: io() resolves at once.
vi.mock("next/cache", () => ({ io: async () => {} }));

async function render() {
  // A rejected requireUser would log as a render error: keep it quiet.
  const { prelude } = await prerender(<AssistantPage />, {
    onError: () => {},
  });
  return new Response(prelude).text();
}

const id = (markup: string) => /data-id="([^"]+)"/.exec(markup)?.[1];

describe("/admin/assistant", () => {
  it("shows the chat to an admin, in its panel", async () => {
    const markup = await render();

    expect(requireUser).toHaveBeenLastCalledWith("/admin/assistant", "admin");
    expect(markup).toContain(">Assistant</h1>");
    expect(markup).toMatch(
      /<section[^>]*aria-label="Assistant"[^>]*h-\[32rem\]/,
    );
    expect(markup).toContain('data-path="/admin/assistant"');
    expect(createChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ drafts: true }),
    );
  });

  it("keeps its conversation apart from /chat's saved ones", async () => {
    const markup = await render();

    expect(markup).not.toContain('aria-label="Conversations"');
    // Nothing is saved: handing it the messages stores nothing.
    const { onMessages } = createChat.mock.lastCall![0] as {
      onMessages: (messages: unknown[]) => void;
    };
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem, getItem: () => null });
    onMessages([{ id: "1", role: "user", parts: [] }]);
    vi.unstubAllGlobals();
    expect(setItem).not.toHaveBeenCalled();
  });

  it("gives the chat the title of every document", async () => {
    const markup = await render();

    expect(markup).toMatch(/data-titles="[^"]*faq\/faq-expenses/);
    expect(markup).toMatch(/data-titles="[^"]*policies\/customer-refunds/);
    expect(markup).toMatch(/data-titles="[^"]*people\/annual-leave/);
  });

  it("opens on a new conversation on each visit", async () => {
    const first = id(await render());
    const second = id(await render());

    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });

  it("shows nothing to anyone but an admin", async () => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    const markup = await render();

    expect(markup).not.toContain("data-chat");
  });
});
