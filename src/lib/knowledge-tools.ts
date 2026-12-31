// The tools that explore the knowledge base the way a person would: find
// searches it, ls browses it, cat opens a document or one of its sections,
// and grep looks for exact words. They work over `<section>/<slug>` paths,
// with `#anchor` for a section of a document. Anyone may call them, and the
// caller's level decides the sections: from viewer up, every one, as at
// /knowledge; below it, the public ones. A path outside them gets the same
// answer as a path that doesn't exist, so a tool never shows what else there
// is. find searches the index in the database; ls, cat and grep read the
// files, cut into the same chunks, so find's anchors open with cat. Node runs
// the agents and the terminal chat outside Next.js, so this file imports by
// relative path.

import { z } from "zod";

import { customer } from "./customer.ts";
import { reasonOf } from "./db.ts";
import { voyageEmbedder, type Embedder } from "./embeddings.ts";
import {
  anchorOf,
  chunksOf,
  find,
  grep,
  loadKnowledge,
  MAX_PATTERN,
  MAX_QUESTION,
  pathOf,
  sections,
  type KnowledgeDocument,
  type Section,
} from "./knowledge.ts";

export { anchorOf };

import { reaches, tool, type Tool, type ToolLevel } from "./tool.ts";

/** The sections anyone may read: the rest need a viewer. */
export const publicSections: readonly Section[] = customer.publicSections;

const sectionsFor = (level?: ToolLevel): readonly Section[] =>
  reaches(level, "viewer") ? sections : publicSections;

/**
 * The most characters of a document cat returns whole; a longer one comes as
 * its list of sections. The longest document in content/knowledge today is
 * about 1,600 characters, so 6,000 (about 1,500 tokens) leaves room for
 * documents several times that, and still keeps one cat from filling a
 * model's context, which it pays for again on every later step.
 */
export const MAX_CAT_CHARACTERS = 6000;

/** What the knowledge tools tell their caller, and what they search with. */
export type KnowledgeToolOptions = {
  /** Hears the slug of each document a find returns. */
  onFound?: (slug: string) => void;
  /** Hears the slug of each document cat reads, whole or in part. */
  onRead?: (slug: string) => void;
  /**
   * What find embeds a question with: voyage-3.5 when VOYAGE_API_KEY is set,
   * unless another, or undefined to match words, is passed.
   */
  embedder?: Embedder;
};

/** A path as the model wrote it: `/policies/refunds.md#Heading` works too. */
function parsePath(input: string): { path: string; anchor?: string } {
  const [rawPath, ...rest] = input.trim().split("#");
  const path = rawPath
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.md$/, "");
  const anchor = rest.join("#").trim();
  return anchor === "" ? { path } : { path, anchor: anchorOf(anchor) };
}

const notFound = (path: string) =>
  new Error(
    `There is no document at "${path}". Call ls to see what there is, or find to search.`,
  );

/** What a caller sees of the knowledge base: only their level's sections. */
function knowledgeView(level?: ToolLevel) {
  const allowed = sectionsFor(level);
  const documents = () =>
    loadKnowledge().filter((document) => allowed.includes(document.section));
  return {
    allowed,
    documents,
    /** The document at a path, or the not-found error. */
    documentAt(path: string): KnowledgeDocument {
      const document = documents().find((d) => pathOf(d) === path);
      if (document === undefined) throw notFound(path);
      return document;
    },
  };
}

/** find, ls, cat and grep over the sections the caller's level may read. */
export function knowledgeTools({
  onFound,
  onRead,
  ...options
}: KnowledgeToolOptions = {}): Tool[] {
  const embedder = "embedder" in options ? options.embedder : voyageEmbedder();

  const findTool = tool({
    name: "find",
    level: "public",
    description:
      "Searches the knowledge base for what answers a question, and returns the 10 best passages, best first, one per line: score, path#anchor, and the document's title and heading. Call it first, for any question the company's documents might answer, then cat the paths that look right: find shows where an answer is, not the answer.",
    input: z.object({
      query: z
        .string()
        .trim()
        .min(1)
        .max(MAX_QUESTION)
        .describe("The question, in plain words."),
    }),
    run: async ({ query }, { level } = {}) => {
      let found: Awaited<ReturnType<typeof find>>;
      try {
        found = await find(query, embedder, [...sectionsFor(level)]);
      } catch (error) {
        // Postgres and its driver name hosts and tables: the log gets the
        // reason, on one line, and the model and the person a fixed message.
        console.error(`find failed: ${reasonOf(error).replace(/\s+/g, " ")}`);
        throw new Error("Search isn't available right now. Try ls or grep.");
      }
      const { mode, reason, hits } = found;
      if (hits.length === 0) {
        return "Nothing in the knowledge base matches. Try other words, or call ls to browse it.";
      }
      for (const { slug } of hits) onFound?.(slug);
      const lines = hits.map(
        (hit) =>
          `${mode === "vector" ? hit.score.toFixed(3) : String(hit.score)}  ${hit.path}#${anchorOf(hit.heading)}  (${hit.title}: ${hit.heading ?? "Introduction"})`,
      );
      // The reason speaks to whoever runs the index (counts over every
      // section, a command to run): the model, and a customer reading the
      // tool card, get only what it means for these results.
      return reason === undefined
        ? lines.join("\n")
        : `${lines.join("\n")}\n\n(This search matched words, not meanings.)`;
    },
  });

  const lsTool = tool({
    name: "ls",
    level: "public",
    description:
      'Lists the knowledge base: with no path, its sections; with a section, such as "faq", its documents with their summaries; with a document, such as "faq/expense-claims", its headings as path#anchor. Call it to browse when you don\'t know what to search for, or to see a document\'s parts before you cat one.',
    input: z.object({
      path: z
        .string()
        .max(200)
        .default("")
        .describe("A section, a document, or nothing for the top."),
    }),
    run: async (input, { level } = {}) => {
      const { path } = parsePath(input.path);
      const view = knowledgeView(level);
      const { allowed } = view;
      const documents = view.documents();
      if (path === "") {
        return allowed
          .map((section) => {
            const count = documents.filter((d) => d.section === section).length;
            return `${section}/  ${count} document${count === 1 ? "" : "s"}`;
          })
          .join("\n");
      }
      if ((allowed as readonly string[]).includes(path)) {
        return documents
          .filter((d) => d.section === path)
          .sort((a, b) => a.slug.localeCompare(b.slug))
          .map((d) => `${pathOf(d)}  ${d.title}: ${d.summary}`)
          .join("\n");
      }
      const document = view.documentAt(path);
      return [
        `${pathOf(document)}  ${document.title}`,
        ...chunksOf(document).map(
          (chunk) =>
            `${chunk.path}#${anchorOf(chunk.heading)}  ${chunk.heading ?? "Introduction"}`,
        ),
      ].join("\n");
    },
  });

  const catTool = tool({
    name: "cat",
    level: "public",
    description:
      'Reads a document in full, by its path ("policies/customer-refunds"), or one of its sections, by path#anchor as find and ls give it. Call it before you rely on what a document says: find and grep show only where it is.',
    input: z.object({
      path: z
        .string()
        .min(1)
        .max(300)
        .describe("A document's path, with #anchor for one section."),
    }),
    run: async (input, { level } = {}) => {
      const { path, anchor } = parsePath(input.path);
      const document = knowledgeView(level).documentAt(path);
      if (anchor === undefined) {
        // Never cut a document in the middle: a list of its sections is
        // not a read, so onRead stays silent and nothing can cite it.
        if (document.body.trim().length > MAX_CAT_CHARACTERS) {
          return [
            `# ${document.title}`,
            `Path: ${path}`,
            `This document is too long to return whole (${document.body.trim().length} characters). Its sections:`,
            ...chunksOf(document).map(
              (chunk) =>
                `${chunk.path}#${anchorOf(chunk.heading)}  ${chunk.heading ?? "Introduction"}`,
            ),
            "To read it, cat one of these sections by its path#anchor.",
          ].join("\n");
        }
        onRead?.(document.slug);
        return `# ${document.title}\nPath: ${path}\nOwner: ${document.owner}. Updated ${document.updated}.\n\n${document.body.trim()}`;
      }
      const chunks = chunksOf(document);
      const chunk = chunks.find((c) => anchorOf(c.heading) === anchor);
      if (chunk === undefined) {
        const anchors = chunks.map((c) => `#${anchorOf(c.heading)}`);
        throw new Error(
          `There is no #${anchor} in ${path}. Its anchors are: ${anchors.join(", ")}.`,
        );
      }
      onRead?.(document.slug);
      return `# ${document.title}: ${chunk.heading ?? "Introduction"}\nPath: ${path}#${anchor}\nOwner: ${document.owner}. Updated ${document.updated}.\n\n${chunk.text}`;
    },
  });

  const grepTool = tool({
    name: "grep",
    level: "public",
    description:
      'Finds the lines that hold some exact words, ignoring case, across the knowledge base, in one section ("policies") or in one document ("policies/customer-refunds"). Returns each line as path#anchor: line. Call it for an exact term, a name, a number or a code, where find\'s search by meaning may miss it.',
    input: z.object({
      pattern: z
        .string()
        .min(1)
        .max(MAX_PATTERN)
        .describe(
          "The words to find, as plain text, not a regular expression.",
        ),
      path: z
        .string()
        .max(300)
        .optional()
        .describe("A section or a document to search in. Leave out for all."),
    }),
    run: async (input, { level } = {}) => {
      const { path, anchor } = parsePath(input.path ?? "");
      let found: ReturnType<typeof grep>;
      try {
        found = grep(input.pattern, path === "" ? undefined : path, {
          only: [...sectionsFor(level)],
          anchor,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/^(Unknown path|No document)/.test(message)) throw notFound(path);
        throw error;
      }
      const { matches } = found;
      if (matches.length === 0) return `No line holds "${input.pattern}".`;
      const lines = matches.map((match) =>
        match.heading === undefined
          ? `${match.path}: ${match.text.trim()}`
          : `${match.path}#${anchorOf(match.heading)}: ${match.text.trim()}`,
      );
      return found.truncated
        ? `${lines.join("\n")}\n\n(Only the first ${found.matches.length} lines. Search one section or document, or use more words.)`
        : lines.join("\n");
    },
  });

  return [findTool, lsTool, catTool, grepTool];
}
