// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SyncButton } from "@/components/sync-button";

const syncNow = vi.hoisted(() => vi.fn<() => Promise<{ error?: string }>>());
vi.mock("@/lib/ticket-actions", () => ({ syncNow }));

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
  act(() => root.render(<SyncButton />));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const button = () => host.querySelector("button")!;

it("is disabled while it pulls, then says when the pull failed", async () => {
  let answer!: (state: { error?: string }) => void;
  syncNow.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

  await act(async () => button().click());
  expect(button().disabled).toBe(true);
  expect(button().textContent).toBe("Syncing…");

  await act(async () => answer({ error: "WorkBot couldn't pull." }));
  expect(button().disabled).toBe(false);
  expect(button().textContent).toBe("Sync now");
  expect(host.querySelector("[aria-live]")!.textContent).toBe(
    "WorkBot couldn't pull.",
  );
});
