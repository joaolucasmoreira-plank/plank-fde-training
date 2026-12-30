// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Generator } from "@/components/generator";
import { fileFromPage } from "@/lib/requests/file-from-page";

// The real filing posts to the API; file-from-page.test.ts tests it.
vi.mock("@/lib/requests/file-from-page", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/requests/file-from-page")>()),
  fileFromPage: vi.fn(),
}));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

/** A body that sends each line when the test says so. */
function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (c) => void (controller = c),
  });
  const encoder = new TextEncoder();
  return {
    response: new Response(body, { status: 200 }),
    send: async (...patches: object[]) => {
      await act(async () => {
        controller.enqueue(
          encoder.encode(patches.map((p) => JSON.stringify(p) + "\n").join("")),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    end: async () => {
      await act(async () => {
        controller.close();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    fail: async () => {
      await act(async () => {
        controller.error(new TypeError("network error"));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetch);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Generator assistant="WorkBot" />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  fetch.mockReset();
  vi.mocked(fileFromPage).mockReset();
  vi.unstubAllGlobals();
});

function button(name: string) {
  const found = [...host.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}

function prompt() {
  return host.querySelector("textarea")!;
}

async function press(name: string) {
  await act(async () => button(name).click());
}

/** What the page's last request to /api/generate sent. */
function sent() {
  const [url, init] = fetch.mock.lastCall!;
  return { url, body: JSON.parse(String(init?.body)) };
}

const dashboard = [
  { op: "add", path: "/root", value: "page" },
  {
    op: "add",
    path: "/elements/page",
    value: {
      type: "Page",
      props: { title: "Operations", description: null },
      children: ["total"],
    },
  },
  {
    op: "add",
    path: "/elements/total",
    value: {
      type: "Metric",
      props: {
        label: "Open requests",
        value: { $state: "/open" },
        detail: null,
      },
      children: [],
    },
  },
];

describe("Generator", () => {
  it("opens on the requests dashboard prompt, with 3 examples", () => {
    expect(prompt().value).toMatch(/^A requests dashboard/);
    expect(prompt().maxLength).toBeGreaterThan(0);
    for (const example of [
      "A requests dashboard",
      "A form to log a vendor onboarding request",
      "A timeline of the latest requests",
    ]) {
      expect(button(example)).toBeDefined();
    }
    expect(button("Generate").disabled).toBe(false);
  });

  it("draws the requests dashboard as its patches stream in, counts included", async () => {
    const body = stream();
    fetch.mockResolvedValueOnce(body.response);

    await press("A requests dashboard");

    expect(sent().url).toBe("/api/generate");
    expect(sent().body.prompt).toMatch(/^A requests dashboard/);
    expect(sent().body.context).toBeUndefined();
    expect(button("Generating…").disabled).toBe(true);

    await body.send(dashboard[0], dashboard[1]);
    expect(host.textContent).toContain("Operations");

    await body.send(dashboard[2]);
    expect(host.textContent).toContain("Open requests");

    // The count arrives after the Metric that reads it.
    await body.send({ op: "add", path: "/state/open", value: 7 });
    expect(host.textContent).toContain("Open requests7");

    await body.end();
    expect(button("Generate").disabled).toBe(false);
    expect(button("New page")).toBeDefined();
  });

  it("changes the page on screen, sending it as the previous spec", async () => {
    const first = stream();
    fetch.mockResolvedValueOnce(first.response);
    await press("Generate");
    await first.send(...dashboard);
    await first.end();

    const second = stream();
    fetch.mockResolvedValueOnce(second.response);
    await press("Generate");

    expect(sent().body.context.previousSpec.root).toBe("page");
    expect(sent().body.currentSpec.elements.total.type).toBe("Metric");
  });

  it("says nothing changed when an edit streams no patches", async () => {
    const first = stream();
    fetch.mockResolvedValueOnce(first.response);
    await press("Generate");
    await first.send(...dashboard);
    await first.end();

    const second = stream();
    fetch.mockResolvedValueOnce(second.response);
    await press("Generate");
    await second.end();

    expect(host.textContent).toContain("Nothing changed");
    expect(host.textContent).toContain("Open requests");
  });

  it("says WorkBot couldn't be reached when an edit gets no answer", async () => {
    const first = stream();
    fetch.mockResolvedValueOnce(first.response);
    await press("Generate");
    await first.send(...dashboard);
    await first.end();

    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await press("Generate");

    expect(host.textContent).toContain("WorkBot couldn't be reached");
    expect(host.textContent).not.toContain("cut short");
  });

  it("starts over on New page, and sends a new page next", async () => {
    const first = stream();
    fetch.mockResolvedValueOnce(first.response);
    await press("Generate");
    await first.send(...dashboard);
    await first.end();

    await press("New page");
    expect(host.textContent).not.toContain("Open requests");
    expect(prompt().value).toBe("");

    fetch.mockResolvedValueOnce(stream().response);
    await press("A timeline of the latest requests");

    expect(prompt().value).toMatch(/^A timeline of the latest requests/);
    expect(sent().body.context).toBeUndefined();
  });

  it("says what went wrong when the route refuses", async () => {
    fetch.mockResolvedValueOnce(
      Response.json({ error: "Too many requests" }, { status: 429 }),
    );

    await press("Generate");

    expect(host.textContent).toContain(
      "You've asked for a lot of pages lately",
    );
  });

  it("links to sign-in, inside the live region, when the session ended", async () => {
    fetch.mockResolvedValueOnce(
      Response.json({ error: "Sign in first" }, { status: 401 }),
    );

    await press("Generate");

    const region = host.querySelector("[aria-live]")!;
    expect(region.textContent).toContain("Your session ended");
    const link = region.querySelector("a");
    expect(link?.textContent).toBe("Sign in");
    expect(link?.getAttribute("href")).toBe("/sign-in?next=%2Fdashboards");
  });

  it("shows no sign-in link for another refusal", async () => {
    fetch.mockResolvedValueOnce(
      Response.json({ error: "Too many requests" }, { status: 429 }),
    );

    await press("Generate");

    expect(host.querySelector("[aria-live] a")).toBeNull();
  });

  it("says no page came back, and throws nothing, when a page has a root but no elements", async () => {
    const body = stream();
    fetch.mockResolvedValueOnce(body.response);
    await press("Generate");
    await body.send({ op: "add", path: "/root", value: "page" });

    await body.end();

    expect(host.textContent).toContain("No page came back");
  });

  it("says the page was cut short when the stream breaks", async () => {
    const body = stream();
    fetch.mockResolvedValueOnce(body.response);
    await press("Generate");
    await body.send(...dashboard);

    await body.fail();

    expect(host.textContent).toContain("This page was cut short");
    expect(host.textContent).toContain("Press New page to start over");
    expect(host.textContent).toContain("Open requests");
  });

  it("says no page came back when the stream ends empty", async () => {
    const body = stream();
    fetch.mockResolvedValueOnce(body.response);
    await press("Generate");

    await body.end();

    expect(host.textContent).toContain("No page came back");
  });

  it("files a request from a page that doesn't show it, and links to the request", async () => {
    vi.mocked(fileFromPage).mockResolvedValueOnce({
      status: "filed",
      tone: "success",
      message: "Filed: Onboard Acme",
      link: "/requests/5b1f6a52-8c1e-4d3c-9d1c-2f1c6c4b7a10",
      errors: {},
    });
    const body = stream();
    fetch.mockResolvedValueOnce(body.response);
    await press("Generate");
    await body.send(
      { op: "add", path: "/root", value: "send" },
      {
        op: "add",
        path: "/elements/send",
        value: {
          type: "Button",
          props: { label: "File request", variant: "primary" },
          on: {
            press: {
              action: "submit_request",
              params: { title: "Onboard Acme", team: "finance" },
            },
          },
          children: [],
        },
      },
    );
    await body.end();

    await press("File request");

    expect(fileFromPage).toHaveBeenCalledWith(
      {
        title: "Onboard Acme",
        team: "finance",
      },
      "WorkBot",
    );
    expect(host.textContent).toContain("Filed: Onboard Acme");
    expect(
      host.querySelector(
        'a[href="/requests/5b1f6a52-8c1e-4d3c-9d1c-2f1c6c4b7a10"]',
      )?.textContent,
    ).toBe("Open the request");
  });

  it("shows why a request wasn't filed, when the page doesn't", async () => {
    vi.mocked(fileFromPage).mockResolvedValueOnce({
      status: "failed",
      tone: "danger",
      message: "The request wasn't filed. Give the request a title.",
      link: null,
      errors: { title: "Give the request a title." },
    });
    const body = stream();
    fetch.mockResolvedValueOnce(body.response);
    await press("Generate");
    await body.send(
      { op: "add", path: "/root", value: "send" },
      {
        op: "add",
        path: "/elements/send",
        value: {
          type: "Button",
          props: { label: "File request", variant: "primary" },
          on: { press: { action: "submit_request", params: {} } },
          children: [],
        },
      },
    );
    await body.end();

    await press("File request");

    expect(host.textContent).toContain(
      "The request wasn't filed. Give the request a title.",
    );
    expect(host.querySelector("a")).toBeNull();
  });
});
