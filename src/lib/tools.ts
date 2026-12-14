// The tools a model can call: each a name, a description that tells the model
// when to call it, an input schema and a function that runs it. The tool loop
// parses the model's input with the schema before any tool runs, so `run`
// gets typed, valid input. A tool that fails throws, and the loop hands the
// error to the model. cli/chat.ts runs this file in Node, outside Next.js, so
// it imports by relative path.

import { z } from "zod";

import { evaluate } from "./calculator.ts";
import { config } from "./config.ts";
import { saveNote } from "./notes.ts";
import { readPage, searchWeb } from "./web.ts";

/** A tool's input: always an object, as the Anthropic API requires. */
export type ToolInput = z.ZodObject;

export type Tool<Input extends ToolInput = ToolInput> = {
  /** What the model calls it: letters, digits, _ and -, up to 64. */
  name: string;
  /** When to call it, not only what it does: the model chooses from this. */
  description: string;
  input: Input;
  // A method, so a list of tools can hold tools with different inputs.
  run(input: z.infer<Input>, context?: ToolContext): Promise<string>;
};

/** What a tool gets besides its input. */
export type ToolContext = {
  /**
   * Fires when the caller no longer wants the result, such as when an agent
   * run's time is up or a chat reply is cancelled: stop the work then.
   */
  signal?: AbortSignal;
};

const toolName = /^[a-zA-Z0-9_-]{1,64}$/;

/** Defines a tool, typing `run`'s input from the schema. */
export function tool<Input extends ToolInput>(
  definition: Tool<Input>,
): Tool<Input> {
  if (!toolName.test(definition.name)) {
    throw new Error(
      `Invalid tool name "${definition.name}". Use letters, digits, _ and -, up to 64.`,
    );
  }
  return definition;
}

export const calculator = tool({
  name: "calculator",
  description:
    "Works out an arithmetic expression with + - * / % ^ and parentheses, such as (12.5 * 4) / 3 or 2^10. Call it for any calculation, however simple, instead of working it out yourself.",
  input: z.object({
    expression: z.string().describe("The expression to work out."),
  }),
  run: async ({ expression }) => String(evaluate(expression)),
});

export const readUrl = tool({
  name: "read_url",
  description:
    "Reads a web page and returns its text. Call it when the user gives you a link, or when you need what a specific page says, such as a search result you want to read in full.",
  input: z.object({
    url: z.string().describe("The page's http or https URL."),
  }),
  run: ({ url }, { signal } = {}) => readPage(url, { signal }),
});

/**
 * The http and https links in a text. Punctuation after a link may end the
 * sentence, as the comma in "read https://example.com/a, then" or the bracket
 * in "(see https://example.com/a)", or belong to the link, as the "!" in
 * https://example.com/search?q=wow!, so a link that ends in it comes twice: as
 * written, then without it. A bracket the link opened itself, as in
 * https://en.wikipedia.org/wiki/Foo_(bar), always stays.
 */
export function linksIn(text: string): string[] {
  return (
    text.match(/https?:\/\/[^\s<>"`。、，；：！？（）「」『』【】]+/g) ?? []
  )
    .filter((link) => link.length <= maxLinkLength)
    .flatMap((link) => {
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
export function limitedReadUrl(allowed: ReadonlySet<string>) {
  return tool({
    ...readUrl,
    description:
      "Reads a web page and returns its text. It reads only links the user wrote in this conversation or that web_search found in it. Call it when the user gives you a link, or for a search result you want to read in full.",
    run: async (input, context) => {
      const link = sameLink(input.url);
      if (link === undefined || !allowed.has(link)) {
        throw new Error(
          "Read only links the user wrote in this conversation or that web_search found in it. Ask the user for the link.",
        );
      }
      return readUrl.run(input, context);
    },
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
 * The tools WorkBot offers a model: web_search only when a Brave Search key
 * is set, the configured one unless another is passed.
 */
export function registeredTools({
  braveSearchApiKey = config.braveSearchApiKey,
}: { braveSearchApiKey?: string | null } = {}): Tool[] {
  const tools: Tool[] = [calculator, readUrl, saveNoteTool];
  if (braveSearchApiKey) tools.push(webSearch(braveSearchApiKey));
  return tools;
}

/** A tool call a model made, once it has run: what the model sees comes from result and failed. */
export type ToolCall = {
  name: string;
  /** The input as the model sent it, before the schema checked it. */
  input: unknown;
  /** The tool's answer, or what went wrong. */
  result: string;
  failed: boolean;
};

/** A tool's input schema as JSON Schema, the format both model APIs take. */
export function toolSchema(tool: Tool): {
  type: "object";
  [key: string]: unknown;
} {
  // The $schema key names the draft: the APIs don't need it.
  const schema: Record<string, unknown> = z.toJSONSchema(tool.input);
  delete schema.$schema;
  return { ...schema, type: "object" };
}

/**
 * Runs the tool the model asked for, by name, after checking its input with
 * the tool's schema. Never throws: an unknown tool, invalid input or a tool
 * that fails comes back as a failed call, so the model sees what went wrong.
 */
export async function runTool(
  tools: readonly Tool[],
  name: string,
  input: unknown,
  context: ToolContext = {},
): Promise<ToolCall> {
  const failed = (result: string): ToolCall => ({
    name,
    input,
    result,
    failed: true,
  });

  const found = tools.find((tool) => tool.name === name);
  if (found === undefined) {
    const names = tools.map((tool) => tool.name).join(", ") || "none";
    return failed(`No tool named "${name}". The tools are: ${names}.`);
  }

  const parsed = found.input.safeParse(input);
  if (!parsed.success) {
    return failed(`Invalid input:\n${z.prettifyError(parsed.error)}`);
  }

  try {
    return {
      name,
      input,
      result: await found.run(parsed.data, context),
      failed: false,
    };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
