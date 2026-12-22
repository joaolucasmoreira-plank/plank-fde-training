// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SignInState } from "@/lib/auth-actions";

const signIn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-actions", () => ({ signIn }));

import { SignInForm } from "@/components/sign-in-form";

const codeStep: SignInState = { step: "code", email: "a@example.com" };
// An answer that stays on its way until the test ends: React entangles
// transitions, so one that never ends would hold up the next test's.
let release: (state: SignInState) => void = () => {};
const never = () =>
  new Promise<SignInState>((resolve) => {
    release = resolve;
  });

let container: HTMLDivElement;
let root: Root;

const buttons = () =>
  [...container.querySelectorAll("button")] as HTMLButtonElement[];
const button = (name: string) => buttons().find((b) => b.textContent === name)!;

async function click(name: string) {
  await act(async () => {
    button(name).click();
  });
}

async function openCodeStep() {
  signIn.mockResolvedValueOnce(codeStep);
  await act(async () => root.render(<SignInForm next="/" />));
  await click("Send code");
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  signIn.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => release(codeStep));
  release = () => {};
  act(() => root.unmount());
  container.remove();
});

describe("SignInForm", () => {
  it("disables every button while a new code is sent, without saying Signing in", async () => {
    await openCodeStep();
    signIn.mockImplementationOnce(never);
    await click("Send a new code");
    expect(buttons()).toHaveLength(3);
    for (const b of buttons()) expect(b.disabled).toBe(true);
    expect(container.textContent).not.toContain("Signing in…");
  });

  it("says Signing in while a code is checked", async () => {
    await openCodeStep();
    signIn.mockImplementationOnce(never);
    await click("Sign in");
    expect(button("Signing in…")).toBeTruthy();
    for (const b of buttons()) expect(b.disabled).toBe(true);
  });

  it("shows an error and enables every button once the answer arrives", async () => {
    await openCodeStep();
    signIn.mockResolvedValueOnce({ ...codeStep, error: "That code is wrong." });
    await click("Sign in");
    expect(container.querySelector("[role=alert]")?.textContent).toBe(
      "That code is wrong.",
    );
    expect(buttons()).toHaveLength(3);
    for (const b of buttons()) expect(b.disabled).toBe(false);
  });
});
