import "server-only";

import path from "node:path";

import {
  parseDocument,
  readDocumentFiles,
  validateDocuments,
  type DocumentFile,
  type DocumentSummary,
} from "./knowledge.ts";
import { policySlugs } from "./policy-slugs.ts";

// A thin view of the knowledge base's policies section, for the /policies
// pages and the agents. src/lib/knowledge.ts reads and validates the files;
// this keeps the 8 policies the Day 4 pages show, under the shapes they use.

export type PolicySummary = Omit<DocumentSummary, "section">;
/** A policy with its body, as Markdown. */
export type Policy = PolicySummary & { body: string };

/**
 * Validates the policy files and sorts them by title. Their slugs must be
 * exactly `expectedSlugs`, the list Proxy uses to 404 unknown policies.
 */
export function validatePolicies(
  files: DocumentFile[],
  expectedSlugs: readonly string[] = policySlugs,
): Policy[] {
  const slugs = files.map(({ slug }) => slug).sort();
  const expected = [...expectedSlugs].sort();
  if (slugs.join() !== expected.join()) {
    throw new Error(
      `The policy files (${slugs.join(", ")}) don't match src/lib/policy-slugs.ts (${expected.join(", ")}).`,
    );
  }
  return validateDocuments(
    files.map(({ slug, source }) => parseDocument("policies", slug, source)),
  ).map(({ section, ...policy }) => {
    void section; // Every policy is in the policies section.
    return policy;
  });
}

/** Reads and validates every policy in content/knowledge/policies. */
export function loadPolicies(): Policy[] {
  // The path stays a literal, scoped to the policies section, so the build
  // only traces those files.
  return validatePolicies(
    readDocumentFiles(
      path.join(process.cwd(), "content", "knowledge", "policies"),
    ),
  );
}

// Both pages are prerendered at build, so these reads rarely run at request
// time. Reading the folder each time keeps edits visible in `pnpm dev`.

/** Every policy's front matter and slug, sorted by title. */
export function listPolicies(): PolicySummary[] {
  return loadPolicies().map(({ slug, title, owner, updated, summary }) => ({
    slug,
    title,
    owner,
    updated,
    summary,
  }));
}

/** The policy with this slug, or null if there's none. */
export function getPolicy(slug: string): Policy | null {
  return loadPolicies().find((policy) => policy.slug === slug) ?? null;
}

/** A policy that matches a question, with the lines that matched. */
export type PolicyMatch = {
  slug: string;
  title: string;
  /** Each matching line once, plus 3 for each question word in the title. */
  score: number;
  lines: string[];
};

// Words nearly every question and policy has, which would match any line.
const commonWords = new Set(
  (
    "a about after all also am an and any are as at be been before but by can " +
    "could did do does for from get got had has have how i if in into is it " +
    "its me my no not of on or our should so than that the their them then " +
    "there these they this to up us was we were what when where which while " +
    "who why will with without would you your"
  ).split(" "),
);

/**
 * A text's words, as search compares them: lower case, without common words,
 * and with a trailing "s" dropped, so "refund" matches "refunds".
 */
function searchWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return new Set(
    words
      .filter((word) => !commonWords.has(word))
      .map((word) =>
        word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word,
      ),
  );
}

/**
 * The policies that mention the question's words, best first, each with the
 * lines that matched. Plain word matching: the policies are few and short.
 */
export function searchPolicies(
  question: string,
  policies: readonly Policy[] = loadPolicies(),
): PolicyMatch[] {
  const asked = searchWords(question);
  const mentions = (text: string) =>
    [...searchWords(text)].filter((word) => asked.has(word)).length;

  return policies
    .map((policy) => {
      const lines = policy.body
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && mentions(line) > 0);
      return {
        slug: policy.slug,
        title: policy.title,
        score: lines.length + 3 * mentions(policy.title),
        lines,
      };
    })
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}
