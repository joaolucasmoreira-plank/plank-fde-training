// @vitest-environment happy-dom
import type { Spec } from "@json-render/react";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GeneratedUI, safeSpec, sitePath } from "@/components/generated-ui";
import { fileFromPage, type Submission } from "@/lib/requests/file-from-page";

// The real filing posts to the API; file-from-page.test.ts tests it.
vi.mock("@/lib/requests/file-from-page", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/requests/file-from-page")>()),
  fileFromPage: vi.fn(),
}));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement;

function render(ui: ReactNode) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(ui));
  return host;
}

afterEach(() => {
  vi.mocked(fileFromPage).mockReset();
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

/** Types into a field the way a person does, so React sees the change. */
function type(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const prototype = Object.getPrototypeOf(field);
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The open tab panel's text: a closing panel stays a moment, inert. */
function openPanel() {
  return [...host.querySelectorAll('[role="tabpanel"]:not([inert])')]
    .map((panel) => panel.textContent)
    .join("|");
}

function click(element: Element) {
  act(() => (element as HTMLElement).click());
}

function button(name: string) {
  const found = [...host.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}

/**
 * A spec whose root Page holds the given elements that no other element
 * holds, in order.
 */
function page(
  elements: Spec["elements"],
  state?: Record<string, unknown>,
): Spec {
  const held = new Set(
    Object.values(elements).flatMap((element) => element.children ?? []),
  );
  return {
    root: "page",
    elements: {
      page: {
        type: "Page",
        props: { title: "Operations dashboard", description: "Live counts" },
        children: Object.keys(elements).filter((key) => !held.has(key)),
      },
      ...elements,
    },
    ...(state ? { state } : {}),
  };
}

const failedSubmission: Submission = {
  status: "failed",
  tone: "danger",
  message: "WorkBot can't save right now. Try again.",
  link: null,
  errors: {},
};

/**
 * The form the catalog's prompt asks for: fields bound under /form, a Button
 * that files them, and an Alert and a Link that show /submission.
 */
function requestForm(state: Record<string, unknown> = {}) {
  return page(
    {
      form: {
        type: "Form",
        props: { title: "Onboard a vendor" },
        children: ["title", "details", "team", "submit", "result", "open"],
      },
      title: {
        type: "Input",
        props: {
          label: "Title",
          value: { $bindState: "/form/title" },
          placeholder: null,
          error: { $state: "/submission/errors/title" },
        },
        children: [],
      },
      details: {
        type: "Textarea",
        props: {
          label: "Details",
          value: { $bindState: "/form/details" },
          placeholder: null,
          error: { $state: "/submission/errors/details" },
        },
        children: [],
      },
      team: {
        type: "Select",
        props: {
          label: "Team",
          value: { $bindState: "/form/team" },
          options: ["finance", "it"],
          error: { $state: "/submission/errors/team" },
        },
        children: [],
      },
      submit: {
        type: "Button",
        props: { label: "File request", variant: "primary" },
        on: {
          press: {
            action: "submit_request",
            params: {
              title: { $state: "/form/title" },
              details: { $state: "/form/details" },
              team: { $state: "/form/team" },
              priority: "normal",
            },
          },
        },
        children: [],
      },
      result: {
        type: "Alert",
        props: {
          title: { $state: "/submission/message" },
          description: null,
          tone: { $state: "/submission/tone" },
        },
        visible: { $state: "/submission/status" },
        children: [],
      },
      open: {
        type: "Link",
        props: {
          text: "Open the request",
          href: { $state: "/submission/link" },
        },
        visible: { $state: "/submission/status", eq: "filed" },
        children: [],
      },
    } as unknown as Spec["elements"],
    { form: { title: "", details: "", team: "finance" }, ...state },
  );
}

describe("GeneratedUI", () => {
  it("draws nothing before the root arrives", () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={{ root: "", elements: {} }}
        loading
      />,
    );

    expect(html.textContent).toBe("");
  });

  it("draws every component in the catalog", () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page({
          grid: {
            type: "Grid",
            props: { columns: 2, gap: "md" },
            children: ["total", "open"],
          },
          total: {
            type: "Metric",
            props: { label: "Total requests", value: 4, detail: null },
            children: [],
          },
          open: {
            type: "Metric",
            props: { label: "Open", value: 2, detail: "Awaiting pickup" },
            children: [],
          },
          card: {
            type: "Card",
            props: { title: "Open requests by team", description: null },
            children: ["bars"],
          },
          bars: {
            type: "BarChart",
            props: {
              title: null,
              data: [
                { label: "it", value: 2 },
                { label: "finance", value: 1 },
              ],
            },
            children: [],
          },
          line: {
            type: "LineChart",
            props: {
              title: "Filed per day",
              data: [
                { label: "Mon", value: 1 },
                { label: "Tue", value: 3 },
              ],
            },
            children: [],
          },
          pie: {
            type: "PieChart",
            props: {
              title: "By priority",
              data: [
                { label: "high", value: 3 },
                { label: "low", value: 1 },
              ],
            },
            children: [],
          },
          table: {
            type: "Table",
            props: {
              caption: "Latest requests",
              columns: ["Request", "Team"],
              rows: [["New laptop", "it"]],
            },
            children: [],
          },
          stack: {
            type: "Stack",
            props: { direction: "horizontal", gap: "sm" },
            children: ["heading", "text", "badge"],
          },
          heading: {
            type: "Heading",
            props: { text: "Details", level: 2 },
            children: [],
          },
          text: {
            type: "Text",
            props: { text: "Updated just now", tone: "muted" },
            children: [],
          },
          badge: {
            type: "Badge",
            props: { text: "Urgent", tone: "danger" },
            children: [],
          },
          alert: {
            type: "Alert",
            props: {
              title: "Two requests wait",
              description: "Pick them up",
              tone: "warning",
            },
            children: [],
          },
          link: {
            type: "Link",
            props: { text: "All requests", href: "/requests" },
            children: [],
          },
          progress: {
            type: "Progress",
            props: { label: "Done", value: 25 },
            children: [],
          },
          timeline: {
            type: "Timeline",
            props: {
              items: [{ title: "Filed", date: "Dec 1", description: "By Ana" }],
            },
            children: [],
          },
          form: {
            type: "Form",
            props: { title: "Log a request" },
            children: ["input", "textarea", "select", "checkbox", "submit"],
          },
          input: {
            type: "Input",
            props: { label: "Title", value: null, placeholder: "A title" },
            children: [],
          },
          textarea: {
            type: "Textarea",
            props: { label: "Details", value: null, placeholder: null },
            children: [],
          },
          select: {
            type: "Select",
            props: { label: "Team", value: "finance", options: ["finance"] },
            children: [],
          },
          checkbox: {
            type: "Checkbox",
            props: { label: "I checked the policy", checked: null },
            children: [],
          },
          submit: {
            type: "Button",
            props: { label: "File request", variant: "primary" },
            children: [],
          },
        })}
      />,
    );
    const text = html.textContent;

    for (const shown of [
      "Operations dashboard",
      "Live counts",
      "Total requests",
      "Awaiting pickup",
      "Open requests by team",
      "finance",
      "Filed per day",
      "By priority",
      "Latest requests",
      "New laptop",
      "Details",
      "Updated just now",
      "Urgent",
      "Two requests wait",
      "Pick them up",
      "25%",
      "Dec 1",
      "Log a request",
      "Team",
      "I checked the policy",
      "File request",
    ]) {
      expect(text).toContain(shown);
    }
    expect(html.querySelector("polyline")).not.toBeNull();
    expect(
      html.querySelector('svg[aria-label="By priority, high: 3, low: 1"]'),
    ).not.toBeNull();
    expect(html.querySelector('input[placeholder="A title"]')).not.toBeNull();
    expect(html.querySelector("textarea")).not.toBeNull();
    expect(html.querySelector('[data-slot="checkbox"]')).not.toBeNull();
    expect(html.querySelector('a[href="/requests"]')?.textContent).toBe(
      "All requests",
    );
    // The longest bar fills its track; the others are a share of it.
    const bars = [
      ...html.querySelectorAll<HTMLElement>("li span.bg-primary[style]"),
    ];
    expect(bars.map((bar) => bar.style.width)).toEqual(["100%", "50%"]);
  });

  it("draws lists that haven't arrived as empty, then fills them when the state streams in", () => {
    const elements: Spec["elements"] = {
      table: {
        type: "Table",
        props: {
          caption: null,
          columns: ["Request"],
          rows: { $state: "/rows" },
        },
        children: [],
      },
      bars: {
        type: "BarChart",
        props: { title: "By team", data: { $state: "/teams" } },
        children: [],
      },
      timeline: {
        type: "Timeline",
        props: { items: { $state: "/events" } },
        children: [],
      },
    } as unknown as Spec["elements"];

    const html = render(
      <GeneratedUI assistant="WorkBot" spec={page(elements)} loading />,
    );
    expect(html.textContent).toContain("By team");
    expect(html.textContent).not.toContain("Badge printer");

    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(elements, {
          rows: [["Badge printer"]],
          teams: [{ label: "it", value: 3 }],
          events: [{ title: "Filed", date: null, description: null }],
        })}
      />,
    );

    expect(html.textContent).toContain("Badge printer");
    expect(html.textContent).toContain("it3");
    expect(html.textContent).toContain("Filed");
  });

  it("shows an array the stream changed in place", () => {
    const rows = [["First"]];
    const spec = page(
      {
        table: {
          type: "Table",
          props: {
            caption: null,
            columns: ["Request"],
            rows: { $state: "/rows" },
          },
          children: [],
        },
      } as unknown as Spec["elements"],
      { rows },
    );
    const html = render(
      <GeneratedUI assistant="WorkBot" spec={spec} loading />,
    );
    expect(html.textContent).toContain("First");

    // useUIStream applies a patch such as /state/rows/- to the same array.
    rows.push(["Second"]);
    render(<GeneratedUI assistant="WorkBot" spec={{ ...spec }} />);

    expect(html.textContent).toContain("Second");
  });

  it("keeps the selected tab in state, where a visible condition reads it", () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page({
          tabs: {
            type: "Tabs",
            props: {
              labels: ["Teams", "Priorities"],
              value: { $bindState: "/tab" },
            },
            children: ["teams", "priorities"],
          },
          teams: {
            type: "Text",
            props: { text: "Teams panel", tone: null },
            children: [],
          },
          priorities: {
            type: "Text",
            props: { text: "Priorities panel", tone: null },
            children: [],
          },
          note: {
            type: "Text",
            props: { text: "About priorities", tone: null },
            visible: { $state: "/tab", eq: "Priorities" },
            children: [],
          },
        } as unknown as Spec["elements"])}
      />,
    );

    expect(openPanel()).toBe("Teams panel");
    expect(html.textContent).not.toContain("About priorities");

    click(button("Priorities"));

    expect(openPanel()).toBe("Priorities panel");
    expect(html.textContent).toContain("About priorities");
  });

  it("switches tabs whose value isn't bound", () => {
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page({
          tabs: {
            type: "Tabs",
            props: { labels: ["One", "Two"], value: null },
            children: ["one", "two"],
          },
          one: {
            type: "Text",
            props: { text: "First", tone: null },
            children: [],
          },
          two: {
            type: "Text",
            props: { text: "Second", tone: null },
            children: [],
          },
        })}
      />,
    );

    expect(openPanel()).toBe("First");

    click(button("Two"));

    expect(openPanel()).toBe("Second");
  });

  it("runs submit_request with the values typed into bound fields", async () => {
    vi.mocked(fileFromPage).mockResolvedValue(failedSubmission);
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          {
            form: {
              type: "Form",
              props: { title: null },
              children: ["title", "details", "submit"],
            },
            title: {
              type: "Input",
              props: {
                label: "Title",
                value: { $bindState: "/form/title" },
                placeholder: null,
              },
              children: [],
            },
            details: {
              type: "Textarea",
              props: {
                label: "Details",
                value: { $bindState: "/form/details" },
                placeholder: null,
              },
              children: [],
            },
            submit: {
              type: "Button",
              props: { label: "File request", variant: "primary" },
              on: {
                press: {
                  action: "submit_request",
                  params: {
                    title: { $state: "/form/title" },
                    details: { $state: "/form/details" },
                    team: "finance",
                  },
                },
              },
              children: [],
            },
          } as unknown as Spec["elements"],
          { form: { title: "", details: "" } },
        )}
      />,
    );

    type(html.querySelector("input")!, "Onboard Acme");
    type(html.querySelector("textarea")!, "A new vendor for payroll.");
    expect(html.querySelector("input")!.value).toBe("Onboard Acme");

    await act(async () => button("File request").click());

    expect(fileFromPage).toHaveBeenCalledWith(
      {
        title: "Onboard Acme",
        details: "A new vendor for payroll.",
        team: "finance",
      },
      "WorkBot",
    );
  });

  it("keeps what the person typed while later patches stream in", () => {
    const elements = {
      title: {
        type: "Input",
        props: {
          label: "Title",
          value: { $bindState: "/form/title" },
          placeholder: null,
        },
        children: [],
      },
    } as unknown as Spec["elements"];
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(elements, { form: { title: "" } })}
        loading
      />,
    );

    type(html.querySelector("input")!, "Onboard Acme");
    // A later patch adds a sibling field and a new element.
    render(
      <GeneratedUI
        assistant="WorkBot"
        loading
        spec={page(
          {
            ...elements,
            note: {
              type: "Text",
              props: { text: "Almost there", tone: null },
              children: [],
            },
          },
          { form: { title: "", details: "" } },
        )}
      />,
    );

    expect(html.textContent).toContain("Almost there");
    expect(html.querySelector("input")!.value).toBe("Onboard Acme");
  });

  it("replaces a typed value when the spec itself changes that path", () => {
    const elements = {
      title: {
        type: "Input",
        props: {
          label: "Title",
          value: { $bindState: "/title" },
          placeholder: null,
        },
        children: [],
      },
    } as unknown as Spec["elements"];
    const html = render(
      <GeneratedUI assistant="WorkBot" spec={page(elements, { title: "" })} />,
    );
    type(html.querySelector("input")!, "Typed");

    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(elements, { title: "From an edit" })}
      />,
    );

    expect(html.querySelector("input")!.value).toBe("From an edit");
  });

  it("clears state an edit removed, and keeps what the spec never held", async () => {
    vi.mocked(fileFromPage).mockResolvedValue(failedSubmission);
    const elements = {
      form: {
        type: "Form",
        props: { title: null },
        children: ["note", "submit"],
      },
      note: {
        type: "Input",
        props: {
          label: "Note",
          value: { $bindState: "/note" },
          placeholder: null,
        },
        children: [],
      },
      submit: {
        type: "Button",
        props: { label: "File request", variant: "primary" },
        on: {
          press: {
            action: "submit_request",
            params: {
              title: { $state: "/form/title" },
              team: { $state: "/team" },
              note: { $state: "/note" },
            },
          },
        },
        children: [],
      },
    } as unknown as Spec["elements"];
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(elements, { form: { title: "Old title" }, team: "it" })}
      />,
    );
    type(html.querySelector("input")!, "Typed");

    // The edit moves the title and drops the team.
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(elements, { form: {}, request: { title: "Old title" } })}
      />,
    );
    await act(async () => button("File request").click());

    expect(fileFromPage).toHaveBeenCalledWith(
      {
        title: undefined,
        team: undefined,
        note: "Typed",
      },
      "WorkBot",
    );
  });

  it("writes the tab shown by default into state, for visible conditions", () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          {
            tabs: {
              type: "Tabs",
              props: {
                labels: ["Teams", "Priorities"],
                value: { $bindState: "/tab" },
              },
              children: ["teams", "priorities"],
            },
            teams: {
              type: "Text",
              props: { text: "Teams panel", tone: null },
              children: [],
            },
            priorities: {
              type: "Text",
              props: { text: "Priorities panel", tone: null },
              children: [],
            },
            note: {
              type: "Text",
              props: { text: "About teams", tone: null },
              visible: { $state: "/tab", eq: "Teams" },
              children: [],
            },
          } as unknown as Spec["elements"],
          { tab: "Gone" },
        )}
      />,
    );

    expect(openPanel()).toBe("Teams panel");
    expect(html.textContent).toContain("About teams");
  });

  it("takes typing in a field that isn't bound", () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page({
          title: {
            type: "Input",
            props: { label: "Title", value: null, placeholder: null },
            children: [],
          },
        })}
      />,
    );

    type(html.querySelector("input")!, "Typed");

    expect(html.querySelector("input")!.value).toBe("Typed");
  });

  it("files the form, shows what happened, links the request and clears the fields", async () => {
    let answer!: (submission: Submission) => void;
    vi.mocked(fileFromPage).mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    const html = render(
      <GeneratedUI assistant="WorkBot" spec={requestForm()} />,
    );
    type(html.querySelector("input")!, "Onboard Northwind");
    type(html.querySelector("textarea")!, "Tax ID attached.");

    await act(async () => button("File request").click());

    expect(fileFromPage).toHaveBeenCalledWith(
      {
        title: "Onboard Northwind",
        details: "Tax ID attached.",
        team: "finance",
        priority: "normal",
      },
      "WorkBot",
    );
    expect(html.textContent).toContain("Filing the request…");
    expect(html.querySelector("a")).toBeNull();

    await act(async () =>
      answer({
        status: "filed",
        tone: "success",
        message: "Filed: Onboard Northwind",
        link: "/requests/5b1f6a52-8c1e-4d3c-9d1c-2f1c6c4b7a10",
        errors: {},
      }),
    );

    expect(html.textContent).toContain("Filed: Onboard Northwind");
    expect(html.querySelector("a")?.getAttribute("href")).toBe(
      "/requests/5b1f6a52-8c1e-4d3c-9d1c-2f1c6c4b7a10",
    );
    expect(html.querySelector("input")!.value).toBe("");
    expect(html.querySelector("textarea")!.value).toBe("");
  });

  it("clears only the filed form's fields, and keeps what was typed while it filed", async () => {
    let answer!: (submission: Submission) => void;
    vi.mocked(fileFromPage).mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    const form = requestForm();
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={{
          ...form,
          elements: {
            ...form.elements,
            page: {
              ...form.elements.page,
              children: [...form.elements.page.children!, "other", "fileOther"],
            },
            // A second form, with its own Button.
            fileOther: {
              type: "Button",
              props: { label: "File other", variant: "primary" },
              on: {
                press: {
                  action: "submit_request",
                  params: { title: { $state: "/other/title" } },
                },
              },
              children: [],
            },
            other: {
              type: "Input",
              props: {
                label: "Other form's title",
                value: { $bindState: "/other/title" },
                placeholder: null,
                error: null,
              },
              children: [],
            },
          } as unknown as Spec["elements"],
        }}
      />,
    );
    const field = (label: string) => {
      const found = [...html.querySelectorAll("label")].find(
        (element) => element.textContent === label,
      );
      return document.getElementById(found!.htmlFor) as HTMLInputElement;
    };
    const title = field("Title");
    const other = field("Other form's title");
    type(title, "Onboard Northwind");
    type(html.querySelector("textarea")!, "Tax ID attached.");
    type(other, "Something else");

    await act(async () => button("File request").click());
    type(html.querySelector("textarea")!, "Typed while filing");
    await act(async () =>
      answer({
        status: "filed",
        tone: "success",
        message: "Filed: Onboard Northwind",
        link: "/requests/5b1f6a52-8c1e-4d3c-9d1c-2f1c6c4b7a10",
        errors: {},
      }),
    );

    expect(title.value).toBe("");
    expect(html.querySelector("textarea")!.value).toBe("Typed while filing");
    expect(other.value).toBe("Something else");
  });

  it("files once while a request is on its way", async () => {
    vi.mocked(fileFromPage).mockReturnValue(new Promise(() => {}));
    render(<GeneratedUI assistant="WorkBot" spec={requestForm()} />);

    await act(async () => button("File request").click());
    await act(async () => button("File request").click());

    expect(fileFromPage).toHaveBeenCalledTimes(1);
  });

  it("shows each field's error under it and keeps what was typed", async () => {
    vi.mocked(fileFromPage).mockResolvedValue({
      ...failedSubmission,
      message:
        "The request wasn't filed. Enter a title. Describe what you need.",
      errors: { title: "Enter a title.", details: "Describe what you need." },
    });
    const html = render(
      <GeneratedUI assistant="WorkBot" spec={requestForm()} />,
    );
    type(html.querySelector("textarea")!, "Half a thought");

    await act(async () => button("File request").click());

    expect(html.textContent).toContain(
      "The request wasn't filed. Enter a title. Describe what you need.",
    );
    const input = html.querySelector("input")!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(input.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toBe("Enter a title.");
    expect(html.textContent).toContain("Describe what you need.");
    expect(html.querySelector("textarea")!.value).toBe("Half a thought");
    expect(html.querySelector("a")).toBeNull();
  });

  it("keeps what happened on screen when an edit streams in", async () => {
    vi.mocked(fileFromPage).mockResolvedValue(failedSubmission);
    const html = render(
      <GeneratedUI assistant="WorkBot" spec={requestForm()} />,
    );
    await act(async () => button("File request").click());

    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={requestForm({ note: "Edited" })}
      />,
    );

    expect(html.textContent).toContain(failedSubmission.message);
  });

  it("hands what happened to onUnshownSubmission only when the page doesn't show it", async () => {
    vi.mocked(fileFromPage).mockResolvedValue(failedSubmission);
    const onUnshownSubmission = vi.fn();
    const shown = requestForm();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={shown}
        onUnshownSubmission={onUnshownSubmission}
      />,
    );
    await act(async () => button("File request").click());
    expect(onUnshownSubmission).not.toHaveBeenCalled();

    // The same form without the Alert and the Link that show /submission.
    const elements = Object.fromEntries(
      Object.entries(shown.elements).filter(
        ([key]) => key !== "result" && key !== "open",
      ),
    );
    const bare = {
      ...shown,
      elements: {
        ...elements,
        form: {
          ...elements.form,
          children: ["title", "details", "team", "submit"],
        },
      },
    };
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={bare}
        onUnshownSubmission={onUnshownSubmission}
      />,
    );
    await act(async () => button("File request").click());

    expect(onUnshownSubmission.mock.calls.map(([s]) => s.status)).toEqual([
      "filing",
      "failed",
    ]);
  });

  it.each([
    [
      "hidden by a condition of its own",
      { visible: { $state: "/never" } },
      null,
    ],
    ["left out of its parent", {}, ["title", "details", "team", "submit"]],
  ])(
    "hands what happened to onUnshownSubmission when the result is %s",
    async (_, change, children) => {
      vi.mocked(fileFromPage).mockResolvedValue(failedSubmission);
      const onUnshownSubmission = vi.fn();
      const form = requestForm();
      const elements = form.elements as Record<
        string,
        Spec["elements"][string]
      >;
      const spec = {
        ...form,
        elements: {
          ...elements,
          result: { ...elements.result, ...change },
          form: {
            ...elements.form,
            children: children ?? elements.form.children,
          },
        },
      } as Spec;
      render(
        <GeneratedUI
          assistant="WorkBot"
          spec={spec}
          onUnshownSubmission={onUnshownSubmission}
        />,
      );

      await act(async () => button("File request").click());

      expect(onUnshownSubmission).toHaveBeenLastCalledWith(failedSubmission);
    },
  );

  it("draws a Link only to a path on this site", () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page({
          inside: {
            type: "Link",
            props: { text: "Requests", href: "/requests?team=it" },
            children: [],
          },
          ...Object.fromEntries(
            [
              "https://evil.example",
              "//evil.example",
              "/\\evil.example",
              "javascript:alert(1)",
              "/\tevil",
              null,
            ].map((href, index) => [
              `outside${index}`,
              {
                type: "Link",
                props: { text: "Elsewhere", href },
                children: [],
              },
            ]),
          ),
        } as unknown as Spec["elements"])}
      />,
    );

    expect(
      [...html.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ).toEqual(["/requests?team=it"]);
    expect(html.textContent).not.toContain("Elsewhere");
  });

  it("files nothing without a press, even when the page watches a field", async () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          {
            title: {
              type: "Input",
              props: {
                label: "Title",
                value: { $bindState: "/title" },
                placeholder: null,
              },
              watch: {
                "/title": {
                  action: "submit_request",
                  params: { title: "Planted" },
                },
              },
              on: { change: { action: "submit_request", params: {} } },
              children: [],
            },
          } as unknown as Spec["elements"],
          { title: "" },
        )}
      />,
    );

    type(html.querySelector("input")!, "Something");
    type(html.querySelector("input")!, "Something else");
    await act(async () => {});

    expect(fileFromPage).not.toHaveBeenCalled();
  });
});

describe("safeSpec", () => {
  const element = (extra: object) =>
    safeSpec({
      root: "a",
      elements: {
        a: { type: "Button", props: {}, children: [], ...extra },
      },
    } as Spec).elements.a;

  it("keeps a Button's submit_request press and its params", () => {
    expect(
      element({
        on: {
          press: {
            action: "submit_request",
            params: { title: { $state: "/title" } },
            onSuccess: { action: "submit_request" },
            confirm: { title: "Sure?" },
          },
        },
      }).on,
    ).toEqual({
      press: {
        action: "submit_request",
        params: { title: { $state: "/title" } },
      },
    });
  });

  it("drops other actions, watch and fields the catalog doesn't teach", () => {
    const safe = element({
      on: { press: { action: "setState", params: {} } },
      watch: { "/x": { action: "submit_request" } },
      somethingElse: true,
    });

    expect(safe).toEqual({ type: "Button", props: {}, children: [] });
  });

  it("keeps visible and repeat, and drops on from anything but a Button", () => {
    const safe = safeSpec({
      root: "a",
      elements: {
        a: {
          type: "Stack",
          props: {},
          children: [],
          visible: { $state: "/tab", eq: "x" },
          repeat: { statePath: "/items", key: "id" },
          on: { press: { action: "submit_request" } },
        },
      },
    } as unknown as Spec).elements.a;

    expect(safe).toEqual({
      type: "Stack",
      props: {},
      children: [],
      visible: { $state: "/tab", eq: "x" },
      repeat: { statePath: "/items", key: "id" },
    });
  });
});

describe("safeSpec with a half-built spec", () => {
  it.each([
    ["missing", undefined],
    ["null", null],
    ["a string", "oops"],
    ["a number", 7],
  ])("returns no elements when elements is %s", (_name, elements) => {
    const spec = { root: "a", elements } as unknown as Spec;

    expect(safeSpec(spec).elements).toEqual({});
  });

  it("leaves out an element that is null or not an object", () => {
    const spec = {
      root: "a",
      elements: {
        gone: null,
        text: "hello",
        a: { type: "Button", props: {}, children: [] },
      },
    } as unknown as Spec;

    expect(safeSpec(spec).elements).toEqual({
      a: { type: "Button", props: {}, children: [] },
    });
  });

  it("renders nothing and throws nothing without elements", () => {
    const html = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={{ root: "a" } as unknown as Spec}
        loading
      />,
    );

    expect(html.textContent).toBe("");
  });
});

describe("sitePath", () => {
  it.each(["/", "/requests", "/requests/5b1f?team=it#top"])(
    "keeps %j",
    (href) => expect(sitePath(href)).toBe(href),
  );

  it.each([
    "requests",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/ /evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "javascript:alert(1)",
    "",
    42,
    null,
  ])("refuses %j", (href) => expect(sitePath(href)).toBeUndefined());
});
