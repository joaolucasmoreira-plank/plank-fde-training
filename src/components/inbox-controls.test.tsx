// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InboxRefresh, ReviewButtons } from "@/components/inbox-controls";

// One router for every render, as Next.js gives.
const { refresh, router } = vi.hoisted(() => {
  const refresh = vi.fn();
  return { refresh, router: { refresh } };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const reviewDocument = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inbox-actions", () => ({
  reviewDocument,
  runReminders: vi.fn(),
}));

// Tells React that act() runs here, as it does for testing libraries.
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<ReviewButtons assistant="WorkBot" id="item-1" />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  refresh.mockReset();
  reviewDocument.mockReset();
});

const buttons = () => [...host.querySelectorAll("button")];
const message = () => host.querySelector("[aria-live]")!.textContent;

/** Clicks Approve and lets the action settle. */
async function approve() {
  const form = host.querySelector("form")!;
  const submitter = buttons()[0];
  await act(async () => {
    form.dispatchEvent(
      new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }),
    );
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("ReviewButtons", () => {
  it("sends the decision, then refreshes the page with the buttons off", async () => {
    reviewDocument.mockResolvedValueOnce({});

    await approve();

    const sent = reviewDocument.mock.calls[0][1] as FormData;
    expect(Object.fromEntries(sent)).toEqual({
      id: "item-1",
      decision: "approve",
    });
    expect(buttons().every((button) => button.disabled)).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("turns the buttons back on, and stops refreshing, when the row still waits after a minute", async () => {
    reviewDocument.mockResolvedValueOnce({});

    await approve();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    const refreshes = refresh.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(refresh).toHaveBeenCalledTimes(refreshes);
    expect(buttons().every((button) => !button.disabled)).toBe(true);
    expect(message()).toBe(
      "WorkBot hasn't taken this decision yet. Send it again.",
    );
  });

  it("shows why the decision wasn't sent, with the buttons on", async () => {
    reviewDocument.mockResolvedValueOnce({
      error: "This document isn't waiting for a review.",
    });

    await approve();

    expect(message()).toBe("This document isn't waiting for a review.");
    expect(buttons().every((button) => !button.disabled)).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("InboxRefresh", () => {
  it("stops after 5 minutes of the same value, and starts again with another", () => {
    act(() => root.render(<InboxRefresh running="a:received" />));
    act(() => vi.advanceTimersByTime(5 * 60_000));
    const stopped = refresh.mock.calls.length;
    expect(stopped).toBeGreaterThan(0);
    act(() => vi.advanceTimersByTime(60_000));
    expect(refresh).toHaveBeenCalledTimes(stopped);

    act(() => root.render(<InboxRefresh running="a:received,b:received" />));
    act(() => vi.advanceTimersByTime(4_000));
    expect(refresh.mock.calls.length).toBe(stopped + 2);
  });

  it("doesn't refresh with nothing running", () => {
    act(() => root.render(<InboxRefresh running="" />));
    act(() => vi.advanceTimersByTime(60_000));
    expect(refresh).not.toHaveBeenCalled();
  });
});
