// The tools WorkBot offers a model. readingTools has every one that only
// reads: toolsFor in tool.ts picks those a level may use. tool.ts says what a
// tool is. cli/chat.ts runs
// this file in Node, outside Next.js, so it imports by relative path.

import { z } from "zod";

import { evaluate } from "./calculator.ts";
import { config } from "./config.ts";
import {
  knowledgeTools,
  type KnowledgeToolOptions,
} from "./knowledge-tools.ts";
import { allowLinks, sameLink, searchLinks, searchName } from "./links.ts";
import { saveNote } from "./notes.ts";
import { readKeptPage, sayWhenFetched, type Reader } from "./page-cache.ts";
import { findContact, findRequest, findTicket } from "./ticket-tools.ts";
import { tool, type Tool } from "./tool.ts";
import { searchWeb } from "./web.ts";

export const calculator = tool({
  name: "calculator",
  level: "public",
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
    level: "public",
    description: `Reads a web page and returns its text. Call it when the user gives you a link, or when you need what a specific page says, such as a search result you want to read in full. ${sayWhenFetched}`,
    input: z.object({
      url: z.string().describe("The page's http or https URL."),
    }),
    run: ({ url }, { signal } = {}) => readKeptPage(url, { signal, reader }),
  });

/** read_url with no known reader: every read fetches the page. */
export const readUrl = readUrlFor();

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
  level: "agent",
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
    name: searchName,
    level: "viewer",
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
 * Every tool that only reads, whatever its level: the knowledge base, the
 * calculator, web pages, requests, tickets and contacts, and web_search when a
 * Brave Search key is set, the configured one unless another is passed. The
 * web chat gets these and no others, so it never writes.
 */
export function readingTools({
  braveSearchApiKey = config.braveSearchApiKey,
  reader,
  ...knowledge
}: {
  braveSearchApiKey?: string | null;
  reader?: Reader;
} & KnowledgeToolOptions = {}): Tool[] {
  return [
    ...knowledgeTools(knowledge),
    calculator,
    readUrlFor(reader),
    findRequest,
    findTicket,
    findContact,
    ...(braveSearchApiKey ? [webSearch(braveSearchApiKey)] : []),
  ];
}
