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
  run(input: z.infer<Input>): Promise<string>;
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
  run: ({ url }) => readPage(url),
});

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
  run: async ({ content }) => `Saved the note (id ${await saveNote(content)}).`,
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
    run: async ({ query }) =>
      JSON.stringify(await searchWeb(query, { apiKey })),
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
