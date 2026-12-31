// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { AddPersonForm, LevelForm } from "@/components/people-forms";
import { changePerson, submitPerson } from "@/lib/people-actions";

vi.mock("@/lib/people-actions", () => ({
  submitPerson: vi.fn(),
  changePerson: vi.fn(),
}));

/** Renders a form, and gives back what a person would do in it. */
async function render(form: React.ReactElement) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(container).render(form));
  const level = () =>
    container.querySelector<HTMLInputElement>('input[name="level"]')?.value;
  const choose = async (name: string) => {
    await act(async () =>
      container.querySelector<HTMLElement>('[role="combobox"]')!.click(),
    );
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((one) => one.textContent === name)!;
    await act(async () => option.click());
  };
  // happy-dom's requestSubmit() names the form itself as the submitter.
  const submit = (submitter?: HTMLElement) =>
    act(async () => {
      const event = { bubbles: true, cancelable: true, submitter };
      container
        .querySelector("form")!
        .dispatchEvent(new SubmitEvent("submit", event));
    });
  return { container, level, choose, submit };
}

it("keeps the level after an error, and goes back to viewer after each person added", async () => {
  const { container, level, choose, submit } = await render(<AddPersonForm />);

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

it("offers to save only a level that isn't saved, and spins only the button pressed until it is", async () => {
  const { container, choose, submit } = await render(
    <LevelForm
      action={changePerson}
      field="email"
      who="bo@example.com"
      level="viewer"
    />,
  );
  const [save, remove] = container.querySelectorAll<HTMLElement>(
    'button[type="submit"]',
  );
  /** The form is marked for the notice, and its Save button shows. */
  const unsaved = () => {
    const marked = container.querySelector("[data-unsaved]") !== null;
    expect(save.classList.contains("invisible")).toBe(!marked);
    return marked;
  };
  expect(unsaved()).toBe(false);
  await choose("agent");
  expect(unsaved()).toBe(true);
  await choose("viewer");
  expect(unsaved()).toBe(false);
  await choose("agent");

  const { promise, resolve } = Promise.withResolvers<{ error: string }>();
  vi.mocked(changePerson).mockReturnValueOnce(promise);
  await submit(save);
  expect(save.textContent).toBe("Saving…");
  expect(save.querySelector(".animate-spin")).not.toBeNull();
  expect(remove.textContent).toBe("Remove");

  await act(async () => resolve({ error: "No" }));
  expect(save.textContent).toBe("Save");
  expect(unsaved()).toBe(true);
});
