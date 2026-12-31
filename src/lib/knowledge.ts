import "server-only";

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { query } from "./db.ts";
import type { Embedder } from "./embeddings.ts";
import { splitFrontMatter } from "./front-matter.ts";
import { owners, sections } from "./knowledge-layout.ts";

// The only module that reads the knowledge base in content/knowledge. Each
// document is one file, content/knowledge/<section>/<slug>.md: front matter
// on top, Markdown below. content/knowledge/AGENTS.md has the rules.
//
// It also keeps the knowledge base's search index: every document split into
// chunks, in the database's chunks table (src/lib/schema.ts), searched by
// meaning when the chunks have embeddings and by words otherwise.

export { owners, sections };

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

// A fenced code block: a `## ` line inside one is code, not a heading.
const CODE_BLOCK = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm;

// Markdown allows up to 3 spaces before `##` and closing hashes after the
// text (`## Hotel bookings ##`); neither is part of the heading.
const HEADING = /^ {0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

/** The body's lines, with every line of a fenced code block left blank. */
function linesOutsideCode(body: string): string[] {
  return body
    .replace(CODE_BLOCK, (block) => block.replace(/[^\n]/g, ""))
    .split("\n");
}

/** The text of each `##` heading in a Markdown body, in order. */
export function headingsOf(body: string): string[] {
  return linesOutsideCode(body).flatMap((line) => {
    const match = HEADING.exec(line);
    return match ? [match[1].trim()] : [];
  });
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
 * A heading as an anchor: lowercase letters and digits, with a hyphen for
 * everything else. The opening, before the first heading, is #introduction.
 * Two headings that give the same anchor are refused, like a duplicate
 * heading, so a path#anchor names one section.
 */
export function anchorOf(heading: string | null): string {
  if (heading === null) return "introduction";
  return heading
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Checks that no two documents share a slug, a title or a heading (compared
 * as anchors), since answers cite a slug alone and search returns a heading
 * alone. Returns the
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
      const key = anchorOf(heading);
      if (key === "") {
        throw new Error(
          `Invalid document "${fileName(document.section, document.slug)}": the heading "${heading}" has no letters or digits from a to z, so it has no anchor to cat it by.`,
        );
      }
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
  const expected = ["AGENTS.md", "CLAUDE.md", ...sections].sort();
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

// ---------------------------------------------------------------------------
// Documents by path

/** Where a document lives in the knowledge base: <section>/<slug>. */
export const pathOf = (document: { section: Section; slug: string }) =>
  `${document.section}/${document.slug}`;

/** A document's summary, with its path. */
export type DocumentListing = DocumentSummary & { path: string };

/** Every document's front matter and path, sorted by title. */
export function listDocuments(): DocumentListing[] {
  return loadKnowledge().map(({ body, ...summary }) => {
    void body; // A listing leaves the body out.
    return { ...summary, path: pathOf(summary) };
  });
}

/** The title of each document in these sections, by its path. */
export function documentTitles(
  sections: readonly Section[],
): Record<string, string> {
  return Object.fromEntries(
    listDocuments()
      .filter(({ section }) => sections.includes(section))
      .map(({ path, title }) => [path, title]),
  );
}

/** The document at a <section>/<slug> path, or null if there's none. */
export function getDocument(
  documentPath: string,
): (KnowledgeDocument & { path: string }) | null {
  const document = loadKnowledge().find((d) => pathOf(d) === documentPath);
  return document ? { ...document, path: documentPath } : null;
}

// ---------------------------------------------------------------------------
// Chunks

/** A piece of a document that search returns on its own. */
export type Chunk = {
  path: string;
  /** The chunk's place in its document, from 0. */
  position: number;
  section: Section;
  slug: string;
  title: string;
  /** The `##` heading it sits under, or null for the opening. */
  heading: string | null;
  text: string;
};

/**
 * A document's chunks: its opening (the text before the first `##`
 * heading), then one per `##` section. Each carries the document's title and
 * its heading, so it makes sense on its own.
 */
export function chunksOf(document: KnowledgeDocument): Chunk[] {
  const lines = document.body.split("\n");
  const pieces: { heading: string | null; lines: string[] }[] = [
    { heading: null, lines: [] },
  ];
  linesOutsideCode(document.body).forEach((line, index) => {
    const match = HEADING.exec(line);
    if (match) pieces.push({ heading: match[1].trim(), lines: [] });
    else pieces.at(-1)!.lines.push(lines[index]);
  });
  return pieces
    .map(({ heading, lines }) => ({ heading, text: lines.join("\n").trim() }))
    .filter(({ heading, text }) => heading !== null || text !== "")
    .map(({ heading, text }, position) => ({
      path: pathOf(document),
      position,
      section: document.section,
      slug: document.slug,
      title: document.title,
      heading,
      text,
    }));
}

/** What an embedding is made of: the chunk with its title and heading. */
export const chunkText = ({ title, heading, text }: Chunk) =>
  [title, heading, text].filter(Boolean).join("\n\n");

// Changing how documents are chunked changes this, so every document is
// indexed again on the next sync.
const CHUNKING = 1;

const hashOf = (chunks: Chunk[]) =>
  createHash("sha256")
    .update(JSON.stringify([CHUNKING, chunks]))
    .digest("hex");

/** pgvector's text form of an embedding: [0.1,0.2,...]. */
const vectorText = (embedding: number[]) => `[${embedding.join(",")}]`;

// ---------------------------------------------------------------------------
// The index

/** What indexKnowledge did. */
export type IndexReport = {
  documents: number;
  chunks: number;
  /** Documents written again because they're new, changed or lacked embeddings. */
  indexed: number;
  /** Chunks of documents no longer in content/knowledge, deleted. */
  removed: number;
  /** Whether every chunk in the index now has an embedding. */
  embedded: boolean;
};

/**
 * Brings the chunks table in line with the documents, one document at a
 * time: a document whose chunks haven't changed is left alone, unless an
 * embedder is given and its chunks have no embeddings yet. A changed one gets
 * its chunks written again, and the chunks of a document that's gone are
 * deleted. Without an embedder, written chunks have no embedding. `force`
 * writes every document again; `onlyMissing` writes only the documents that
 * have no chunks at all, and changes and deletes nothing else. Tests pass
 * their own `documents`.
 */
export async function indexKnowledge(
  embedder?: Embedder,
  options: {
    documents?: KnowledgeDocument[];
    force?: boolean;
    onlyMissing?: boolean;
  } = {},
): Promise<IndexReport> {
  const documents = options.documents ?? loadKnowledge();
  const stored = new Map(
    (
      await query<{
        path: string;
        hash: string;
        hashes: number;
        rows: number;
        embedded: boolean;
      }>(
        `select path, min(hash) as hash, count(distinct hash)::int as hashes,
           count(*)::int as rows, bool_and(embedding is not null) as embedded
         from chunks group by path`,
      )
    ).map((row) => [row.path, row]),
  );

  const changed = documents
    .map((document) => {
      const chunks = chunksOf(document);
      return { path: pathOf(document), chunks, hash: hashOf(chunks) };
    })
    .filter(({ path, chunks, hash }) => {
      const row = stored.get(path);
      if (options.onlyMissing) return row === undefined;
      // A run that stopped between writing a document's chunks and deleting
      // its old ones leaves two hashes, or more rows than chunks: write it
      // again.
      return (
        options.force ||
        row === undefined ||
        row.hashes !== 1 ||
        row.hash !== hash ||
        row.rows !== chunks.length ||
        (embedder !== undefined && !row.embedded)
      );
    });

  // Embed every changed chunk first, in as few requests as the embedder
  // allows, so a failed request leaves the table as it was.
  const all = changed.flatMap(({ chunks }) => chunks);
  const embeddings = embedder
    ? await embedder.embed(all.map(chunkText), "document")
    : undefined;
  const columns =
    "(path, position, section, slug, title, heading, text, hash, embedding)";
  const values =
    "$1, c.position, $2, $3, $4, c.heading, c.text, $5, c.embedding::vector";
  const given = `select * from unnest($6::int[], $7::text[], $8::text[], $9::text[])
    as given(position, heading, text, embedding)`;
  let next = 0;
  for (const { path, chunks, hash } of changed) {
    const vectors = chunks.map(() => embeddings?.[next++]);
    // An upsert, then deleting the positions past the last chunk: two syncs
    // running at once write the same rows instead of adding twice as many.
    // A chunk written without an embedding keeps the stored one while its
    // title, heading and text, which it's made from, are the same. The first
    // search (`onlyMissing`) only adds, and only the run whose first chunk
    // lands adds the rest: one that waited for another run's first chunk
    // adds nothing, so two versions of a document never mix.
    await query(
      options.onlyMissing
        ? `with c as (${given}),
           first as (
             insert into chunks ${columns}
             select ${values} from c where c.position = 0
             on conflict (tenant, path, position) do nothing returning 1
           )
           insert into chunks ${columns}
           select ${values} from c
           where c.position > 0 and exists (select 1 from first)
           on conflict (tenant, path, position) do nothing`
        : `insert into chunks ${columns}
           select ${values} from (${given}) as c
           on conflict (tenant, path, position) do update set
             section = excluded.section, slug = excluded.slug,
             embedding = case
               when excluded.embedding is not null then excluded.embedding
               when chunks.title = excluded.title
                 and chunks.heading is not distinct from excluded.heading
                 and chunks.text = excluded.text then chunks.embedding
               else null end,
             title = excluded.title, heading = excluded.heading,
             text = excluded.text, hash = excluded.hash`,
      [
        path,
        chunks[0].section,
        chunks[0].slug,
        chunks[0].title,
        hash,
        chunks.map((chunk) => chunk.position),
        chunks.map((chunk) => chunk.heading),
        chunks.map((chunk) => chunk.text),
        vectors.map((vector) => (vector ? vectorText(vector) : null)),
      ],
    );
    if (!options.onlyMissing)
      await query(`delete from chunks where path = $1 and position >= $2`, [
        path,
        chunks.length,
      ]);
  }

  const paths = documents.map(pathOf);
  const [{ removed }] = options.onlyMissing
    ? [{ removed: 0 }]
    : await query<{ removed: number }>(
        `with gone as (delete from chunks where not (path = any($1::text[])) returning 1)
         select count(*)::int as removed from gone`,
        [paths],
      );
  // The index changed: the next search checks it again.
  checks.workbotEmbeddedAt = undefined;
  const [{ total, missing }] = await query<{ total: number; missing: number }>(
    `select count(*)::int as total,
       count(*) filter (where embedding is null)::int as missing
     from chunks`,
  );
  return {
    documents: documents.length,
    chunks: total,
    indexed: changed.length,
    removed,
    embedded: total > 0 && missing === 0,
  };
}

// The check the first search in this process runs, shared by every search
// that starts while it's running.
const builds = globalThis as typeof globalThis & {
  workbotKnowledgeBuild?: Promise<unknown>;
};

/**
 * On the first search in a process, writes the documents that have no chunks
 * in the index, without embeddings: an empty table, or a first build that
 * stopped partway. Embedding takes a minute or more on Voyage's free tier,
 * too long for a request. pnpm knowledge:index embeds the index, and brings in
 * edited and removed documents. A failed build is tried again on the next
 * search.
 */
function buildMissing(): Promise<unknown> {
  builds.workbotKnowledgeBuild ??= indexKnowledge(undefined, {
    onlyMissing: true,
  }).catch((error: unknown) => {
    builds.workbotKnowledgeBuild = undefined;
    throw error;
  });
  return builds.workbotKnowledgeBuild;
}

// ---------------------------------------------------------------------------
// Search

/** The most chunks a search returns. */
export const MAX_RESULTS = 10;

/** The longest question a search takes, in characters. */
export const MAX_QUESTION = 1000;

/** The most of a question's words that word search matches. */
const MAX_TERMS = 32;

/** Rejects a question too long to search, before it reaches Voyage. */
function checkQuestion(question: string) {
  if (question.length > MAX_QUESTION) {
    throw new Error(
      `The question is ${question.length} characters; the most is ${MAX_QUESTION}.`,
    );
  }
}

/** Whether a question has any letter or digit to search for. */
const hasWords = (question: string) => /[\p{L}\p{N}]/u.test(question);

/** A chunk a search found, best first. */
export type Hit = Omit<Chunk, "position"> & {
  /**
   * In vector mode, how close in meaning, from -1 to 1; in word mode, how
   * many of the question's words it has.
   */
  score: number;
};

/** What a search found, and how. */
export type FindResult = {
  /** "vector" compared meanings; "words" matched the question's words. */
  mode: "vector" | "words";
  /** Why a search given an embedder still matched words. */
  reason?: string;
  hits: Hit[];
};

type HitRow = Omit<Hit, "section"> & { section: string };

/** The allowed sections, checked: an unknown one is a caller's mistake. */
function allowedSections(only?: readonly string[]): Section[] {
  if (only === undefined) return [...sections];
  for (const section of only) {
    if (!(sections as readonly string[]).includes(section)) {
      throw new Error(
        `Unknown section "${section}". The sections are: ${sections.join(", ")}.`,
      );
    }
  }
  return [...new Set(only)] as Section[];
}

/** Chunks with any of the question's words, the ones with the most first. */
async function searchWords(
  question: string,
  allowed: Section[],
): Promise<Hit[]> {
  // Letters and digits only, so nothing in the question is tsquery syntax.
  // Postgres stems them in the query that searches: the distinct lexemes in
  // order, the first MAX_TERMS, each quoted as a tsquery term. to_tsvector
  // drops words like "the" and "how", so a question of only those has no
  // terms, no tsquery, and matches nothing.
  const words = question.match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
  if (words === "") return [];
  const rows = await query<HitRow>(
    `with terms as (
       select coalesce(array_agg(quoted order by lexeme), '{}') as list
       from (
         select lexeme, '''' || replace(lexeme, '''', '''''') || '''' as quoted
         from (
           select distinct lexeme from unnest(to_tsvector('english', $1))
         ) as distinct_lexemes
         order by lexeme
         limit ${MAX_TERMS}
       ) as first_terms
     ), q as (
       select list, nullif(array_to_string(list, ' | '), '')::tsquery as tsq
       from terms
     )
     select path, section, slug, title, heading, text,
       (select count(*) from unnest(q.list) term where tsv @@ term::tsquery)::int as score
     from chunks, q
     where tsv @@ q.tsq and section = any($2::text[])
     order by score desc, ts_rank(tsv, q.tsq) desc, path, position
     limit $3`,
    [words, allowed, MAX_RESULTS],
  );
  return rows as Hit[];
}

/** The chunks closest in meaning to the question. */
async function searchVectors(
  question: string,
  embedder: Embedder,
  allowed: Section[],
): Promise<Hit[]> {
  const [embedding] = await embedder.embed([question], "query");
  // A chunk that lost its embedding since the last check is left out.
  const rows = await query<HitRow>(
    `select path, section, slug, title, heading, text,
       1 - (embedding <=> $1::vector) as score
     from chunks
     where section = any($2::text[]) and embedding is not null
     order by embedding <=> $1::vector, path, position
     limit $3`,
    [vectorText(embedding), allowed, MAX_RESULTS],
  );
  return rows.map((row) => ({ ...row, score: Number(row.score) }) as Hit);
}

/** How long a check that found every chunk embedded is trusted, in ms. */
const CHECK_FOR = 60_000;

// When a check last found every chunk embedded. Only a complete index is
// remembered, so an incomplete or empty one is checked on every search.
const checks = globalThis as typeof globalThis & {
  workbotEmbeddedAt?: number;
};

/**
 * Searches the index as it is, without syncing it first: by meaning when an
 * embedder is given and every chunk has an embedding, by words otherwise.
 * Only chunks in `only` sections come back, when it's given.
 */
export async function searchIndex(
  question: string,
  embedder?: Embedder,
  only?: readonly string[],
): Promise<FindResult> {
  checkQuestion(question);
  const allowed = allowedSections(only);
  const words = async (reason?: string): Promise<FindResult> => ({
    mode: "words",
    ...(reason === undefined ? {} : { reason }),
    hits:
      allowed.length && hasWords(question)
        ? await searchWords(question, allowed)
        : [],
  });
  if (embedder === undefined) return words();

  const checkedAt = checks.workbotEmbeddedAt;
  if (checkedAt === undefined || Date.now() - checkedAt >= CHECK_FOR) {
    checks.workbotEmbeddedAt = undefined;
    const [{ total, missing }] = await query<{
      total: number;
      missing: number;
    }>(
      `select count(*)::int as total,
         count(*) filter (where embedding is null)::int as missing
       from chunks`,
    );
    if (total === 0 || missing > 0) {
      return words(
        `${missing} of ${total} chunks in the index have no embedding, so this search matched words. Run pnpm knowledge:index with VOYAGE_API_KEY set to embed them.`,
      );
    }
    checks.workbotEmbeddedAt = Date.now();
  }
  if (allowed.length === 0 || !hasWords(question)) {
    return { mode: "vector", hits: [] };
  }
  try {
    return {
      mode: "vector",
      hits: await searchVectors(question, embedder, allowed),
    };
  } catch (error) {
    // Voyage's message stays in the server's log: it may say something
    // about the account that the person searching shouldn't see.
    console.error(
      `Couldn't embed a question: ${error instanceof Error ? error.message : String(error)}`,
    );
    return words(
      `${embedder.model} couldn't embed the question, so this search matched words.`,
    );
  }
}

/**
 * Finds the chunks that best answer a question, at most MAX_RESULTS, only
 * from the `only` sections when it's given. The first search in a process
 * writes the documents missing from the index, without embeddings. It compares meanings
 * when an embedder is given and every chunk has an embedding, and otherwise
 * matches any of the question's words, most matched first; `mode` says
 * which.
 */
export async function find(
  question: string,
  embedder?: Embedder,
  only?: readonly string[],
): Promise<FindResult> {
  checkQuestion(question);
  allowedSections(only);
  await buildMissing();
  return searchIndex(question, embedder, only);
}

// ---------------------------------------------------------------------------
// Raw text

/** The most lines grep returns. */
export const MAX_GREP_LINES = 50;

/** The longest pattern grep takes, in characters. */
export const MAX_PATTERN = 200;

/**
 * A line of a document file that has the pattern, with the `##` heading it
 * sits under: null in the opening, and left out in the front matter.
 */
export type GrepMatch = {
  path: string;
  line: number;
  text: string;
  heading?: string | null;
};

/**
 * Searches the documents' files, front matter included, for lines that hold
 * `pattern` as plain text, ignoring case. `scope` is a section (`it`) or a
 * document (`it/vpn-access`); without it, the whole knowledge base, or the
 * `only` sections when given. Returns at most MAX_GREP_LINES lines, and
 * whether there were more. Tests pass another folder as `root`.
 */
export function grep(
  pattern: string,
  scope?: string,
  {
    root = path.join(process.cwd(), "content", "knowledge"),
    only,
    anchor,
  }: { root?: string; only?: readonly string[]; anchor?: string } = {},
): { matches: GrepMatch[]; truncated: boolean } {
  if (pattern.trim() === "") throw new Error("The pattern is empty.");
  if (pattern.length > MAX_PATTERN) {
    throw new Error(
      `The pattern is ${pattern.length} characters; the most is ${MAX_PATTERN}.`,
    );
  }
  const allowed = allowedSections(only);
  const [section, slug, ...rest] = scope?.split("/") ?? [];
  if (
    scope !== undefined &&
    (!(sections as readonly string[]).includes(section) ||
      rest.length > 0 ||
      (slug !== undefined && !SLUG.test(slug)))
  ) {
    throw new Error(
      `Unknown path "${scope}". Use a section (${sections.join(", ")}) or <section>/<slug>.`,
    );
  }
  if (scope !== undefined && !allowed.includes(section as Section)) {
    throw new Error(`No document "${scope}".`);
  }

  const files = (scope === undefined ? allowed : [section as Section]).flatMap(
    (name) =>
      readDocumentFiles(path.join(root, name)).map((file) => ({
        path: `${name}/${file.slug}`,
        source: file.source,
      })),
  );
  const scoped =
    slug === undefined ? files : files.filter((file) => file.path === scope);
  if (slug !== undefined && scoped.length === 0) {
    throw new Error(`No document "${scope}".`);
  }

  const needle = pattern.toLowerCase();
  const matches: GrepMatch[] = [];
  for (const file of scoped.sort((a, b) => a.path.localeCompare(b.path))) {
    const lines = file.source.split("\n");
    const outside = linesOutsideCode(file.source);
    // The front matter runs from the first line's --- to the next ---.
    let frontMatter = lines[0]?.trim() === "---";
    let heading: string | null = null;
    for (const [index, text] of lines.entries()) {
      if (index > 0 && frontMatter && text.trim() === "---") {
        frontMatter = false;
        continue;
      }
      const match = frontMatter ? null : HEADING.exec(outside[index]);
      if (match) heading = match[1].trim();
      if (!text.toLowerCase().includes(needle)) continue;
      // An anchor keeps the lines of that one section, before the cap counts
      // them; the front matter belongs to no section.
      if (
        anchor !== undefined &&
        (frontMatter || anchorOf(heading) !== anchor)
      ) {
        continue;
      }
      if (matches.length === MAX_GREP_LINES) {
        return { matches, truncated: true };
      }
      matches.push({
        path: file.path,
        line: index + 1,
        text,
        ...(frontMatter ? {} : { heading }),
      });
    }
  }
  return { matches, truncated: false };
}
