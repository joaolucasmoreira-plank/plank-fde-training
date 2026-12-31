// @vitest-environment happy-dom
import type { UIMessage } from "ai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Chat, createChat } from "@/components/chat";
import { modelUnreachable } from "@/lib/chat-view";

const question: UIMessage = {
  id: "m1",
  role: "user",
  parts: [{ type: "text", text: "How many days off do I get?" }],
};

let container: HTMLDivElement;
let root: Root;
/** What each request to /api/chat carried, and what the next ones answer. */
let sent: UIMessage[][];
let replies: Response[];

const events = (...parts: object[]) =>
  new Response(
    [...parts.map((part) => JSON.stringify(part)), "[DONE]"]
      .map((data) => `data: ${data}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const words = (delta: string) => [
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta },
];
const failed = { type: "error", errorText: modelUnreachable("WorkBot") };
const answered = () =>
  events(
    { type: "start" },
    ...words("25 days."),
    { type: "text-end", id: "t1" },
    { type: "finish" },
  );

const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === name,
  );
const alert = () => container.querySelector('[role="alert"]')?.textContent;
const log = () => container.querySelector('[role="log"]')!.textContent!;

/** Shows a conversation whose last message is the question, and asks for its reply. */
async function ask(...answers: Response[]) {
  replies = answers;
  const chat = createChat({
    id: "c1",
    messages: [question],
    onMessages: () => {},
  });
  act(() => root.render(<Chat chat={chat} assistant="WorkBot" path="/chat" />));
  await act(() => chat.regenerate());
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  sent = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).messages);
    return replies.shift()!;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("createChat", () => {
  it("asks for drafts only when told to, as the admin assistant does", async () => {
    const bodies: { drafts?: boolean }[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return answered();
    });
    for (const drafts of [undefined, true]) {
      const options = { id: "c1", messages: [question], onMessages: () => {} };
      await createChat({ ...options, drafts }).regenerate();
    }
    expect(bodies.map(({ drafts }) => drafts)).toEqual([undefined, true]);
  });
});

describe("Chat, when no model answers", () => {
  it("keeps the message, with the sentence and Retry under it", async () => {
    await ask(events({ type: "start" }, failed));

    expect(alert()).toBe(modelUnreachable("WorkBot"));
    expect(log()).toMatch(/How many days off do I get\?.*cannot reach.*Retry$/);
  });

  it("Retry sends the message again, once, and shows the reply", async () => {
    await ask(events({ type: "start" }, failed), answered());

    await act(async () => button("Retry")!.click());
    await vi.waitFor(() => expect(log()).toContain("25 days."));

    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual([question]);
    expect(log().split("How many days off")).toHaveLength(2);
    expect(alert()).toBeUndefined();
    expect(button("Retry")).toBeUndefined();
  });

  it("Retry replaces a reply cut off partway", async () => {
    await ask(
      events({ type: "start" }, ...words("You get"), failed),
      answered(),
    );
    expect(log()).toContain("You get");

    await act(async () => button("Retry")!.click());
    await vi.waitFor(() => expect(log()).toContain("25 days."));

    expect(sent[1]).toEqual([question]);
    expect(log()).not.toContain("You get");
  });

  it("offers signing in, not Retry, once the session ended", async () => {
    await ask(Response.json({ error: "Sign in first" }, { status: 401 }));

    expect(alert()).toBe("Your session ended. Sign in again.");
    expect(container.querySelector("a")?.textContent).toBe("Sign in");
    expect(button("Retry")).toBeUndefined();
  });
});
