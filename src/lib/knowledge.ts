import "server-only";

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { splitFrontMatter } from "./front-matter.ts";

// The only module that reads the knowledge base in content/knowledge. Each
// document is one file, content/knowledge/<section>/<slug>.md: front matter
// on top, Markdown below. content/knowledge/CLAUDE.md has the rules.

/** The knowledge base's sections, each a folder of content/knowledge. */
export const sections = ["policies", "manuals", "it", "faq", "people"] as const;

/** The teams that keep documents up to date. */
export const owners = [
  "Engineering",
  "Finance",
  "IT",
  "Operations",
  "People",
  "Support",
] as const;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The fewest and most `##` headings a document's body may have. */
const HEADINGS = { min: 2, max: 5 };

/** The fewest words a heading needs to name its subject on its own. */
const HEADING_WORDS = 3;

/** What every document's front matter must hold. */
export const frontMatterSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  owner: z.enum(owners),
  updated: z.iso.date(),
  summary: z.string().trim().min(1).max(200),
});

export type Section = (typeof sections)[number];
export type Owner = (typeof owners)[number];
/** A document's front matter, with where it lives. */
export type DocumentSummary = z.infer<typeof frontMatterSchema> & {
  section: Section;
  slug: string;
};
/** A document with its body, as Markdown. */
export type KnowledgeDocument = DocumentSummary & { body: string };
/** A document's file, before it's parsed. */
export type DocumentFile = { slug: string; source: string };

const fileName = (section: string, slug: string) => `${section}/${slug}.md`;

/** The text of each `##` heading in a Markdown body, in order. */
export function headingsOf(body: string): string[] {
  // A `## ` line inside a fenced code block is code, not a heading.
  const outsideCode = body.replace(
    /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm,
    "",
  );
  // Markdown allows up to 3 spaces before `##` and closing hashes after the
  // text (`## Hotel bookings ##`); neither is part of the heading.
  return [
    ...outsideCode.matchAll(/^ {0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm),
  ].map((match) => match[1].trim());
}

/** Parses and validates one document file. Throws, naming the file, if it's invalid. */
export function parseDocument(
  section: Section,
  slug: string,
  source: string,
): KnowledgeDocument {
  try {
    if (!SLUG.test(slug)) {
      throw new Error("File name must be lowercase words joined by hyphens.");
    }
    const { data, body } = splitFrontMatter(source);
    if (body.trim() === "") throw new Error("The document has no body.");

    const headings = headingsOf(body);
    if (headings.length < HEADINGS.min || headings.length > HEADINGS.max) {
      throw new Error(
        `The body has ${headings.length} "##" headings; it needs ${HEADINGS.min} to ${HEADINGS.max}.`,
      );
    }
    for (const heading of headings) {
      if (heading.split(/\s+/).length < HEADING_WORDS) {
        throw new Error(
          `The heading "${heading}" doesn't name its subject: use at least ${HEADING_WORDS} words, since search returns it on its own.`,
        );
      }
    }

    return {
      section,
      slug,
      ...frontMatterSchema.parse(data),
      body: body.trim(),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Invalid document "${fileName(section, slug)}": ${reason}`,
      { cause: error },
    );
  }
}

/**
 * Checks that no two documents share a slug, a title or a heading, since
 * answers cite a slug alone and search returns a heading alone. Returns the
 * documents sorted by title.
 */
export function validateDocuments(
  documents: KnowledgeDocument[],
): KnowledgeDocument[] {
  const slugs = new Map<string, KnowledgeDocument>();
  const titles = new Map<string, KnowledgeDocument>();
  const headings = new Map<string, KnowledgeDocument>();
  const clash = (
    document: KnowledgeDocument,
    what: string,
    other: KnowledgeDocument,
  ) =>
    new Error(
      `Invalid document "${fileName(document.section, document.slug)}": ${what}, already in "${fileName(other.section, other.slug)}".`,
    );

  for (const document of documents) {
    const sameSlug = slugs.get(document.slug);
    if (sameSlug)
      throw clash(document, `duplicate slug "${document.slug}"`, sameSlug);
    slugs.set(document.slug, document);

    const sameTitle = titles.get(document.title);
    if (sameTitle)
      throw clash(document, `duplicate title "${document.title}"`, sameTitle);
    titles.set(document.title, document);

    for (const heading of headingsOf(document.body)) {
      const key = heading.toLowerCase();
      const sameHeading = headings.get(key);
      if (sameHeading) {
        throw clash(document, `duplicate heading "${heading}"`, sameHeading);
      }
      headings.set(key, document);
    }
  }
  return [...documents].sort((a, b) => a.title.localeCompare(b.title));
}

// Hidden files, such as the .DS_Store macOS leaves behind, aren't content.
const visible = <T extends string | { name: string }>(entries: T[]) =>
  entries.filter(
    (entry) =>
      !(typeof entry === "string" ? entry : entry.name).startsWith("."),
  );

/** Reads every document file in a section's folder. */
export function readDocumentFiles(folder: string): DocumentFile[] {
  return visible(readdirSync(folder, { withFileTypes: true })).map((entry) => {
    if (!entry.isFile() || !entry.name.endsWith(".md")) {
      throw new Error(
        `Invalid document "${path.basename(folder)}/${entry.name}": a section holds only .md files.`,
      );
    }
    return {
      slug: entry.name.slice(0, -".md".length),
      source: readFileSync(path.join(folder, entry.name), "utf8"),
    };
  });
}

/**
 * Reads and validates every document in content/knowledge, sorted by title.
 * Tests pass another folder as `root`.
 */
export function loadKnowledge(
  root = path.join(process.cwd(), "content", "knowledge"),
): KnowledgeDocument[] {
  const expected = ["CLAUDE.md", ...sections].sort();
  const found = visible(readdirSync(root)).sort();
  if (found.join() !== expected.join()) {
    throw new Error(
      `content/knowledge holds ${found.join(", ")}; it must hold only ${expected.join(", ")}.`,
    );
  }

  return validateDocuments(
    sections.flatMap((section) =>
      readDocumentFiles(path.join(root, section)).map(({ slug, source }) =>
        parseDocument(section, slug, source),
      ),
    ),
  );
}
