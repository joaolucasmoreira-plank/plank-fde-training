// WorkBot's chat in the terminal: a conversation with a model that keeps its
// history, with slash commands to switch models, change the system prompt,
// research or investigate a question, draft a reply through the reply
// pipeline's agents and see the cost.
//
//   pnpm chat [--provider anthropic|qwen] [--model <id>] [--effort low|medium|high]
//             [--temperature <0-2>] [--max-tokens <n>] [--as <email>]
//
// qwen runs on this machine through Ollama: AGENTS.md says how to set it up.
//
// --as names the admin whose GitHub token files and comments.
//
// The chat script loads .env.local, when it exists, with Node's
// --env-file-if-exists, and runs with the react-server condition so
// src/lib/config.ts's `server-only` import loads its empty build.

import { createInterface } from "node:readline";
import { styleText } from "node:util";

import { reasonOf } from "../src/lib/db.ts";
import { adminEmails } from "../src/lib/people.ts";
import { anthropic, qwen } from "../src/lib/providers.ts";
import { Session } from "../src/lib/session.ts";
import { ticketTools } from "../src/lib/ticket-tools.ts";
import { readingTools, saveNoteTool } from "../src/lib/tools.ts";
import type { ToolCall } from "../src/lib/tool.ts";
import { withTrace } from "../src/lib/tracing.ts";
import {
  confirmSend,
  describeCall,
  FlagError,
  logLine,
  parseFlags,
  printable,
  replyLine,
  runCommand,
  runPipelineReply,
  runInvestigation,
  runResearch,
  stopNote,
  traceLine,
  type Providers,
} from "./commands.ts";

const providers: Providers = { anthropic: anthropic(), qwen: qwen() };

let flags;
try {
  flags = parseFlags(process.argv.slice(2), providers);
} catch (error) {
  if (!(error instanceof FlagError)) throw error;
  console.error(error.message);
  process.exit(1);
}
if (flags.as) {
  const admins = await adminEmails().catch((error: unknown) => {
    console.error(reasonOf(error));
    process.exit(1);
  });
  if (!admins.includes(flags.as)) {
    console.error(`--as must be an admin on the list. ${flags.as} isn't one.`);
    process.exit(1);
  }
}

// Who every model call here is charged to.
const terminal = { person: "terminal" };
// Whose copies of web pages it reads.
const reader = { person: terminal.person };

const session = new Session({
  provider: providers[flags.provider],
  model: flags.model,
  effort: flags.effort,
  temperature: flags.temperature,
  maxTokens: flags.maxTokens,
  tools: [
    ...readingTools({ reader }),
    saveNoteTool,
    ...ticketTools(confirm, flags.as),
  ],
  // Whoever runs this has the database's password.
  level: "admin",
});

console.log(
  `WorkBot chat on ${session.model.id} (${session.provider.name}). Type /help for commands.`,
);

const input = createInterface({ input: process.stdin, output: process.stdout });
// Without a listener, Ctrl+C would only pause the input. It stops the chat
// at once, even halfway through a reply.
input.on("SIGINT", () => {
  console.log(`\n${runCommand("/cost", session, providers).output}`);
  process.exit(130);
});
// Piped text can end, closing the input, while lines it sent still wait in
// the loop below. Those still run, without a prompt.
let open = true;
input.on("close", () => (open = false));
const prompt = () => open && input.prompt();

input.setPrompt("\nyou> ");
prompt();

for await (const line of input) {
  const text = line.trim();
  if (text === "") {
    prompt();
    continue;
  }

  if (text.startsWith("/")) {
    const result = runCommand(text, session, providers);
    if (result.research !== undefined) {
      await research(result.research);
    } else if (result.investigate !== undefined) {
      await investigation(result.investigate);
    } else if (result.reply !== undefined) {
      await reply(result.reply);
    } else {
      console.log(result.output);
      if (result.exit) process.exit(0);
    }
    prompt();
    continue;
  }

  process.stdout.write("\nworkbot> ");
  try {
    // Whether the cursor sits at the start of a line, so each tool call gets
    // a line of its own.
    let lineStart = false;
    const { stop } = await withTrace(terminal, () =>
      session.send(text, {
        text: (piece) => {
          // A page can have the model write escape sequences, which could
          // hide what confirm shows.
          process.stdout.write(printable(piece, { keepLines: true }));
          lineStart = piece.endsWith("\n");
        },
        tool: (call) => {
          process.stdout.write(toolLine(call, lineStart));
          lineStart = true;
        },
      }),
    );
    process.stdout.write("\n");
    if (stop !== "done") console.log(dim(stopNote(stop)));
  } catch (error) {
    // The turn left the conversation as it was, so the chat can go on.
    console.error(`\nError: ${(error as Error).message}`);
  }
  prompt();
}

// The input ended (Ctrl+D, or the end of piped text).
console.log(runCommand("/cost", session, providers).output);
// A saved note leaves a database connection open, which would keep Node
// running after the input ended.
process.exit(0);

// Runs /research: each step dimmed on a line of its own, then the answer
// streamed. The chat goes on whether it succeeds or fails.
async function research(question: string): Promise<void> {
  let answering = false;
  process.stdout.write("\n");
  try {
    const { stop } = await withTrace(terminal, () =>
      runResearch(question, session, {
        step: (message) => console.log(dim(printable(message))),
        text: (piece) => {
          if (!answering) process.stdout.write("\nworkbot> ");
          answering = true;
          // The answer and its sources can quote a web page.
          process.stdout.write(printable(piece, { keepLines: true }));
        },
      }),
    );
    process.stdout.write("\n");
    if (stop !== "done") console.log(dim(stopNote(stop)));
  } catch (error) {
    console.error(`\nError: ${printable((error as Error).message)}`);
  }
}

// Runs /investigate: its words, tool calls and finish dimmed as they happen,
// then the report with its findings, and what it cost. It may browse a site
// the question names in the installed Chrome, loaded only when it does. The chat goes on
// whether it succeeds or fails.
async function investigation(question: string): Promise<void> {
  process.stdout.write("\n");
  try {
    const result = await withTrace(terminal, () =>
      runInvestigation(
        question,
        session,
        (entry) =>
          console.log(dim(printable(logLine(entry), { keepLines: true }))),
        {
          reader,
          browser: async (start) =>
            (await import("../src/lib/browser-agent.ts")).chromeBrowser(start),
        },
      ),
    );
    // The report and findings can quote a web page.
    console.log(`\nworkbot> ${printable(result.text, { keepLines: true })}`);
    console.log(dim(`$${result.usage.dollars.toFixed(4)}`));
  } catch (error) {
    console.error(`\nError: ${printable((error as Error).message)}`);
  }
}

// Runs /reply: each handoff and tool call dimmed as it happens, then the
// reply, how it ended and its cost. The chat goes on whether it succeeds or
// fails.
async function reply(question: string): Promise<void> {
  process.stdout.write("\n");
  try {
    const result = await runPipelineReply(question, session, (entry) =>
      console.log(dim(traceLine(entry))),
    );
    console.log(`\nworkbot> ${printable(result.text, { keepLines: true })}`);
    console.log(dim(replyLine(result)));
  } catch (error) {
    console.error(`\nError: ${printable((error as Error).message)}`);
  }
}

// What the ticket tools call before they send. A person can see the text and
// answer only when both ends are a terminal that is still open.
function confirm(preview: string): Promise<boolean> {
  const { stdin, stdout } = process;
  return confirmSend(
    preview,
    stdin.isTTY && stdout.isTTY && open ? input : null,
  );
}

function dim(text: string): string {
  // Plain text when the output isn't a terminal, such as a pipe or a file.
  return styleText("dim", text, { stream: process.stdout });
}

// A tool call as the chat shows it: dimmed, on a line of its own.
function toolLine(call: ToolCall, lineStart: boolean): string {
  return `${lineStart ? "" : "\n"}${dim(describeCall(call))}\n`;
}
