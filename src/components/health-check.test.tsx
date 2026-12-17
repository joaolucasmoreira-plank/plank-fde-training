// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HealthCheck } from "@/components/health-check";

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn<typeof fetch>();

const answer = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

const button = () => container.querySelector('a[href="/api/health"]')!;
const dialog = () => document.querySelector('[role="dialog"]');
const result = () =>
  document.querySelector('[role="dialog"] [role="status"]')?.textContent;

/** Clicks the button and lets the answer arrive. */
async function open() {
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => {
    button().dispatchEvent(click);
  });
  return click;
}

async function close() {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<HealthCheck />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("HealthCheck", () => {
  it("is a link to the JSON without JavaScript", () => {
    const markup = renderToStaticMarkup(<HealthCheck />);

    expect(markup).toMatch(/<a href="\/api\/health"[^>]*>Health check<\/a>/);
  });

  it("opens a dialog on the page instead of following the link", async () => {
    fetchMock.mockReturnValue(answer({ status: "ok", database: "ok" }));

    const click = await open();

    expect(click.defaultPrevented).toBe(true);
    expect(dialog()?.textContent).toContain("Health check");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/health",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it.each(["metaKey", "ctrlKey", "shiftKey", "altKey"])(
    "follows the link on a click with %s, for a new tab or window",
    async (key) => {
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        [key]: true,
      });
      await act(async () => {
        button().dispatchEvent(click);
      });

      expect(click.defaultPrevented).toBe(false);
      expect(dialog()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("keeps one status region and updates it when the answer arrives", async () => {
    let reply!: (response: Response) => void;
    fetchMock.mockReturnValue(new Promise((resolve) => (reply = resolve)));
    await open();
    const status = document.querySelector('[role="dialog"] [role="status"]');

    await act(async () =>
      reply(Response.json({ status: "ok", database: "ok" })),
    );

    expect(
      document.querySelectorAll('[role="dialog"] [role="status"]'),
    ).toHaveLength(1);
    expect(document.querySelector('[role="dialog"] [role="status"]')).toBe(
      status,
    );
    expect(status?.textContent).toBe("ServerOKDatabaseOK");
  });

  it("says it's checking while it waits", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));

    await open();

    expect(result()).toBe("Checking…");
  });

  it("shows the server and database OK, without a commit for a visitor", async () => {
    fetchMock.mockReturnValue(answer({ status: "ok", database: "ok" }));

    await open();

    expect(result()).toBe("ServerOKDatabaseOK");
  });

  it("shows the commit to a signed-in person", async () => {
    fetchMock.mockReturnValue(
      answer({ status: "ok", commit: "6f1230a", database: "ok" }),
    );

    await open();

    expect(result()).toBe("ServerOKDatabaseOKCommit6f1230a");
  });

  it("shows the database unreachable on a 503", async () => {
    fetchMock.mockReturnValue(
      answer({ status: "error", database: "unreachable" }, 503),
    );

    await open();

    expect(result()).toBe("ServerOKDatabaseUnreachable");
  });

  it.each([
    ["no answer", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["an answer off the schema", () => answer({ status: "ok", db: "fine" })],
    ["a 503 that says ok", () => answer({ status: "ok", database: "ok" }, 503)],
    ["another status", () => answer({ error: "nope" }, 500)],
    [
      "a page that isn't JSON",
      () => Promise.resolve(new Response("<html>", { status: 200 })),
    ],
  ])("says it couldn't check on %s", async (_, reply) => {
    fetchMock.mockImplementation(reply);

    await open();

    expect(result()).toBe("Couldn't check the server. Try again in a moment.");
    expect(dialog()?.textContent).not.toContain("nope");
  });

  it("closes on Escape and checks again when opened again", async () => {
    fetchMock.mockReturnValueOnce(answer({ status: "ok", database: "ok" }));
    await open();
    await close();
    expect(dialog()).toBeNull();

    fetchMock.mockReturnValueOnce(
      answer({ status: "error", database: "unreachable" }, 503),
    );
    await open();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result()).toBe("ServerOKDatabaseUnreachable");
  });
});
