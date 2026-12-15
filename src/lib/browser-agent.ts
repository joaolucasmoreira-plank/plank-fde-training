// A browser an agent can drive, for systems with no API and no clean HTML:
// 9 actions a model can take from screenshots, run on the Google Chrome
// installed on this machine through playwright-core. It runs only locally,
// from the terminal and its agents, never in the deployed app.
//
// Pages are untrusted: text on one can tell the model to go to an address on
// this machine or the private network, and the next screenshot would show
// whatever is there. So every request the browser makes, from a goto, a
// click, a redirect, an embedded image, a popup or a WebSocket, passes
// bounds(start) or is blocked, twice: a route on the browser context, not on
// one page, refuses it before it leaves Chrome, and boundsProxy, which Chrome
// sends all its traffic through, loopback included, checks each redirect hop
// the route never sees and connects only to addresses it checked. Service
// workers, which could answer requests out of the route's sight, are
// blocked, and WebRTC may use only the proxy.

import { chromium, type Browser as Chrome, type Page } from "playwright-core";

import {
  bounds,
  boundsProxy,
  OutOfBoundsError,
  refusedHeader,
  type BoundsOptions,
} from "./bounds.ts";

export { bounds, OutOfBoundsError };

/** The screen the browser renders, and every screenshot's size. */
export const viewport = { width: 1024, height: 768 };

/** How long a goto may take before it fails. */
export const navigationTimeoutMs = 30_000;

/** The longest wait() an agent may ask for. */
export const maxWaitMs = 30_000;

/** What an agent can do with a browser. */
export interface Browser {
  /** Goes to an address; fails, naming it, when bounds refuse it. */
  goto(url: string): Promise<void>;
  /** The page as a PNG, at the viewport's size. */
  screenshot(): Promise<Buffer>;
  /** Clicks at a point on the screen, in pixels from the top left. */
  click(x: number, y: number): Promise<void>;
  /** Types text into whatever has the focus. */
  type(text: string): Promise<void>;
  /** Presses a key, such as Enter, Tab or Control+A. */
  press(key: string): Promise<void>;
  /** Scrolls by pixels, right and down. */
  scroll(dx: number, dy: number): Promise<void>;
  /** Waits, in milliseconds, up to maxWaitMs. */
  wait(ms: number): Promise<void>;
  /** The address of the page the browser shows. */
  url(): string;
  /** Closes the browser. */
  close(): Promise<void>;
}

export type ChromeOptions = BoundsOptions & {
  /** The Chrome to drive: the installed Google Chrome by default. */
  channel?: string;
};

/**
 * Opens the installed Chrome headless at 1,024 by 768 and goes to `start`.
 * Every request of the browser passes bounds(start) or is blocked, service
 * workers are blocked, and dialogs are dismissed as they appear, since an
 * open one would block every later action. A popup becomes the page the
 * browser acts on, until it closes.
 */
export async function chromeBrowser(
  start: string,
  options: ChromeOptions = {},
): Promise<Browser> {
  const check = bounds(start, options);
  const proxy = await boundsProxy(start, check, options);
  let chrome: Chrome;
  try {
    chrome = await chromium.launch({
      channel: options.channel ?? "chrome",
      headless: true,
      // Chrome skips a proxy for loopback addresses unless told not to.
      proxy: { server: proxy.url, bypass: "<-loopback>" },
      args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
  } catch (error) {
    await proxy.close();
    throw error;
  }
  try {
    const context = await chrome.newContext({
      viewport,
      serviceWorkers: "block",
      acceptDownloads: false,
    });

    // The last page load the route refused, so a goto that fails because of
    // it says which address it was.
    let refusedLoad: OutOfBoundsError | undefined;

    await context.route("**/*", async (route, request) => {
      try {
        await check(request.url());
      } catch (error) {
        // Only the current page's own load, not an iframe's or a popup's, is
        // what a goto waits on. A popup's first load has no frame yet.
        if (request.isNavigationRequest()) {
          let frame;
          try {
            frame = request.frame();
          } catch {
            frame = undefined;
          }
          if (frame !== undefined && frame === page?.mainFrame()) {
            refusedLoad = error as OutOfBoundsError;
          }
        }
        await route.abort("blockedbyclient").catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });
    await context.routeWebSocket(
      () => true,
      async (socket) => {
        try {
          await check(socket.url());
        } catch {
          await socket.close({ code: 1008, reason: "Out of bounds" });
          return;
        }
        socket.connectToServer();
      },
    );

    let page: Page | undefined;
    const adopted = new WeakSet<Page>();
    const adopt = (next: Page) => {
      page = next;
      if (adopted.has(next)) return;
      adopted.add(next);
      next.setDefaultNavigationTimeout(navigationTimeoutMs);
      next.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
      next.on("close", () => {
        if (page === next) page = context.pages().at(-1);
      });
    };
    context.on("page", adopt);
    adopt(await context.newPage());

    const current = (): Page => {
      if (page === undefined || page.isClosed()) {
        throw new Error("The browser has no open page.");
      }
      return page;
    };

    const browser: Browser = {
      async goto(url) {
        await check(url);
        refusedLoad = undefined;
        const proxied = proxy.refusals();
        // A redirect out of bounds is refused by the proxy, the route never
        // seeing it: the load ends on the proxy's 403, or fails on a tunnel.
        const fromProxy = () =>
          proxy.refusals() > proxied ? proxy.refused.at(-1) : undefined;
        let response;
        try {
          response = await current().goto(url);
        } catch (error) {
          const tunnel = /ERR_TUNNEL_CONNECTION_FAILED/.test(
            (error as Error).message,
          );
          throw refusedLoad ?? (tunnel ? fromProxy() : undefined) ?? error;
        }
        if (response?.headers()[refusedHeader] !== undefined) {
          const refusal = fromProxy();
          if (refusal !== undefined) throw refusal;
        }
      },
      async screenshot() {
        return current().screenshot({ type: "png" });
      },
      async click(x, y) {
        await current().mouse.click(x, y);
      },
      async type(text) {
        await current().keyboard.type(text);
      },
      async press(key) {
        await current().keyboard.press(key);
      },
      async scroll(dx, dy) {
        await current().mouse.wheel(dx, dy);
      },
      async wait(ms) {
        if (!Number.isFinite(ms) || ms < 0 || ms > maxWaitMs) {
          throw new Error(
            `wait takes 0 to ${maxWaitMs} milliseconds, not ${ms}.`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, ms));
      },
      url() {
        return current().url();
      },
      async close() {
        try {
          await chrome.close();
        } finally {
          await proxy.close();
        }
      },
    };

    await browser.goto(start);
    return browser;
  } catch (error) {
    await chrome.close().catch(() => {});
    await proxy.close();
    throw error;
  }
}
