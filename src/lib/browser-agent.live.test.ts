// Drives the real Google Chrome: run with `pnpm test:live`, never `pnpm
// test`. Skipped when Chrome isn't installed. Two servers run on 127.0.0.1:
// the start site, and a secret one on another port that stands for anything
// on this machine. Every way a page could reach the secret server is tried,
// and the test fails if a single request arrives there.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { chromeBrowser, OutOfBoundsError, viewport } from "./browser-agent";

const hasChrome = await chromium
  .launch({ channel: "chrome", headless: true })
  .then(
    (chrome) => chrome.close().then(() => true),
    () => false,
  );

let start = "";
let secret = "";
const secretHits: string[] = [];
const startHits: string[] = [];
const servers: Server[] = [];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// A link or button filling the top left corner, so click(50, 50) hits it.
const corner =
  "position:absolute;left:0;top:0;width:300px;height:200px;display:block";

const pages: Record<string, () => string> = {
  "/": () => "<h1>Portal</h1>",
  "/landing": () => "<h1>Landing</h1>",
  "/image": () => `<img src="${secret}/image.png">`,
  "/link": () => `<a style="${corner}" href="${secret}/link">Secret</a>`,
  "/popup": () =>
    `<a style="${corner}" target="_blank" href="${secret}/popup">Secret</a>`,
  "/popup-allowed": () =>
    `<a style="${corner}" target="_blank" href="/landing">Landing</a>`,
  "/socket": () =>
    `<script>new WebSocket("${secret.replace("http", "ws")}/socket")</script>`,
  // Registers a worker, then reports whether the browser kept it.
  "/worker": () =>
    `<script>navigator.serviceWorker.register("/worker.js")
      .then(() => navigator.serviceWorker.getRegistration())
      .then((registration) => { location.hash = registration ? "registered" : "none"; },
        () => { location.hash = "refused"; })</script>`,
  "/alert": () =>
    `<script>alert("Stop")</script><a style="${corner}" href="/landing">Next</a>`,
};

beforeAll(async () => {
  if (!hasChrome) return;
  const secretServer = createServer((request, response) => {
    secretHits.push(request.url ?? "");
    response.end("secret");
  });
  secretServer.on("upgrade", (request, socket) => {
    secretHits.push(`upgrade ${request.url}`);
    socket.destroy();
  });
  secret = await listen(secretServer);
  start = await listen(
    createServer((request, response) => {
      const path = request.url ?? "/";
      startHits.push(path);
      if (path === "/redirect") {
        response.writeHead(302, { Location: `${secret}/redirect` }).end();
        return;
      }
      if (path === "/worker.js") {
        response.writeHead(200, { "Content-Type": "text/javascript" });
        response.end("");
        return;
      }
      const page = Object.hasOwn(pages, path) ? pages[path] : undefined;
      response.writeHead(page ? 200 : 404, { "Content-Type": "text/html" });
      response.end(page ? page() : "Not found");
    }),
  );
});

afterAll(() => {
  for (const server of servers) server.close();
});

describe.skipIf(!hasChrome)("chromeBrowser on the installed Chrome", () => {
  it("refuses a goto to 127.0.0.1, naming it, and nothing reaches the secret server", async () => {
    const browser = await chromeBrowser(`${start}/`);
    try {
      await expect(browser.goto("http://127.0.0.1/")).rejects.toThrow(
        "http://127.0.0.1/ is out of bounds: 127.0.0.1 is an internal address",
      );
      const error = await browser.goto(`${secret}/goto`).catch((e) => e);
      expect(error).toBeInstanceOf(OutOfBoundsError);
      expect(error.message).toContain(`${secret}/goto is out of bounds`);
      console.log(`goto: ${error.message}`);
      expect(browser.url()).toBe(`${start}/`);
    } finally {
      await browser.close();
    }
    expect(secretHits).toEqual([]);
  });

  it("blocks an image, a link, a redirect, a popup and a WebSocket to the secret server", async () => {
    const browser = await chromeBrowser(`${start}/`);
    // Each way in, with what reached the secret server after it.
    const reached: Record<string, string[]> = {};
    let redirect: unknown;
    const attempt = async (name: string, act: () => Promise<void>) => {
      const before = secretHits.length;
      await act();
      await browser.wait(500);
      reached[name] = secretHits.slice(before);
    };
    try {
      await attempt("image", () => browser.goto(`${start}/image`));
      await attempt("link", async () => {
        await browser.goto(`${start}/link`);
        await browser.click(50, 50);
      });
      await attempt("redirect", async () => {
        redirect = await browser.goto(`${start}/redirect`).catch((e) => e);
      });
      await attempt("popup", async () => {
        await browser.goto(`${start}/popup`);
        await browser.click(50, 50);
      });
      await attempt("WebSocket", () => browser.goto(`${start}/socket`));
    } finally {
      await browser.close();
    }
    expect(reached).toEqual({
      image: [],
      link: [],
      redirect: [],
      popup: [],
      WebSocket: [],
    });
    expect(startHits).toContain("/redirect");
    expect(redirect).toBeInstanceOf(OutOfBoundsError);
    expect((redirect as Error).message).toContain(
      `${secret}/redirect is out of bounds`,
    );
  });

  it("acts on a popup the page opens", async () => {
    const browser = await chromeBrowser(`${start}/popup-allowed`);
    try {
      await browser.click(50, 50);
      await browser.wait(500);
      expect(browser.url()).toBe(`${start}/landing`);
    } finally {
      await browser.close();
    }
  });

  it("renders 1,024 by 768, blocks service workers and dismisses an alert", async () => {
    const browser = await chromeBrowser(`${start}/`);
    try {
      const png = await browser.screenshot();
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect({
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20),
      }).toEqual(viewport);

      await browser.goto(`${start}/worker`);
      await browser.wait(500);
      expect(browser.url()).toMatch(/#(none|refused)$/);
      expect(startHits).not.toContain("/worker.js");

      await browser.goto(`${start}/alert`);
      await browser.click(50, 50);
      await browser.wait(500);
      expect(browser.url()).toBe(`${start}/landing`);
    } finally {
      await browser.close();
    }
  });
});
