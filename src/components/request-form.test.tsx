import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RequestForm } from "@/components/request-form";

vi.mock("@/lib/requests/actions", () => ({ submitRequest: vi.fn() }));

/** Matches an `<option>` with this value that is selected, whatever the attribute order. */
const selected = (value: string) =>
  new RegExp(`<option[^>]*value="${value}" selected=""`);

describe("RequestForm", () => {
  it("has the four labelled fields and the submit button", () => {
    const markup = renderToStaticMarkup(<RequestForm />);

    for (const [name, label] of [
      ["title", "Title"],
      ["details", "Details"],
      ["team", "Team"],
      ["priority", "Priority"],
    ]) {
      expect(markup).toContain(`for="${name}">${label}</label>`);
      expect(markup).toContain(`name="${name}"`);
    }
    expect(markup).toMatch(/<input[^>]*name="title"/);
    expect(markup).toMatch(/<textarea[^>]*name="details"/);
    expect(markup).toMatch(/<select[^>]*name="team"/);
    expect(markup).toContain("Submit request");
  });

  it("starts on the operations team and normal priority", () => {
    const markup = renderToStaticMarkup(<RequestForm />);

    expect(markup).toMatch(selected("operations"));
    expect(markup).toMatch(selected("normal"));
  });

  it("shows each field's error and what was typed", () => {
    const markup = renderToStaticMarkup(
      <RequestForm
        initialState={{
          errors: { title: "Enter a title." },
          values: { title: "", details: "Printer jammed", team: "finance" },
        }}
      />,
    );

    expect(markup).toContain('id="title-error"');
    expect(markup).toContain("Enter a title.");
    expect(markup).toMatch(/<input[^>]*aria-invalid="true"/);
    expect(markup).toContain(">Printer jammed</textarea>");
    expect(markup).toMatch(selected("finance"));
    expect(markup).not.toMatch(selected("operations"));
    expect(markup).not.toContain('id="details-error"');
  });

  it("falls back to the default when a submitted option is not on the list", () => {
    const markup = renderToStaticMarkup(
      <RequestForm
        initialState={{
          errors: { team: "Choose a team." },
          values: { team: "marketing", priority: "asap" },
        }}
      />,
    );

    expect(markup).toMatch(selected("operations"));
    expect(markup).toMatch(selected("normal"));
    expect(markup).toContain("Choose a team.");
  });
});
