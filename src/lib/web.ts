// The web for the read_url and web_search tools and the scraper: fetch a page
// or read it as plain text, and search with Brave Search. Each takes `fetch`
// so tests never use the network.
//
// A model chooses the URLs read_url reads, so the reader refuses every
// internal address: names such as localhost, IP literals in private ranges,
// and hostnames whose DNS answer holds one. The DNS check runs inside the
// connection, on the address it connects to, so an answer that changes
// between a check and the connection (DNS rebinding) can't get past it.

import dns from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

import { Agent, fetch as undiciFetch } from "undici";

/** How long a page or a search may take. */
export const timeoutMs = 10_000;

/** The most bytes of a page read_url downloads. */
export const maxPageBytes = 512 * 1024;

/** The most characters of a page's text handed to the model. */
export const maxPageChars = 8_000;

/** How many redirects read_url follows before giving up. */
export const maxRedirects = 5;

/** How many results a search returns. */
export const searchResultCount = 5;

/** Resolves a hostname to every address it has, as dns.lookup does with `all`. */
export type Resolve = (hostname: string) => Promise<dns.LookupAddress[]>;

export type WebOptions = {
  /**
   * For tests only: a fetch that replaces the guarded one, so only the URL
   * checks run, not the check of the address each connection opens to.
   */
  fetch?: typeof fetch;
  /** The DNS resolver the default fetch connects through. */
  resolve?: Resolve;
  /** Stops the request early, such as when an agent run's time is up. */
  signal?: AbortSignal;
};

/** The request's own timeout, and the caller's signal when there is one. */
function requestSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
}

// Loopback, private, shared, link-local, unspecified, documentation,
// benchmarking, multicast and reserved ranges. BlockList also matches
// IPv4-mapped IPv6 (::ffff:127.0.0.1) against the IPv4 ranges. The IPv6
// ranges that can carry an IPv4 address inside them (IPv4-compatible,
// IPv4-translated, NAT64, 6to4, Teredo) are refused whole.
const internalAddresses = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  internalAddresses.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  internalAddresses.addSubnet(network, prefix, "ipv6");
}

/** Thrown when a URL, or a redirect, leads to an internal address. */
export class InternalAddressError extends Error {
  constructor(what: string) {
    super(`${what} is an internal address, which can't be read.`);
    this.name = "InternalAddressError";
  }
}

/** Whether an IP address is in one of the internal ranges. */
export function isInternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return internalAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Throws unless the URL is http or https and its host is neither an internal
 * name nor an internal IP literal. Hostnames are checked again, on their DNS
 * answer, when the connection opens.
 */
export function checkUrl(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `Only http and https URLs can be read, not ${url.protocol}`,
    );
  }
  // The URL parser already turned 2130706433 or 0x7f.1 into 127.0.0.1.
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    isInternalAddress(host)
  ) {
    throw new InternalAddressError(host);
  }
}

/**
 * A dns.lookup for the connection: resolves every address of the hostname
 * and refuses them all when any is internal, so the socket can only connect
 * to a public one.
 */
export function guardedLookup(resolve: Resolve): LookupFunction {
  return (hostname, options, callback) => {
    void (async () => {
      let usable: dns.LookupAddress[];
      try {
        const addresses = await resolve(hostname);
        const internal = addresses.find(({ address }) =>
          isInternalAddress(address),
        );
        if (internal !== undefined) {
          throw new InternalAddressError(`${hostname} (${internal.address})`);
        }
        usable = addresses.filter(
          ({ family }) => !options.family || family === options.family,
        );
        if (usable.length === 0) {
          throw Object.assign(new Error(`${hostname} has no address.`), {
            code: "ENOTFOUND",
          });
        }
      } catch (error) {
        // Outside the promise, so an error thrown by the callback isn't
        // caught here and reported twice.
        process.nextTick(() => callback(error as NodeJS.ErrnoException, "", 0));
        return;
      }
      process.nextTick(() => {
        if (options.all) callback(null, usable);
        else callback(null, usable[0].address, usable[0].family);
      });
    })();
  };
}

/** The system resolver: every address dns.lookup finds for a name. */
export const systemResolve: Resolve = (hostname) =>
  dns.promises.lookup(hostname, { all: true });

/** An undici Agent whose connections only reach addresses guardedLookup allows. */
function guardedAgent(resolve: Resolve): Agent {
  return new Agent({ connect: { lookup: guardedLookup(resolve) } });
}

let systemAgent: Agent | undefined;

/** undici's fetch through a guarded Agent. */
function guardedFetch(dispatcher: Agent): typeof fetch {
  return (async (input: URL, init: RequestInit) => {
    try {
      return await undiciFetch(input, {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher,
      });
    } catch (error) {
      // fetch wraps a refused lookup in "fetch failed": say why instead.
      const cause = (error as { cause?: unknown }).cause;
      throw cause instanceof InternalAddressError ? cause : error;
    }
  }) as unknown as typeof fetch;
}

/** Reads a stream's first `limit` bytes, then stops downloading the rest. */
async function readCapped(
  body: ReadableStream<Uint8Array>,
  limit: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      chunks.push(value.subarray(0, limit - size));
      size = limit;
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    size += value.length;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, truncated };
}

/** Decodes bytes in the Content-Type's charset, or UTF-8 when unknown. */
function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  // The typographic marks pages write as entities, so a value reads as the
  // page shows it: Stuart’s, not Stuart&rsquo;s.
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  bull: "\u2022",
  middot: "\u00b7",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  deg: "\u00b0",
  // Arrows, as a pager writes its next and previous links: Next &raquo;.
  laquo: "\u00ab",
  raquo: "\u00bb",
  lsaquo: "\u2039",
  rsaquo: "\u203a",
  larr: "\u2190",
  rarr: "\u2192",
  euro: "\u20ac",
  // HTML 4's Latin-1 set, \u00a1 to \u00ff in order (nbsp, above, stays a
  // plain space). Case counts for these: Eacute is É and eacute is é.
  ...Object.fromEntries(
    `iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg
    macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo
    frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig
    Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve
    Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN
    szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute
    ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde
    ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml`
      .split(/\s+/)
      .map((name, i) => [name, String.fromCharCode(0xa1 + i)]),
  ),
};

/** Decodes HTML character references, named and numeric. */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi,
    (match, entity: string) => {
      if (entity[0] === "#") {
        const code =
          entity[1] === "x" || entity[1] === "X"
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        // Half a character (a surrogate) can't be shown: U+FFFD stands in.
        if (code >= 0xd800 && code <= 0xdfff) return "\ufffd";
        return code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      const name = Object.hasOwn(entities, entity)
        ? entity
        : entity.toLowerCase();
      return Object.hasOwn(entities, name) ? entities[name]! : match;
    },
  );
}

/**
 * Where the tag opened just before `from` ends: its first `>` outside a
 * quoted attribute value, or -1 when it never ends. Only a quote right after
 * `=` opens a value, so an apostrophe in stray text can't swallow the page.
 */
export function tagEnd(html: string, from: number): number {
  let j = from;
  while (j < html.length) {
    const char = html[j];
    if (char === ">") return j;
    if (char === "=") {
      let k = j + 1;
      while (k < html.length && /\s/.test(html[k])) k++;
      if (html[k] === '"' || html[k] === "'") {
        const quoteEnd = html.indexOf(html[k], k + 1);
        if (quoteEnd === -1) return -1;
        j = quoteEnd + 1;
        continue;
      }
      j = k;
      continue;
    }
    j++;
  }
  return -1;
}

// Tags whose content is never text a reader sees.
export const hiddenTags = new Set(["script", "style", "noscript", "template"]);

// Tags that end a line of text.
const lineBreakTags = new Set(["br", "p", "div", "li", "tr"]);

/**
 * An HTML page's readable text: no comments, scripts, styles or tags, and
 * tidy spaces. A single pass with indexOf, never a backtracking regex, so a
 * hostile page full of unclosed `<script` or `<!--` takes linear time. Text
 * after a tag, comment or hidden element that never closes is dropped.
 */
export function htmlToText(html: string): string {
  // ASCII only, so every offset in `lower` is the same in `html`: Unicode
  // lowercasing can change a string's length (İ becomes two characters).
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const parts: string[] = [];
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf("<", i);
    if (open === -1) {
      parts.push(html.slice(i));
      break;
    }
    parts.push(html.slice(i, open));

    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      if (close === -1) break;
      parts.push(" ");
      i = close + 3;
      continue;
    }

    // A < that doesn't start a tag, as in "5 < 6", is text.
    if (!/[a-zA-Z/!?]/.test(html[open + 1] ?? "")) {
      parts.push("<");
      i = open + 1;
      continue;
    }

    const close = tagEnd(html, open + 1);
    if (close === -1) break;
    const name = /^\/?([a-z][a-z0-9]*)/.exec(lower.slice(open + 1, close))?.[1];
    i = close + 1;

    if (name !== undefined && hiddenTags.has(name) && lower[open + 1] !== "/") {
      const end = lower.indexOf(`</${name}`, i);
      if (end === -1) break;
      const endClose = tagEnd(html, end + 1);
      if (endClose === -1) break;
      parts.push(" ");
      i = endClose + 1;
      continue;
    }
    const isBreak =
      name !== undefined &&
      (lineBreakTags.has(name) || /^h[1-6]$/.test(name)) &&
      (name === "br" || lower[open + 1] === "/");
    parts.push(isBreak ? "\n" : " ");
  }
  return decodeEntities(parts.join(""))
    .replace(/[ \t\f\v\r\u00a0]+/g, " ")
    .replace(/ *\n\s*/g, "\n")
    .trim();
}

/**
 * Who is asking, sent with every page WorkBot fetches, so a site can tell
 * its requests apart and knows where to find out more.
 */
export const userAgent = "WorkBot/1.0 (+https://plank-fde-training.vercel.app)";

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

/** A page as fetchPage downloaded it. */
export type FetchedPage = {
  /** The page's body, decoded: HTML, or plain text when `isHtml` is false. */
  html: string;
  /** The address the page was finally read from, after any redirects. */
  url: string;
  isHtml: boolean;
  /** Whether the body was over `maxPageBytes` and cut there. */
  truncated: boolean;
};

/**
 * Downloads an http or https page, HTML or text, and returns its body with
 * the address it was finally read from. Follows up to `maxRedirects`
 * redirects, checking each one, and reads at most `maxPageBytes`. Throws for
 * any other URL, an internal address, a failed request, or content that isn't
 * text.
 */
export async function fetchPage(
  url: string,
  options: WebOptions = {},
): Promise<FetchedPage> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new Error(`"${url}" is not a URL.`);
  }
  if (options.fetch !== undefined) {
    return download(current, options.fetch, options.signal);
  }
  if (options.resolve === undefined) {
    systemAgent ??= guardedAgent(systemResolve);
    return download(current, guardedFetch(systemAgent), options.signal);
  }
  const agent = guardedAgent(options.resolve);
  try {
    return await download(current, guardedFetch(agent), options.signal);
  } finally {
    await agent.close();
  }
}

/**
 * Reads an http or https page and returns its text: HTML as plain text, other
 * text as it is, cut to `maxPageChars`. Throws as fetchPage does.
 */
export async function readPage(
  url: string,
  options: WebOptions = {},
): Promise<string> {
  const page = await fetchPage(url, options);
  let text = page.isHtml ? htmlToText(page.html) : page.html.trim();
  let cut = page.truncated;
  if (text.length > maxPageChars) {
    text = text.slice(0, maxPageChars);
    // Never end on half an emoji.
    if (!text.isWellFormed()) text = text.slice(0, -1);
    cut = true;
  }
  return cut ? `${text}\n\n[The page was cut short.]` : text;
}

/**
 * Fetches the page, following and checking redirects, and reads its body,
 * all within one `timeoutMs`, or until the caller's signal fires.
 */
async function download(
  start: URL,
  fetcher: typeof fetch,
  stop: AbortSignal | undefined,
): Promise<FetchedPage> {
  const signal = requestSignal(stop);
  let current = start;
  let response: Response;
  for (let hops = 0; ; hops++) {
    checkUrl(current);
    response = await fetcher(current, {
      signal,
      headers: {
        Accept: "text/html, text/plain;q=0.9, */*;q=0.1",
        "User-Agent": userAgent,
      },
      redirect: "manual",
    });
    const location = response.headers.get("location");
    if (!redirectStatuses.has(response.status) || location === null) break;
    await response.body?.cancel();
    if (hops === maxRedirects) {
      throw new Error(
        `The page made too many redirects (over ${maxRedirects}).`,
      );
    }
    try {
      current = new URL(location, current);
    } catch {
      throw new Error(
        `The page redirected to "${location}", which is not a URL.`,
      );
    }
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`The page answered ${response.status}.`);
  }

  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  const isHtml = type.includes("html");
  if (!isHtml && !type.startsWith("text/")) {
    await response.body?.cancel();
    throw new Error(
      `The page is ${type || "of an unknown type"}, not HTML or text.`,
    );
  }
  const url = current.href;
  if (response.body === null)
    return { html: "", url, isHtml, truncated: false };

  const { bytes, truncated } = await readCapped(response.body, maxPageBytes);
  return { html: decode(bytes, type), url, isHtml, truncated };
}

/** One search result. */
export type SearchResult = { title: string; url: string; snippet: string };

export type SearchOptions = WebOptions & { apiKey: string };

type BraveResponse = {
  web?: {
    results?: { title?: string; url?: string; description?: string }[];
  };
};

/** Searches the web with Brave Search and returns the top results. */
export async function searchWeb(
  query: string,
  options: SearchOptions,
): Promise<SearchResult[]> {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(searchResultCount));

  const response = await (options.fetch ?? fetch)(url, {
    signal: requestSignal(options.signal),
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": options.apiKey,
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    // Never the key: only the status.
    throw new Error(`Brave Search answered ${response.status}.`);
  }

  const data = (await response.json()) as BraveResponse;
  return (data.web?.results ?? [])
    .slice(0, searchResultCount)
    .map((result) => ({
      title: htmlToText(result.title ?? ""),
      url: result.url ?? "",
      snippet: htmlToText(result.description ?? ""),
    }));
}
