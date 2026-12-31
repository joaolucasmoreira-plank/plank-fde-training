// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountMenu } from "@/components/account-menu";

const pathname = vi.hoisted(() => ({ current: "/chat" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current }));

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() =>
    root.render(
      <>
        <AccountMenu name="Ana" level="agent" title="ana@example.com">
          <a href="/settings">Settings</a>
          <button type="button">Stay</button>
        </AccountMenu>
        <p>Elsewhere</p>
      </>,
    ),
  );
}

const menu = () => container.querySelector("details")!;

function open() {
  act(() => {
    menu().open = true;
  });
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  pathname.current = "/chat";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  render();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AccountMenu", () => {
  it("starts closed, under a button with the person's name and level", () => {
    const summary = container.querySelector("summary")!;

    expect(menu().open).toBe(false);
    expect(summary.textContent).toBe("Ana· agent");
    expect(summary.title).toBe("ana@example.com");
  });

  it("closes on a click outside, and not on one inside", () => {
    open();
    act(() => {
      container
        .querySelector("button")!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(menu().open).toBe(true);

    act(() => {
      container
        .querySelector("p")!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(menu().open).toBe(false);
  });

  it("closes when a link in it is picked", () => {
    open();
    const link = container.querySelector("a")!;
    link.addEventListener("click", (event) => event.preventDefault());

    act(() => link.click());

    expect(menu().open).toBe(false);
  });

  it("closes on Escape, and gives focus back to its button", () => {
    open();

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(menu().open).toBe(false);
    expect(document.activeElement).toBe(container.querySelector("summary"));
  });

  it("closes when the page changes", () => {
    open();

    pathname.current = "/settings";
    render();

    expect(menu().open).toBe(false);
  });
});
