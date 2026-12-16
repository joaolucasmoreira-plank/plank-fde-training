import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  InvestigateButton,
  InvestigateForm,
} from "@/components/investigate-button";

// Whether the form's action is running; each test sets it.
const formStatus = vi.hoisted(() => ({ pending: false }));
vi.mock("react-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-dom")>()),
  useFormStatus: () => formStatus,
}));

function render(pending: boolean) {
  formStatus.pending = pending;
  return renderToStaticMarkup(<InvestigateButton />);
}

describe("InvestigateButton", () => {
  it("idle, is an enabled submit button that says Investigate", () => {
    const markup = render(false);

    expect(markup).toMatch(/<button[^>]*type="submit"/);
    expect(markup).not.toMatch(/<button[^>]* disabled=""/);
    expect(markup).toContain("Investigate</button>");
    expect(markup).not.toContain("animate-spin");
  });

  it("running, is disabled and shows a spinner and Investigating…", () => {
    const markup = render(true);

    expect(markup).toMatch(/<button[^>]* disabled=""/);
    expect(markup).toContain("Investigating…</button>");
    expect(markup).toContain("animate-spin");
  });
});

describe("InvestigateForm", () => {
  it("puts the button in a form, with no error before the first run", () => {
    formStatus.pending = false;
    const markup = renderToStaticMarkup(
      <InvestigateForm action={async () => ({})} />,
    );

    expect(markup).toMatch(/^<form[^>]*>.*<button[^>]*type="submit"/);
    expect(markup).toMatch(/<p aria-live="polite"[^>]*><\/p>/);
  });
});
