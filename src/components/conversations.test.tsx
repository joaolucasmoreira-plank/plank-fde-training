// @vitest-environment happy-dom
import type { UIMessage } from "ai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Conversations } from "@/components/conversations";
import {
  clearConversations,
  type Conversation,
  storageKey,
} from "@/lib/conversations";

// `use(io())` waits on this; a fulfilled thenable doesn't suspend.
vi.mock("next/cache", () => ({
  io: () => Object.assign(Promise.resolve(), { status: "fulfilled" }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const owner = "ana@example.com";
const fetch = vi.fn<typeof globalThis.fetch>();
let root: Root;
let host: HTMLElement;

function message(id: string, role: "user" | "assistant", text: string) {
  return { id, role, parts: [{ type: "text", text }] } as UIMessage;
}

function conversation(messages: UIMessage[], updatedAt: number): Conversation {
  return { id: "c1", title: "First question", messages, updatedAt };
}

const older = [
  message("1", "user", "First question"),
  message("2", "assistant", "First answer"),
];
const newer = [
  ...older,
  message("3", "user", "Second question"),
  message("4", "assistant", "Second answer"),
];

/** What another tab does: stores the list and tells this one. */
async function otherTabSaves(list: Conversation[]) {
  localStorage.setItem(storageKey(owner), JSON.stringify(list));
  await act(async () => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: storageKey(owner) }),
    );
  });
}

function stored(): Conversation[] {
  return JSON.parse(localStorage.getItem(storageKey(owner)) ?? "[]");
}

function box() {
  return host.querySelector<HTMLTextAreaElement>("textarea")!;
}

async function type(text: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    setter.call(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function send() {
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function sse(chunks: string[], end = true) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        if (end) controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const reply = [
  'data: {"type":"start"}\n\n',
  'data: {"type":"text-start","id":"t"}\n\n',
  'data: {"type":"text-delta","id":"t","delta":"Third answer"}\n\n',
  'data: {"type":"text-end","id":"t"}\n\n',
  'data: {"type":"finish"}\n\n',
  "data: [DONE]\n\n",
];

/** Lets the chat render and finish: it renders at most every 50 ms. */
async function settle() {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 150));
  });
}

async function openFirst() {
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('aside button[title="First question"]')!
      .click();
  });
}

beforeEach(async () => {
  localStorage.clear();
  vi.stubGlobal("fetch", fetch);
  fetch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.setItem(
    storageKey(owner),
    JSON.stringify([conversation(older, 1)]),
  );
  await act(async () =>
    root.render(<Conversations owner={owner} assistant="WorkBot" />),
  );
  await openFirst();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Conversations in step with another tab", () => {
  it("shows what another tab saved while idle, and asks on top of it", async () => {
    expect(host.textContent).not.toContain("Second answer");
    await otherTabSaves([conversation(newer, 2)]);
    expect(host.textContent).toContain("Second answer");

    fetch.mockResolvedValueOnce(sse(reply));
    await type("Third question");
    await send();

    const body = JSON.parse(fetch.mock.lastCall![1]!.body as string);
    expect(body.messages.map((m: UIMessage) => m.id)).toEqual(
      expect.arrayContaining(["1", "2", "3", "4"]),
    );
    expect(body.messages).toHaveLength(5);
    const saved = stored()[0]!.messages;
    expect(saved.map((m) => m.id).slice(0, 4)).toEqual(["1", "2", "3", "4"]);
    expect(saved).toHaveLength(6);
  });

  it("keeps the text typed but not sent", async () => {
    await type("half a thought");
    await otherTabSaves([conversation(newer, 2)]);
    expect(host.textContent).toContain("Second answer");
    expect(box().value).toBe("half a thought");
  });

  it("keeps a reply that couldn't be stored while it is newer", async () => {
    fetch.mockResolvedValueOnce(sse(reply));
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await type("Unsaved question");
    await send();
    await settle();
    expect(host.textContent).toContain("Third answer");
    setItem.mockRestore();

    // Another tab stores an older copy than the reply here.
    await otherTabSaves([conversation(newer, 1)]);
    expect(host.textContent).toContain("Third answer");
    expect(host.textContent).toContain("Unsaved question");
  });

  it("never replaces a reply that is streaming", async () => {
    fetch.mockResolvedValueOnce(sse(reply.slice(0, 3), false));
    await type("Streaming question");
    await send();
    await settle();
    expect(host.textContent).toContain("Third answer");

    await otherTabSaves([conversation(newer, Date.now() + 1000)]);
    expect(host.textContent).toContain("Streaming question");
    expect(host.textContent).toContain("Third answer");
    expect(host.textContent).not.toContain("Second answer");
  });

  it("keeps a question that failed when another tab saves another chat", async () => {
    fetch.mockRejectedValueOnce(new Error("offline"));
    await type("Lost question");
    await send();
    await settle();

    await otherTabSaves([
      { ...conversation(newer, 5), id: "c2", title: "Other" },
      conversation(older, 1),
    ]);
    expect(host.textContent).toContain("Lost question");
  });

  it("doesn't save a reply that ends after a sign-out, but saves the next", async () => {
    let end = () => {};
    fetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            for (const chunk of reply.slice(0, 3))
              controller.enqueue(encoder.encode(chunk));
            end = () => {
              for (const chunk of reply.slice(3))
                controller.enqueue(encoder.encode(chunk));
              controller.close();
            };
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    );
    await type("Private question");
    await send();
    await settle();

    await act(async () => clearConversations(owner));
    expect(host.textContent).not.toContain("Private question");
    end();
    await settle();
    expect(localStorage.getItem(storageKey(owner))).toBeNull();

    fetch.mockResolvedValueOnce(sse(reply));
    await type("Next question");
    await send();
    await settle();
    expect(stored()).toHaveLength(1);
    expect(stored()[0]!.messages).toHaveLength(2);
    expect(JSON.stringify(stored())).not.toContain("Private question");
  });
});
