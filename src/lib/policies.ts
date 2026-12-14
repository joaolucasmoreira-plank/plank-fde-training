import "server-only";

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { splitFrontMatter } from "./front-matter.ts";
import { policySlugs } from "./policy-slugs.ts";

// The only module that reads the policy files in content/policies. Each file
// is one policy: front matter on top, Markdown below. The file name, without
// .md, is the policy's slug and its URL at /policies/<slug>.

export const policyOwners = [
  "Engineering",
  "Finance",
  "IT",
  "Operations",
  "People",
  "Support",
] as const;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** What every policy's front matter must hold. */
export const policyFrontMatterSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  owner: z.enum(policyOwners),
  updated: z.iso.date(),
  summary: z.string().trim().min(1).max(200),
});

export type PolicyOwner = (typeof policyOwners)[number];
export type PolicySummary = z.infer<typeof policyFrontMatterSchema> & {
  slug: string;
};
/** A policy with its body, as Markdown. */
export type Policy = PolicySummary & { body: string };

/** Parses and validates one policy file. Throws, naming the file, if it's invalid. */
export function parsePolicy(slug: string, source: string): Policy {
  try {
    if (!SLUG.test(slug)) {
      throw new Error("File name must be lowercase words joined by hyphens.");
    }
    const { data, body } = splitFrontMatter(source);
    if (body.trim() === "") throw new Error("The policy has no body.");
    return { slug, ...policyFrontMatterSchema.parse(data), body: body.trim() };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid policy "${slug}.md": ${reason}`, {
      cause: error,
    });
  }
}

/**
 * Validates a set of policy files and sorts them by title. Their slugs must
 * be exactly `expectedSlugs`, the list Proxy uses to 404 unknown policies.
 */
export function validatePolicies(
  files: { slug: string; source: string }[],
  expectedSlugs: readonly string[] = policySlugs,
): Policy[] {
  const slugs = files.map(({ slug }) => slug).sort();
  const expected = [...expectedSlugs].sort();
  if (slugs.join() !== expected.join()) {
    throw new Error(
      `The policy files (${slugs.join(", ")}) don't match src/lib/policy-slugs.ts (${expected.join(", ")}).`,
    );
  }

  const policies = files.map(({ slug, source }) => parsePolicy(slug, source));

  const titles = new Set<string>();
  for (const { title, slug } of policies) {
    if (titles.has(title)) {
      throw new Error(
        `Invalid policy "${slug}.md": duplicate title "${title}".`,
      );
    }
    titles.add(title);
  }
  return policies.sort((a, b) => a.title.localeCompare(b.title));
}

/** Reads and validates every policy in content/policies. */
export function loadPolicies(): Policy[] {
  // The path stays scoped to content/policies so the build only traces it.
  const files = readdirSync(path.join(process.cwd(), "content", "policies"))
    // CLAUDE.md holds the rules for writing policies; it isn't one.
    .filter((file) => file.endsWith(".md") && file !== "CLAUDE.md")
    .map((file) => ({
      slug: file.slice(0, -".md".length),
      source: readFileSync(
        path.join(process.cwd(), "content", "policies", file),
        "utf8",
      ),
    }));
  return validatePolicies(files);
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
