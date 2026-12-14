// The tools that search and read the company's policies, for any agent that
// answers from them: the investigation agent and the request pipeline's
// agents. Each takes the policies it works over, so a test can pass its own.
// Node runs the agents outside Next.js, so this file imports by relative path.

import { z } from "zod";

import { searchPolicies, type Policy } from "./policies.ts";
import { tool, type Tool } from "./tools.ts";

const slugList = (policies: readonly Policy[]) =>
  policies.map(({ slug }) => slug).join(", ");

/**
 * search_knowledge_base: the policies that mention a question's words.
 * `onFound` hears the slug of each policy a search returns.
 */
export function searchKnowledgeBase(
  policies: readonly Policy[],
  onFound?: (slug: string) => void,
) {
  return tool({
    name: "search_knowledge_base",
    description:
      "Searches the company's policies for a question's words. Returns the policies that mention them, best match first, each with its slug, title and the lines that matched. Call it first, before any other source.",
    input: z.object({
      question: z
        .string()
        .min(1)
        .describe("The question, or the words to look for."),
    }),
    run: async ({ question }) => {
      const matches = searchPolicies(question, policies);
      if (matches.length === 0) {
        return `No policy mentions those words. Try other words. The policies are: ${slugList(policies)}.`;
      }
      for (const { slug } of matches) onFound?.(slug);
      return JSON.stringify(matches);
    },
  });
}

/**
 * read_policy: one policy in full, by its slug. `onRead` hears the slug of
 * each policy read, so an agent can tell which ones its claims may cite.
 */
export function readPolicy(
  policies: readonly Policy[],
  onRead?: (slug: string) => void,
) {
  return tool({
    name: "read_policy",
    description:
      "Reads one policy in full, by the slug search_knowledge_base gave. Call it before relying on a policy: the search shows only the lines that matched.",
    input: z.object({
      slug: z.string().describe("The policy's slug, such as customer-refunds."),
    }),
    run: async ({ slug }) => {
      const policy = policies.find((p) => p.slug === slug);
      if (policy === undefined) {
        throw new Error(
          `No policy "${slug}". The policies are: ${slugList(policies)}.`,
        );
      }
      onRead?.(policy.slug);
      return `# ${policy.title}\nOwner: ${policy.owner}. Updated ${policy.updated}.\n\n${policy.body}`;
    },
  });
}

/**
 * Both knowledge base tools, search first. `onRead` hears each policy read,
 * and `onFound` each policy a search returns.
 */
export function knowledgeTools(
  policies: readonly Policy[],
  onRead?: (slug: string) => void,
  onFound?: (slug: string) => void,
): Tool[] {
  return [searchKnowledgeBase(policies, onFound), readPolicy(policies, onRead)];
}
