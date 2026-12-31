// @vitest-environment happy-dom
import type { UIMessage } from "ai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Message } from "@/components/message";

const decideDraft = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ticket-draft-actions", () => ({ decideDraft }));

const preview = "New ticket in acme/tickets\n\n**Not** <b>bold</b>";
const message = (output: string): UIMessage => ({
  id: "m1",
  role: "assistant",
  parts: [
    {
      type: "tool-file_ticket",
      toolCallId: "1",
      state: "output-available",
      input: {},
      output,
    },
  ],
});

let container: HTMLDivElement;
let root: Root;
const show = (output: string) =>
  act(() => root.render(<Message message={message(output)} />));
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === name,
  );
const press = (name: string) => act(async () => button(name)!.click());

beforeEach(async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  decideDraft.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await show(JSON.stringify({ draft: "d1", preview }));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("shows the text as it is, and sends only the draft's id and the button", async () => {
  expect(container.querySelector("pre")!.textContent).toBe(preview);
  decideDraft.mockResolvedValue({
    done: "Done: filed ticket #7.",
    link: "https://github.com/acme/tickets/issues/7",
  });
  await press("Send to GitHub");
  const [id, , form] = decideDraft.mock.lastCall!;
  expect([id, ...form.entries()]).toEqual(["d1", ["decision", "send"]]);
  expect(container.querySelector('[role="status"]')!.textContent).toContain(
    "filed ticket #7",
  );
  expect(container.querySelector("a")!.href).toContain("/issues/7");
  expect(button("Send to GitHub")).toBeUndefined();
});

it("says why it failed and can be tried again, or cancelled", async () => {
  decideDraft.mockResolvedValue({ error: "GitHub is down" });
  await press("Send to GitHub");
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(
    "GitHub is down",
  );
  decideDraft.mockResolvedValue({ done: "Cancelled." });
  await press("Cancel");
  expect(decideDraft.mock.lastCall![2].get("decision")).toBe("cancel");
  expect(button("Send to GitHub")).toBeUndefined();
});

it("shows any other answer as a tool call", async () => {
  await show("A dry run: nothing was sent.");
  expect(button("Send to GitHub")).toBeUndefined();
  expect(container.textContent).toContain("A dry run");
});
