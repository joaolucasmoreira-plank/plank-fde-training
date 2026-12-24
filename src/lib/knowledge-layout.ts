// The knowledge base's sections and owners, apart from src/lib/knowledge.ts,
// which reads the documents, so src/lib/customer.ts can check against them
// without opening the database.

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
