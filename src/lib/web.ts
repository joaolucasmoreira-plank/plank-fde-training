// The web for the read_url and web_search tools: read a page as plain text,
// and search with Brave Search. Both take `fetch` so tests never use the
// network.

/** How long a page or a search may take. */
export const timeoutMs = 10_000;

/** The most bytes of a page read_url downloads. */
export const maxPageBytes = 1_000_000;

/** The most characters of a page's text handed to the model. */
export const maxPageChars = 20_000;

/** How many results a search returns. */
export const searchResultCount = 5;

export type WebOptions = { fetch?: typeof fetch };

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
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (match, entity: string) => {
      if (entity[0] === "#") {
        const code =
          entity[1] === "x" || entity[1] === "X"
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        return code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return entities[entity.toLowerCase()] ?? match;
    },
  );
}

/**
 * Where the tag opened just before `from` ends: its first `>` outside a
 * quoted attribute value, or -1 when it never ends. Only a quote right after
 * `=` opens a value, so an apostrophe in stray text can't swallow the page.
 */
function tagEnd(html: string, from: number): number {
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
const hiddenTags = new Set(["script", "style", "noscript", "template"]);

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
 * Reads an http or https page and returns its text: HTML as plain text, other
 * text as it is. Throws for any other URL, a failed request, or content that
 * isn't text.
 */
export async function readPage(
  url: string,
  options: WebOptions = {},
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`"${url}" is not a URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Only http and https URLs can be read, not ${parsed.protocol}`,
    );
  }

  const response = await (options.fetch ?? fetch)(parsed, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "text/html, text/plain;q=0.9, */*;q=0.1" },
  });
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
  if (response.body === null) return "";

  const { bytes, truncated } = await readCapped(response.body, maxPageBytes);
  const raw = decode(bytes, type);
  let text = isHtml ? htmlToText(raw) : raw.trim();
  let cut = truncated;
  if (text.length > maxPageChars) {
    text = text.slice(0, maxPageChars);
    cut = true;
  }
  return cut ? `${text}\n\n[The page was cut short.]` : text;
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
    signal: AbortSignal.timeout(timeoutMs),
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
