// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { storageKey } from "@/lib/conversations";

import { SignOutForm } from "./sign-out-form";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
});

describe("SignOutForm", () => {
  it("clears the person's conversations and calls the action once", async () => {
    const action = vi.fn();
    localStorage.setItem(storageKey("ana@example.com"), "[]");
    localStorage.setItem(storageKey("bo@example.com"), "[]");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <SignOutForm action={action} email="ana@example.com">
          <button type="submit">Sign out</button>
        </SignOutForm>,
      );
    });
    await act(async () => {
      host.querySelector("button")!.click();
    });
    expect(localStorage.getItem(storageKey("ana@example.com"))).toBeNull();
    expect(localStorage.getItem(storageKey("bo@example.com"))).not.toBeNull();
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
});
