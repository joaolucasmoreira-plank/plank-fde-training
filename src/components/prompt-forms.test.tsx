// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { NewVersionForm, SplitForm } from "@/components/prompt-forms";

const actions = vi.hoisted(() => ({
  addPromptVersion: vi.fn(),
  saveSplit: vi.fn(),
}));
vi.mock("@/lib/prompt-actions", () => actions);

// Tells React that act() runs here, as it does for testing libraries.
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

/** Renders a form, types into one of its fields and submits it. */
async function submit(form: ReactNode, name: string, typed: string) {
  act(() => root.render(form));
  const field = () =>
    host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[name="${name}"]`,
    )!;
  field().value = typed;
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(
        new SubmitEvent("submit", { bubbles: true, cancelable: true }),
      );
  });
  return field();
}

const version = {
  version: 1,
  text: "You are WorkBot.",
  note: "First",
  share: 100,
  createdAt: "2026-12-18T10:00:00.000Z",
};

it("keeps a refused split as typed, with the reason", async () => {
  actions.saveSplit.mockResolvedValue({
    error: "The shares must add up to 100.",
    values: { "share-1": "90" },
  });

  const field = await submit(
    <SplitForm versions={[version]} />,
    "share-1",
    "90",
  );

  expect(field.value).toBe("90");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(host.querySelector("[aria-live]")!.textContent).toBe(
    "The shares must add up to 100.",
  );
});

it("keeps a refused version as typed, with the reason", async () => {
  actions.addPromptVersion.mockResolvedValue({
    error: "Write the note.",
    values: { note: "", text: "Be brief." },
  });

  const field = await submit(
    <NewVersionForm newest="You are WorkBot." />,
    "text",
    "Be brief.",
  );

  expect(field.value).toBe("Be brief.");
  expect(host.querySelector("[aria-live]")!.textContent).toBe(
    "Write the note.",
  );
});
