// Where a browser driven by an agent may go. bounds(start) is the rule:
// the start site, or a public address by read_url's rule. boundsProxy is the
// HTTP proxy Chrome sends every request through, which applies the rule to
// what the browser's own routing can't see, such as each hop of a redirect,
// and connects only to the address it checked, so a name whose DNS answer
// changes after the check (DNS rebinding) can't reach an internal address.

import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type ServerResponse,
} from "node:http";
import {
  connect,
  isIP,
  type AddressInfo,
  type LookupFunction,
  type Socket,
} from "node:net";

import {
  checkUrl,
  guardedLookup,
  isInternalAddress,
  InternalAddressError,
  systemResolve,
  type Resolve,
} from "./web.ts";

/** How long bounds trusts a name's DNS answer before looking it up again. */
const lookupTtlMs = 60_000;

/** How many names' answers bounds keeps before it drops the stale ones. */
const lookupCacheSize = 256;

/** Thrown for a request bounds refuse; the message names the address. */
export class OutOfBoundsError extends Error {
  constructor(url: string, reason: string) {
    super(`${url} is out of bounds: ${reason}`);
    this.name = "OutOfBoundsError";
  }
}

/** Resolves when a request may go to `url`, and throws OutOfBoundsError when not. */
export type Bounds = (url: string) => Promise<void>;

export type BoundsOptions = {
  /** The DNS resolver names are checked with; the system's by default. */
  resolve?: Resolve;
};

/**
 * The check every request of a run passes: the start site (its scheme, host
 * and port), even when it's private, since whoever runs the agent chooses
 * it, never a page; or a public http or https address by read_url's rule,
 * where the name, its IP literal and every address its name resolves to must
 * be public.
 */
export function bounds(start: string, options: BoundsOptions = {}): Bounds {
  const resolve = options.resolve ?? systemResolve;
  const home = new URL(start);
  if (home.protocol !== "http:" && home.protocol !== "https:") {
    throw new Error(`The start site must be http or https, not ${start}`);
  }
  const lookups = new Map<string, { at: number; check: Promise<void> }>();

  const checkName = (hostname: string): Promise<void> => {
    const cached = lookups.get(hostname);
    if (cached !== undefined && Date.now() - cached.at < lookupTtlMs) {
      return cached.check;
    }
    const check = resolve(hostname).then((addresses) => {
      const internal = addresses.find(({ address }) =>
        isInternalAddress(address),
      );
      if (internal !== undefined) {
        throw new InternalAddressError(`${hostname} (${internal.address})`);
      }
      if (addresses.length === 0)
        throw new Error(`${hostname} has no address.`);
    });
    // A failed lookup isn't kept, so the next request tries again.
    check.catch(() => lookups.delete(hostname));
    if (lookups.size >= lookupCacheSize) {
      for (const [name, { at }] of lookups) {
        if (Date.now() - at >= lookupTtlMs) lookups.delete(name);
      }
    }
    lookups.set(hostname, { at: Date.now(), check });
    return check;
  };

  return async (address) => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new OutOfBoundsError(address, "it isn't an address.");
    }
    // A WebSocket goes where its http twin would.
    if (url.protocol === "ws:") url.protocol = "http:";
    else if (url.protocol === "wss:") url.protocol = "https:";
    if (url.origin === home.origin) return;
    try {
      checkUrl(url);
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (isIP(host) === 0) {
        await checkName(host);
      }
    } catch (error) {
      throw new OutOfBoundsError(address, (error as Error).message);
    }
  };
}

/** The header on the proxy's own answer to a request it refused. */
export const refusedHeader = "x-workbot-out-of-bounds";

/** How long a proxied connection may sit idle before it's closed. */
export const proxyIdleMs = 60_000;

/** How many refusals the proxy keeps, the latest ones. */
const refusalsKept = 100;

// Headers about one connection, never forwarded to the next.
const hopHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "upgrade",
]);

/** A flat [name, value, ...] list without the hop-by-hop headers. */
function forwardHeaders(raw: string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    if (!hopHeaders.has(raw[i].toLowerCase())) kept.push(raw[i], raw[i + 1]);
  }
  return kept;
}

/** The proxy's own answer to a request it refused: a 403 naming the address. */
function answerRefused(response: ServerResponse, refusal: OutOfBoundsError) {
  response.writeHead(403, {
    "Content-Type": "text/plain; charset=utf-8",
    [refusedHeader]: "1",
  });
  response.end(refusal.message);
}

/** A running bounds proxy. */
export type BoundsProxy = {
  /** The address to give Chrome as its proxy, such as http://127.0.0.1:52345. */
  url: string;
  /** The latest requests the proxy refused, up to 100, oldest first. */
  refused: OutOfBoundsError[];
  /** How many requests the proxy has refused in all. */
  refusals(): number;
  close(): Promise<void>;
};

/**
 * An HTTP proxy on 127.0.0.1 that passes on only what `check` allows: plain
 * http requests by their address, and CONNECT tunnels (https and WebSockets)
 * by host and port. A refused request gets a 403 that names the address and
 * carries refusedHeader, a refused tunnel a bare 403. It connects to every
 * name only on an address it has checked: the start site's name on the
 * addresses it had when the proxy started, private ones included, and every
 * other name through guardedLookup.
 */
export async function boundsProxy(
  start: string,
  check: Bounds,
  options: BoundsOptions = {},
): Promise<BoundsProxy> {
  const home = new URL(start);
  const homePort = home.port || (home.protocol === "https:" ? "443" : "80");
  const homeIsHttp = home.protocol === "http:";
  const resolve = options.resolve ?? systemResolve;
  const guarded = guardedLookup(resolve);
  const homeLookup = await pinnedLookup(home.hostname, resolve);
  const refused: OutOfBoundsError[] = [];
  let refusals = 0;
  const sockets = new Set<Socket>();

  const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, "");
  // A plain request is the start site's only when the start is plain http;
  // a tunnel carries its own scheme, so its host and port decide.
  const isHome = (hostname: string, port: string) =>
    hostname === home.hostname && port === homePort;
  const lookupFor = (hostname: string, port: string) =>
    isHome(hostname, port) ? homeLookup : guarded;
  const refuse = (address: string, error: unknown): OutOfBoundsError => {
    const refusal =
      error instanceof OutOfBoundsError
        ? error
        : new OutOfBoundsError(address, (error as Error).message);
    refused.push(refusal);
    if (refused.length > refusalsKept) refused.shift();
    refusals += 1;
    return refusal;
  };
  const track = (socket: Socket) => {
    if (sockets.has(socket)) return;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  };

  const server = createServer((request, response) => {
    void (async () => {
      const address = request.url ?? "";
      let target: URL;
      try {
        target = new URL(address);
        if (target.protocol !== "http:") {
          throw new Error(`only http goes through the proxy unencrypted.`);
        }
        await check(target.href);
      } catch (error) {
        // An answer, not a closed connection, which Chrome would retry and
        // then load an error page over whatever the agent does next.
        answerRefused(response, refuse(address, error));
        return;
      }
      if (response.destroyed) return;
      const port = target.port || "80";
      const toHome = homeIsHttp && isHome(target.hostname, port);
      const upstream = httpRequest({
        host: bare(target.hostname),
        port,
        method: request.method,
        path: target.pathname + target.search,
        headers: forwardHeaders(
          request.rawHeaders,
        ) as unknown as IncomingHttpHeaders,
        lookup: toHome ? homeLookup : guarded,
        // A connection of its own, so close() can end it.
        agent: false,
        timeout: proxyIdleMs,
      });
      upstream.on("socket", track);
      upstream.on("response", (answer) => {
        answer.on("error", () => response.destroy());
        answer.on("aborted", () => response.destroy());
        response.writeHead(
          answer.statusCode ?? 502,
          answer.statusMessage,
          forwardHeaders(answer.rawHeaders),
        );
        answer.pipe(response);
      });
      upstream.on("timeout", () => upstream.destroy());
      upstream.on("error", (error) => {
        // The name's answer turned internal after the check: refused the
        // same way, while nothing of the answer has been sent.
        if (error instanceof InternalAddressError && !response.headersSent) {
          answerRefused(response, refuse(address, error));
          return;
        }
        response.destroy();
      });
      // The browser gave up on it, so the site's side closes too.
      response.on("close", () => upstream.destroy());
      request.pipe(upstream);
    })().catch(() => response.destroy());
  });

  server.on("connection", track);
  server.on("connect", (request, client: Socket, head: Buffer) => {
    void (async () => {
      const address = request.url ?? "";
      let target: URL;
      let port: string;
      try {
        target = new URL(`https://${address}`);
        port = target.port || "443";
        // The start site may be plain http on a port a tunnel asks for.
        await check(isHome(target.hostname, port) ? home.href : target.href);
      } catch (error) {
        refuse(address, error);
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      // Chrome may have closed the tunnel while the check ran.
      if (client.destroyed) return;
      const upstream = connect({
        host: bare(target.hostname),
        port: Number(port),
        lookup: lookupFor(target.hostname, port),
      });
      track(upstream);
      upstream.setTimeout(proxyIdleMs, () => upstream.destroy());
      client.setTimeout(proxyIdleMs, () => client.destroy());
      upstream.on("connect", () => {
        connected = true;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      let connected = false;
      upstream.on("error", (error) => {
        if (error instanceof InternalAddressError && !connected) {
          refuse(address, error);
          client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
          return;
        }
        client.destroy();
      });
      client.on("close", () => upstream.destroy());
      // Before the tunnel opened, the error handler answers the client.
      upstream.on("close", () => {
        if (connected) client.destroy();
      });
    })().catch(() => client.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    refused,
    refusals: () => refusals,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
        server.closeAllConnections();
      }),
  };
}

/**
 * A dns.lookup that answers `hostname` with the addresses it had when this
 * was made, so a start site's name keeps pointing where it did when the run
 * began. An IP literal needs no lookup.
 */
async function pinnedLookup(
  hostname: string,
  resolve: Resolve,
): Promise<LookupFunction | undefined> {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0) return undefined;
  const addresses = await resolve(bare);
  if (addresses.length === 0) throw new Error(`${hostname} has no address.`);
  return (name, options, callback) => {
    const usable = addresses.filter(
      ({ family }) => !options.family || family === options.family,
    );
    process.nextTick(() => {
      if (usable.length === 0) {
        callback(
          Object.assign(new Error(`${name} has no address.`), {
            code: "ENOTFOUND",
          }),
          "",
          0,
        );
      } else if (options.all) callback(null, usable);
      else callback(null, usable[0].address, usable[0].family);
    });
  };
}
