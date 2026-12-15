// The slug of every policy in content/knowledge/policies, one per file. Proxy
// reads this list to 404 an unknown /policies/<slug> before the page streams,
// since it can't read the files itself. src/lib/policies.ts fails the build
// if this list and the files ever disagree, so add a slug with each new file.

export const policySlugs = [
  "customer-refunds",
  "data-retention",
  "expense-reimbursement",
  "incident-response",
  "remote-work",
  "support-response-times",
  "travel-booking",
  "vendor-onboarding",
] as const;

export function isPolicySlug(slug: string): boolean {
  return (policySlugs as readonly string[]).includes(slug);
}
