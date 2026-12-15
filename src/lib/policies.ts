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
