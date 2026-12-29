// The tools WorkBot offers a model, and the 2 sets of them: one for
// employees, one for customers. tool.ts says what a tool is. cli/chat.ts runs
// this file in Node, outside Next.js, so it imports by relative path.

import { z } from "zod";

import { evaluate } from "./calculator.ts";
import { config } from "./config.ts";
import {
  customerSections,
  knowledgeTools,
  type KnowledgeToolOptions,
} from "./knowledge-tools.ts";
import { sections } from "./knowledge.ts";
import { saveNote } from "./notes.ts";
import { readKeptPage, sayWhenFetched, type Reader } from "./page-cache.ts";
import { tool, type Tool } from "./tool.ts";
import { searchWeb } from "./web.ts";

export const calculator = tool({
  name: "calculator",
  description:
    "Works out an arithmetic expression with + - * / % ^ and parentheses, such as (12.5 * 4) / 3 or 2^10. Call it for any calculation, however simple, instead of working it out yourself.",
  input: z.object({
    expression: z.string().describe("The expression to work out."),
  }),
  run: async ({ expression }) => String(evaluate(expression)),
});

/** read_url, which uses and keeps the reader's copies when there is one. */
export const readUrlFor = (reader?: Reader) =>
  tool({
    name: "read_url",
    description: `Reads a web page and returns its text. Call it when the user gives you a link, or when you need what a specific page says, such as a search result you want to read in full. ${sayWhenFetched}`,
    input: z.object({
      url: z.string().describe("The page's http or https URL."),
    }),
    run: ({ url }, { signal } = {}) => readKeptPage(url, { signal, reader }),
  });

/** read_url with no known reader: every read fetches the page. */
export const readUrl = readUrlFor();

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

/**
 * read_url that reads only the links in `allowed`, each in sameLink's form.
 * The caller may add to the set while the tool is in use. A page that tells
 * the model to read a URL of its own, with the conversation in its query,
 * can't make it fetch that URL.
 */
export function limitedReadUrl(
  allowed: ReadonlySet<string>,
  reading: Tool = readUrl,
) {
  return tool({
    ...readUrl,
    description: `Reads a web page and returns its text. It reads only links the user wrote in this conversation or that web_search found in it. Call it when the user gives you a link, or for a search result you want to read in full. ${sayWhenFetched}`,
    run: async (input, context) => {
      const link = sameLink(input.url);
      if (link === undefined || !allowed.has(link)) {
        throw new Error(
          "Read only links the user wrote in this conversation or that web_search found in it. Ask the user for the link.",
        );
      }
      return reading.run(input, context);
    },
  });
}

const searchName = "web_search";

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

/**
 * The tools with read_url limited to `allowed` and web_search adding the
 * links it finds to it, the one rule of both chats: the user's own links and
 * search results, never what the model wrote or a page held. The caller adds
 * the user's links with allowLinks.
 */
export function limitLinks(
  tools: readonly Tool[],
  allowed: Set<string>,
): Tool[] {
  return tools.map((definition): Tool => {
    if (definition.name === readUrl.name)
      return limitedReadUrl(allowed, definition);
    if (definition.name !== searchName) return definition;
    return {
      ...definition,
      run: async (input, context) => {
        const results = await definition.run(input, context);
        allowLinks(allowed, searchLinks(results));
        return results;
      },
    };
  });
}

export const saveNoteTool = tool({
  name: "save_note",
  description:
    "Saves a note in WorkBot's database. Call it when the user asks you to remember, note down or keep something for later.",
  input: z.object({
    content: z
      .string()
      .min(1)
      .max(10_000)
      .describe("The note, written so it makes sense on its own later."),
  }),
  run: async ({ content }, { signal } = {}) => {
    // Nobody will read the answer, so don't leave a note behind.
    signal?.throwIfAborted();
    return `Saved the note (id ${await saveNote(content)}).`;
  },
});

/** web_search, with the Brave Search key it calls with. */
export function webSearch(apiKey: string) {
  return tool({
    name: "web_search",
    description:
      "Searches the web and returns the top results, each with a title, URL and snippet. Call it for recent events, or facts you don't know or can't be sure of. Read a result in full with read_url.",
    input: z.object({
      query: z.string().min(1).describe("What to search for."),
    }),
    run: async ({ query }, { signal } = {}) =>
      JSON.stringify(await searchWeb(query, { apiKey, signal })),
  });
}

/**
 * The tools for employees, in the terminal chat: the knowledge tools over
 * every section, the calculator, page reading and notes, and web_search when
 * a Brave Search key is set, the configured one unless another is passed.
 */
export function employeeTools({
  braveSearchApiKey = config.braveSearchApiKey,
  reader,
  ...knowledge
}: {
  braveSearchApiKey?: string | null;
  reader?: Reader;
} & KnowledgeToolOptions = {}): Tool[] {
  const tools: Tool[] = [
    ...knowledgeTools(sections, knowledge),
    calculator,
    readUrlFor(reader),
    saveNoteTool,
  ];
  if (braveSearchApiKey) tools.push(webSearch(braveSearchApiKey));
  return tools;
}

/**
 * The tools for customers, in the web chat: the knowledge tools over the
 * customer sections, the calculator and page reading. No notes, which would
 * write to WorkBot's database, and no web search.
 */
export function customerTools({
  reader,
  ...knowledge
}: { reader?: Reader } & KnowledgeToolOptions = {}): Tool[] {
  return [
    ...knowledgeTools(customerSections, knowledge),
    calculator,
    readUrlFor(reader),
  ];
}
