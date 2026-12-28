import "server-only";

import { z } from "zod";

import {
  type Filing,
  filingOf,
  Key,
  type Write,
  writeOnce,
} from "./filings.ts";
import { withGitHub } from "./github.ts";
import type { Connection } from "./mcp.ts";
import { findTickets, issuePages, lastSync, ticketSource } from "./tickets.ts";
import { tool, type Tool } from "./tool.ts";

// The tools that find, file and comment on the customer's tickets. Only the
// terminal chat has them. Finding reads our copy. Writing goes to GitHub,
// once per key, after `confirm` has shown a person the whole text and they
// said yes: code asks, so the model can't skip it. The terminal chat runs
// this file in Node, so it imports by relative path.

/** Shows a person exactly what would be sent, and answers whether they agree. */
export type Confirm = (preview: string) => Promise<boolean>;

type Call = Connection["call"];

/** What GitHub's 2 write tools answer. */
const Written = z.object({ url: z.url() });

/** What GitHub's `issue_read` answers for an issue's comments. */
const Comments = z.array(
  z.object({ body: z.string().nullish(), html_url: z.url() }),
);

const commentsPerPage = 100;

const lastLine = (text: string) => text.trimEnd().split(/\r?\n/).at(-1);

const key = Key.describe(
  "Names this write, so repeating it never writes twice: 1 to 64 letters, digits, dots, hyphens or underscores. Use the key or reference the person gave, exactly, such as REQ-88. If they gave none, make a short one from the request, such as printer-jam-station-2.",
);
const dryRun = z
  .boolean()
  .default(false)
  .describe("True to only get the text that would be sent, and send nothing.");

// Characters a terminal doesn't show, such as zero-width spaces and tag
// characters: with one, a person would agree to text they can't see. Line
// breaks and tabs may stay, and so may the 2 that join and color emoji, where
// an emoji needs them.
const hidden =
  /(?![\n\t])\p{Cc}|[\p{Cs}\u2028\u2029]|(?!(?<=\p{Emoji})\ufe0f|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d(?=\p{Extended_Pictographic}))[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const visible = z
  .string()
  .trim()
  .min(1)
  .refine((text) => !hidden.test(text), {
    error: "Leave out the invisible characters.",
  });
const body = visible.max(10_000);

/** The 3 ticket tools, or none when no ticketing system is connected. */
export function ticketTools(confirm: Confirm): Tool[] {
  const source = ticketSource();
  if (!source) return [];
  const [owner, repo] = source.split("/");

  /** Runs one write, from the preview to what the model is told. */
  async function run(
    write: Write & { ticket?: number },
    preview: string,
    isDryRun: boolean,
    steps: {
      /** Runs before the key is taken: what it throws doesn't use the key up. */
      check?: (call: Call) => Promise<unknown>;
      look: (
        call: Call,
        earlier: Parameters<Parameters<typeof writeOnce>[1]["look"]>[0],
      ) => Promise<Filing | undefined>;
      send: (call: Call) => Promise<Filing>;
    },
  ): Promise<string> {
    if (isDryRun) return `A dry run: nothing was sent.\n\n${preview}`;
    const did = write.kind === "ticket" ? "filed" : "commented on";
    const before = ({ ticket, link }: Filing) =>
      `Nothing new was sent: the key ${write.key} had already ${did} ticket #${ticket}, ${link}`;

    const earlier = await filingOf(write);
    if (earlier) return before(earlier);
    if (!(await confirm(preview))) {
      return `The person didn't say yes, so nothing was sent, and the key ${write.key} is still free. Don't try again unless they ask.`;
    }
    const { filing, isNew } = await withGitHub(
      async ({ call }) => {
        await steps.check?.(call);
        return writeOnce(write, {
          look: (unknown) => steps.look(call, unknown),
          send: () => steps.send(call),
        });
      },
      { write: true },
    );
    if (!isNew) return before(filing);
    return `Done: ${did} ticket #${filing.ticket}, ${filing.link}`;
  }

  return [
    tool({
      name: "find_ticket",
      description:
        "Searches the company's tickets, which live in GitHub, and returns the most recently changed matches with their number, title, state and link. Call it when the person asks about a ticket, and before file_ticket, to see whether the problem is already filed. It searches WorkBot's copy, which may be an hour old or more, and says how old it is.",
      input: z.object({
        words: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Words the ticket must all have in its title or text. Fewer words find more.",
          ),
      }),
      run: async ({ words }) => {
        const [found, pulledAt] = await Promise.all([
          findTickets(source, words),
          lastSync(source),
        ]);
        const age = pulledAt
          ? `The copy is ${minutesSince(pulledAt)} old.`
          : "The copy was never fully pulled from GitHub, so a ticket may be missing.";
        if (found.length === 0) return `No ticket has all those words. ${age}`;
        // Never the text: whoever wrote it could be talking to the model.
        const tickets = found.map(({ number, title, state, link }) => ({
          number,
          title,
          state,
          link,
        }));
        return `${JSON.stringify(tickets)}\n${age}`;
      },
    }),

    tool({
      name: "file_ticket",
      description:
        "Files a new ticket in the company's ticketing system, GitHub. Call it only when the person asks for a ticket, after find_ticket. The person sees the whole text and must say yes before it's sent, so don't ask them first. The same key never files twice: it returns the first ticket.",
      input: z.object({
        key,
        title: visible
          .max(200)
          .regex(/^[^\r\n]*$/, { error: "Use one line." })
          .describe("The problem in one line."),
        body: body.describe(
          "What happened, where and what is needed, from what the person said. Don't sign it: WorkBot adds a last line with the key.",
        ),
        dry_run: dryRun,
      }),
      run: async ({ key, title, body, dry_run }) => {
        const signature = `Filed by WorkBot (${key}).`;
        const text = `${body}\n\n${signature}`;
        return run(
          { source, kind: "ticket", key },
          `New ticket in ${source}, with the key ${key}\nTitle: ${title}\n\n${text}`,
          dry_run,
          {
            look: async (call, { since }) => {
              for await (const page of issuePages(call, source, since)) {
                const found = page.find(
                  (issue) => lastLine(issue.body) === signature,
                );
                if (found) return { ticket: found.number, link: found.link };
              }
            },
            send: async (call) => {
              const answer = await call("issue_write", {
                method: "create",
                owner,
                repo,
                title,
                body: text,
              });
              const { url } = Written.parse(JSON.parse(answer));
              const ticket = z.coerce
                .number()
                .int()
                .positive()
                .parse(url.split("/").at(-1));
              return { ticket, link: url };
            },
          },
        );
      },
    }),

    tool({
      name: "comment_on_ticket",
      description:
        "Adds a comment to a ticket that exists. Call it only when the person asks for a comment, with the ticket's number from them or from find_ticket. The person sees the whole text and must say yes before it's sent, so don't ask them first. The same key never comments twice: it returns the first comment.",
      input: z.object({
        key,
        ticket: z.int().positive().describe("The ticket's number."),
        body: body.describe(
          "The comment. Don't sign it: WorkBot adds a last line with the key.",
        ),
        dry_run: dryRun,
      }),
      run: async ({ key, ticket, body, dry_run }) => {
        const signature = `Commented by WorkBot (${key}).`;
        const text = `${body}\n\n${signature}`;
        const read = (call: Call, args: Record<string, unknown>) =>
          call("issue_read", { owner, repo, ...args });
        return run(
          { source, kind: "comment", key, ticket },
          `New comment on ticket #${ticket} in ${source}, with the key ${key}\n\n${text}`,
          dry_run,
          {
            check: (call) =>
              read(call, { method: "get", issue_number: ticket }),
            look: async (call, earlier) => {
              const on = earlier.ticket ?? ticket;
              for (let page = 1; ; page++) {
                const answer = await read(call, {
                  method: "get_comments",
                  issue_number: on,
                  page,
                  perPage: commentsPerPage,
                });
                const comments = Comments.parse(JSON.parse(answer));
                const found = comments.find(
                  (comment) => lastLine(comment.body ?? "") === signature,
                );
                if (found) return { ticket: on, link: found.html_url };
                if (comments.length < commentsPerPage) return undefined;
              }
            },
            send: async (call) => {
              const answer = await call("add_issue_comment", {
                owner,
                repo,
                issue_number: ticket,
                body: text,
              });
              return {
                ticket,
                link: Written.parse(JSON.parse(answer)).url,
              };
            },
          },
        );
      },
    }),
  ];
}

function minutesSince(time: string): string {
  const minutes = Math.max(
    0,
    Math.round((Date.now() - Date.parse(time)) / 60_000),
  );
  if (minutes < 120) return `${minutes} minutes`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} hours`;
  return `${Math.round(minutes / 60 / 24)} days`;
}
