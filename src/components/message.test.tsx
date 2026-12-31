// @vitest-environment happy-dom
import type { UIMessage } from "ai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DocumentTitlesProvider } from "./document-titles";
import { Message } from "./message";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Records that the highlighter was loaded, and stands in for it.
const loaded = vi.hoisted(() => ({ count: 0 }));
vi.mock("./markdown", () => {
  loaded.count += 1;
  return {
    ChatMarkdown: ({ text, titles }: { text: string; titles: object }) => (
      <div data-highlighted={Object.keys(titles).join()}>{text}</div>
    ),
  };
});

const reply = (text: string): UIMessage => ({
  id: "a",
  role: "assistant",
  parts: [{ type: "text", text }],
});

async function mount(text: string) {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Message message={reply(text)} />));
  return host;
}

const render = (message: UIMessage, live = true) =>
  renderToStaticMarkup(<Message message={message} live={live} />);

const calculator = (part: Record<string, unknown>) =>
  ({
    type: "tool-calculator",
    toolCallId: "call-1",
    input: { expression: "1234 * 5678" },
    ...part,
  }) as unknown as UIMessage["parts"][number];

describe("Message", () => {
  it("shows the person's message as a bubble on the right", () => {
    const markup = render({
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "What is 1234 * 5678?" }],
    });

    expect(markup).toContain("justify-end");
    expect(markup).toContain("bg-muted");
    expect(markup).toContain(">What is 1234 * 5678?</p>");
  });

  it("renders WorkBot's text as Markdown, after the tool call, in order", () => {
    const markup = render({
      id: "a1",
      role: "assistant",
      parts: [
        { type: "step-start" },
        calculator({ state: "output-available", output: 7006652 }),
        { type: "text", text: "It's **7,006,652**." },
      ],
    });

    expect(markup).toContain(
      '<strong class="font-semibold">7,006,652</strong>',
    );
    expect(markup.indexOf("calculator")).toBeLessThan(
      markup.indexOf("7,006,652"),
    );
  });

  it("shows the input while the tool runs", () => {
    const markup = render({
      id: "a2",
      role: "assistant",
      parts: [calculator({ state: "input-available" })],
    });

    expect(markup).toContain(">calculator</span>");
    expect(markup).toContain(">Running</span>");
    expect(markup).toContain(">Input</p>");
    expect(markup).toContain("&quot;expression&quot;: &quot;1234 * 5678&quot;");
  });

  it("shows the output once the tool is done", () => {
    const markup = render({
      id: "a3",
      role: "assistant",
      parts: [calculator({ state: "output-available", output: 7006652 })],
    });

    expect(markup).toContain(">Done</span>");
    expect(markup).toContain(">Output</p>");
    expect(markup).toContain(">7006652</pre>");
  });

  it("shows the error when the tool fails", () => {
    const markup = render({
      id: "a4",
      role: "assistant",
      parts: [
        calculator({
          state: "output-error",
          errorText: "Division by zero",
        }),
      ],
    });

    expect(markup).toContain("Failed</span>");
    expect(markup).toContain(">Error</p>");
    expect(markup).toContain("Division by zero</pre>");
    // The input stays in the header's summary, not in the body.
    expect(markup).not.toMatch(/<pre[^>]*>[^<]*1234 \* 5678/);
  });

  it("shows a call the reply ended without as Stopped, with its input", () => {
    const markup = render(
      {
        id: "a6",
        role: "assistant",
        parts: [calculator({ state: "input-available" })],
      },
      false,
    );

    expect(markup).toContain(">Stopped</span>");
    expect(markup).not.toContain("animate-pulse");
    expect(markup).toContain(">Input</p>");
  });

  it("says so when a finished tool has no output", () => {
    const markup = render({
      id: "a7",
      role: "assistant",
      parts: [calculator({ state: "output-available", output: undefined })],
    });

    expect(markup).toContain(">No output.</pre>");
  });

  it("names a dynamic tool by its toolName", () => {
    const markup = render({
      id: "a5",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "web_search",
          toolCallId: "call-2",
          state: "input-streaming",
          input: undefined,
        },
      ],
    });

    expect(markup).toContain(">web_search</span>");
    expect(markup).toContain(">Running</span>");
  });

  it("shows the input's main value in one line next to the tool's name", () => {
    const markup = render({
      id: "a8",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "cat",
          toolCallId: "call-3",
          state: "output-available",
          input: { path: "policies/customer-refunds" },
          output: "# Customer refunds",
        },
      ],
    });

    expect(markup).toMatch(
      />cat<\/span><span class="[^"]*truncate[^"]*">policies\/customer-refunds<\/span>/,
    );
  });

  it("shows no summary before the input arrives", () => {
    const markup = render({
      id: "a9",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "find",
          toolCallId: "call-4",
          state: "input-streaming",
          input: undefined,
        },
      ],
    });

    expect(markup).not.toContain("truncate");
  });

  it("renders a reply without a fence without loading the highlighter", async () => {
    const host = await mount("It's **fine**, use `code` here.");

    expect(host.innerHTML).toContain("<strong");
    expect(host.querySelector("[data-highlighted]")).toBeNull();
    expect(loaded.count).toBe(0);
  });

  it("shows a fenced reply plain first, then highlighted", async () => {
    const text = "Run:\n\n```ts\nconst a = 1;\n```";
    const host = document.createElement("div");
    const root = createRoot(host);
    // Without awaiting, the import has not resolved: the plain text shows.
    act(() => root.render(<Message message={reply(text)} />));
    expect(host.innerHTML).toContain("const a = 1;");
    expect(host.innerHTML).toContain(">Copy</button>");
    expect(host.querySelector("[data-highlighted]")).toBeNull();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.querySelector("[data-highlighted]")).not.toBeNull();
    expect(loaded.count).toBe(1);
  });

  it.each([
    ["with ~~~", "~~~\ncode\n~~~"],
    ["in a list item", "1. Run:\n\n    ```ts\n    code\n    ```"],
    ["right after a list marker", "- ```ts\n  code\n  ```"],
    ["in a quote", "> ```ts\n> code\n> ```"],
  ])("recognizes a fence %s too", async (_where, text) => {
    const host = await mount(text);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(host.querySelector("[data-highlighted]")).not.toBeNull();
  });

  it("shows a link as text unless the conversation gave it", () => {
    const text =
      "[Yours](https://example.com/a), [leak](https://evil.example/?d=salary), [leak](https:evil.example/?d=salary) and [ours](/requests/1)";
    const markup = renderToStaticMarkup(
      <Message message={reply(text)} linksTo={["https://example.com/a"]} />,
    );

    expect(markup).toContain('href="https://example.com/a"');
    expect(markup).toContain('href="/requests/1"');
    expect(markup).toContain("leak");
    expect(markup).not.toContain("evil.example");
  });

  it.each(["https:", "http:", "https://", "//"])(
    "shows a link to %s, which leads nowhere, as text",
    (href) => {
      const markup = render(reply(`Read [this](${href}) first.`));

      expect(markup).toContain("this");
      expect(markup).not.toContain("<a");
    },
  );

  describe("in a chat with documents", () => {
    const titles = { "faq/faq-expenses": "Expenses: common questions" };
    const inChat = (message: UIMessage) => (
      <DocumentTitlesProvider titles={titles}>
        <Message message={message} />
      </DocumentTitlesProvider>
    );
    const link = 'href="/knowledge/faq/faq-expenses"';

    it("links the documents WorkBot names", () => {
      const markup = renderToStaticMarkup(
        inChat(reply("Source: faq/faq-expenses#when-to-claim")),
      );

      expect(markup).toContain(link);
      expect(markup).toContain(">Expenses: common questions</a>");
      expect(markup).not.toContain("#when-to-claim");
    });

    it("links them in a reply with a fence, plain and highlighted", async () => {
      const text = "See faq/faq-expenses.\n\n```\ncode\n```";

      expect(renderToStaticMarkup(inChat(reply(text)))).toContain(link);
      const host = document.createElement("div");
      await act(async () => createRoot(host).render(inChat(reply(text))));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(
        host.querySelector('[data-highlighted="faq/faq-expenses"]'),
      ).not.toBeNull();
    });

    it("leaves what the person types and the tool cards as they are", () => {
      const markup = renderToStaticMarkup(
        <>
          {inChat({ ...reply("Read faq/faq-expenses"), role: "user" })}
          {inChat({
            id: "t",
            role: "assistant",
            parts: [
              calculator({
                state: "output-available",
                output: "Path: faq/faq-expenses",
              }),
            ],
          })}
        </>,
      );

      expect(markup).not.toContain("<a ");
    });
  });

  it("keeps the plain reply when the highlighter can't load", async () => {
    vi.resetModules();
    vi.doMock("./markdown", () => {
      throw new Error("chunk failed");
    });
    const { Message: Fresh } = await import("./message");
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () =>
      root.render(<Fresh message={reply("```\nconst a = 1;\n```")} />),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(host.innerHTML).toContain("const a = 1;");
    expect(host.innerHTML).toContain(">Copy</button>");
    expect(host.querySelector("[data-highlighted]")).toBeNull();
    vi.doUnmock("./markdown");
  });
});
