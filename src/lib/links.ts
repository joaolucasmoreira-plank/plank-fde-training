// The links in a conversation: which ones read_url may read, and which ones a
// reply may show as links. The browser uses it too, so it holds no server code.

import type { UIMessage } from "ai";

/**
 * The http and https links in a text. Punctuation after a link may end the
 * sentence, as the comma in "read https://example.com/a, then" or the bracket
 * in "(see https://example.com/a)", or belong to the link, as the "!" in
 * https://example.com/search?q=wow!, so a link that ends in it comes twice: as
 * written, then without it. A bracket the link opened itself, as in
 * https://en.wikipedia.org/wiki/Foo_(bar), always stays.
 */
export const linksIn = (text: string): string[] => writtenLinks(text).flat();

/** linksIn's links, with the one or two forms of each kept together. */
export function writtenLinks(text: string): string[][] {
  return (
    text.match(/https?:\/\/[^\s<>"`。、，；：！？（）「」『』【】]+/g) ?? []
  )
    .filter((link) => link.length <= maxLinkLength)
    .map((link) => {
      const trimmed = trimEnd(link);
      return trimmed === link ? [link] : [link, trimmed];
    });
}

/** Longer links are left out: servers and browsers seldom take more. */
export const maxLinkLength = 2048;

const sentenceEnd = new Set([".", ",", ";", ":", "!", "?", "'"]);

/** A link without the sentence's punctuation after it, in one pass. */
function trimEnd(link: string): string {
  const count = (char: string) => link.split(char).length - 1;
  const unopened = {
    ")": count(")") - count("("),
    "]": count("]") - count("["),
  };
  let end = link.length;
  for (; end > 0; end--) {
    const last = link[end - 1];
    if (last === ")" || last === "]") {
      // A closing bracket the link didn't open is the sentence's.
      if (unopened[last] <= 0) break;
      unopened[last]--;
    } else if (!sentenceEnd.has(last)) {
      break;
    }
  }
  return link.slice(0, end);
}

/**
 * A link in the one form two links are compared in: the host's case and the
 * fragment don't count, nor the slash after a bare host. The path and query
 * must match as written, since a server may serve /policy and /policy/ as two
 * pages. Undefined for what isn't an http or https URL.
 */
export function sameLink(link: string): string | undefined {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  url.hash = "";
  return url.href;
}

/** The tool whose results' links may be read and shown. */
export const searchName = "web_search";

/** The URLs in web_search's answer, the JSON list of results it returns. */
export function searchLinks(output: unknown): string[] {
  if (typeof output !== "string") return [];
  let results: unknown;
  try {
    results = JSON.parse(output);
  } catch {
    return [];
  }
  if (!Array.isArray(results)) return [];
  return results.flatMap((result: unknown) =>
    typeof result === "object" &&
    result !== null &&
    "url" in result &&
    typeof result.url === "string"
      ? [result.url]
      : [],
  );
}

/** Adds links to `allowed`, each in sameLink's form; what isn't http or https is left out. */
export function allowLinks(allowed: Set<string>, links: string[]): void {
  for (const link of links) {
    const same = sameLink(link);
    if (same !== undefined) allowed.add(same);
  }
}

/** The links the person wrote and those web_search found, as written. */
export function conversationLinks(messages: readonly UIMessage[]): string[] {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) => {
      if (message.role === "user" && part.type === "text") {
        return linksIn(part.text);
      }
      // The browser sends the history, so a signed-in person could forge a
      // search result here. They gain nothing: they could type the link
      // instead. A page can't add a part, only a real web_search call does.
      return part.type === `tool-${searchName}` &&
        part.state === "output-available"
        ? searchLinks(part.output)
        : [];
    }),
  );
}

/** The tickets and comments an earlier write with the same key had left. */
const filedLinks = (messages: readonly UIMessage[]): string[] =>
  messages.flatMap(({ parts }) =>
    parts.flatMap((part) =>
      (part.type === "tool-file_ticket" ||
        part.type === "tool-comment_on_ticket") &&
      part.state === "output-available" &&
      typeof part.output === "string" &&
      // Not a draft, whose text the model wrote.
      part.output.startsWith("Nothing new was sent: ")
        ? linksIn(part.output)
        : [],
    ),
  );

/** The links find_ticket gave, from the first line of its answer. */
const ticketLinks = (messages: readonly UIMessage[]): string[] =>
  messages.flatMap(({ parts }) =>
    parts.flatMap((part) => {
      if (
        part.type !== "tool-find_ticket" ||
        part.state !== "output-available" ||
        typeof part.output !== "string"
      ) {
        return [];
      }
      try {
        const tickets: unknown = JSON.parse(part.output.split("\n")[0]);
        return Array.isArray(tickets)
          ? tickets.flatMap(({ link }) =>
              typeof link === "string" ? [link] : [],
            )
          : [];
      } catch {
        return []; // no ticket matched, so the answer is a sentence
      }
    }),
  );

/**
 * The addresses a reply may link to, besides WorkBot's own pages: the person's
 * own links, search results and tickets. A page or a request's title can talk
 * the model into writing a link that carries what it read, for one click to
 * send: such a link isn't here, so it shows as text.
 */
export function replyLinks(messages: readonly UIMessage[]): string[] {
  const links = [
    ...conversationLinks(messages),
    ...ticketLinks(messages),
    ...filedLinks(messages),
  ];
  return [
    ...new Set(
      links.flatMap((link) =>
        URL.canParse(link)
          ? [new URL(link).href, sameLink(link) ?? []].flat()
          : [],
      ),
    ),
  ];
}
