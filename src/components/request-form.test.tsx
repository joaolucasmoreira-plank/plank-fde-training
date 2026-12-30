// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RequestForm } from "@/components/request-form";

vi.mock("@/lib/requests/actions", () => ({ submitRequest: vi.fn() }));

/** The hidden input a select submits, whatever the attribute order. */
const submits = (name: string, value: string) =>
  new RegExp(`<input[^>]*name="${name}" value="${value}"`);

/** The label a select's trigger shows. */
const shows = (id: string, label: string) =>
  new RegExp(`<button[^>]*id="${id}"[^>]*>.*?</svg>${label}</span>`);

const teamProps = {
  teams: { operations: "Operations", finance: "Finance", it: "IT" },
  defaultTeam: "operations",
};

describe("RequestForm", () => {
  it("has the four labelled fields and the submit button", () => {
    const markup = renderToStaticMarkup(<RequestForm {...teamProps} />);

    for (const [name, label] of [
      ["title", "Title"],
      ["details", "Details"],
      ["team", "Team"],
      ["priority", "Priority"],
    ]) {
      expect(markup).toContain(`for="${name}">${label}</label>`);
      expect(markup).toContain(`id="${name}"`);
      expect(markup).toContain(`name="${name}"`);
    }
    expect(markup).toMatch(/<input[^>]*name="title"/);
    expect(markup).toMatch(/<textarea[^>]*name="details"/);
    expect(markup).toMatch(/<button[^>]*id="team"[^>]*role="combobox"/);
    expect(markup).toContain("Submit request");
  });

  it("starts on the operations team and normal priority", () => {
    const markup = renderToStaticMarkup(<RequestForm {...teamProps} />);

    expect(markup).toMatch(submits("team", "operations"));
    expect(markup).toMatch(submits("priority", "normal"));
    expect(markup).toMatch(shows("team", "Operations"));
    expect(markup).toMatch(shows("priority", "Normal"));
  });

  it("shows each field's error and what was typed", () => {
    const markup = renderToStaticMarkup(
      <RequestForm
        {...teamProps}
        initialState={{
          errors: { title: "Enter a title." },
          values: {
            title: "",
            details: "Printer jammed",
            team: "finance",
            priority: "urgent",
          },
        }}
      />,
    );

    expect(markup).toContain('id="title-error"');
    expect(markup).toContain("Enter a title.");
    expect(markup).toMatch(/<input[^>]*aria-invalid="true"/);
    expect(markup).toContain(">Printer jammed</textarea>");
    expect(markup).toMatch(submits("team", "finance"));
    expect(markup).toMatch(shows("team", "Finance"));
    expect(markup).toMatch(submits("priority", "urgent"));
    expect(markup).toMatch(shows("priority", "Urgent"));
    expect(markup).not.toContain('id="details-error"');
  });

  it("shows a whole-form error as an alert, with what was typed", () => {
    const markup = renderToStaticMarkup(
      <RequestForm
        {...teamProps}
        initialState={{
          values: { title: "Printer jammed", details: "Again." },
          formError: "You've filed too many requests. Try again in 4 minutes.",
        }}
      />,
    );

    expect(markup).toContain(
      '<p role="alert" class="text-sm text-destructive">You&#x27;ve filed too many requests. Try again in 4 minutes.</p>',
    );
    expect(markup).toContain('value="Printer jammed"');
  });

  it("shows no alert without a whole-form error", () => {
    expect(renderToStaticMarkup(<RequestForm {...teamProps} />)).not.toContain(
      'role="alert"',
    );
  });

  it("marks an invalid select and links it to its error", () => {
    const markup = renderToStaticMarkup(
      <RequestForm
        {...teamProps}
        initialState={{ errors: { team: "Choose a team." } }}
      />,
    );

    expect(markup).toMatch(
      /<button[^>]*id="team"[^>]*aria-invalid="true" aria-describedby="team-error"/,
    );
    expect(markup).toContain('<p id="team-error"');
  });

  it("falls back to the default when a submitted option is not on the list", () => {
    const markup = renderToStaticMarkup(
      <RequestForm
        {...teamProps}
        initialState={{
          errors: { team: "Choose a team." },
          values: { team: "marketing", priority: "asap" },
        }}
      />,
    );

    expect(markup).toMatch(submits("team", "operations"));
    expect(markup).toMatch(submits("priority", "normal"));
    expect(markup).toContain("Choose a team.");
  });

  it("submits to the given action with its own button label", async () => {
    const action = vi.fn(async () => ({}));
    const markup = renderToStaticMarkup(
      <RequestForm
        {...teamProps}
        action={action}
        initialState={{
          values: {
            title: "Badge printer",
            details: "Out of labels",
            team: "it",
            priority: "high",
          },
        }}
        submitLabel="Save changes"
        pendingLabel="Saving…"
      />,
    );

    expect(markup).toMatch(/<input[^>]*value="Badge printer"/);
    expect(markup).toMatch(submits("team", "it"));
    expect(markup).toContain(">Save changes</button>");
    expect(markup).not.toContain("Submit request");
  });

  describe("announcing errors the server answers with", () => {
    /** Renders the form, submits it and lets the action's answer settle. */
    async function submitWith(
      errors: { title?: string; team?: string },
      props: { submitLabel?: string } = {},
    ) {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const action = vi.fn(async () => ({ errors }));
      act(() =>
        root.render(<RequestForm {...teamProps} action={action} {...props} />),
      );
      expect(host.querySelector('[role="alert"]')).toBeNull();

      const form = host.querySelector("form")!;
      await act(async () => {
        form.dispatchEvent(
          new SubmitEvent("submit", { bubbles: true, cancelable: true }),
        );
        for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
      });
      const alerts = [...host.querySelectorAll('[role="alert"]')];
      act(() => root.unmount());
      host.remove();
      return alerts;
    }

    it("announces a text field's error", async () => {
      const alerts = await submitWith({ title: "Enter a title." });
      expect(alerts.map((a) => a.textContent)).toEqual(["Enter a title."]);
      expect(alerts[0].id).toBe("title-error");
    });

    it("announces a select's error", async () => {
      const alerts = await submitWith({ team: "Choose a team." });
      expect(alerts.map((a) => a.textContent)).toEqual(["Choose a team."]);
      expect(alerts[0].id).toBe("team-error");
    });

    it("announces them on the edit form too", async () => {
      const alerts = await submitWith(
        { title: "Enter a title." },
        { submitLabel: "Save changes" },
      );
      expect(alerts.map((a) => a.textContent)).toEqual(["Enter a title."]);
    });
  });
});
