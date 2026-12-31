// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { AddPersonForm } from "@/components/people-forms";
import { submitPerson } from "@/lib/people-actions";

vi.mock("@/lib/people-actions", () => ({
  submitPerson: vi.fn(),
  changePerson: vi.fn(),
}));

it("keeps the level after an error, and goes back to viewer after each person added", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(container).render(<AddPersonForm />));

  const level = () =>
    container.querySelector<HTMLInputElement>('input[name="level"]')?.value;
  const choose = async (name: string) => {
    await act(async () =>
      container.querySelector<HTMLElement>("#level")!.click(),
    );
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((one) => one.textContent === name)!;
    await act(async () => option.click());
  };
  // happy-dom's requestSubmit() names the form itself as the submitter.
  const submit = () =>
    act(async () => {
      container
        .querySelector("form")!
        .dispatchEvent(
          new SubmitEvent("submit", { bubbles: true, cancelable: true }),
        );
    });

  await choose("admin");
  expect(level()).toBe("admin");
  const values = { name: "Bo", email: "bo", level: "admin" };
  vi.mocked(submitPerson).mockResolvedValueOnce({
    error: "No",
    values,
    added: 0,
  });
  await submit();
  expect(container.textContent).toContain("No");
  expect(level()).toBe("admin");

  for (const added of [1, 2]) {
    await choose("admin");
    vi.mocked(submitPerson).mockResolvedValueOnce({ added });
    await submit();
    expect(level()).toBe("viewer");
  }
});
