// The choices a request can take. Kept free of Zod so Client Components can
// import them without shipping the schema to the browser.

export const teams = [
  "operations",
  "engineering",
  "finance",
  "people",
  "it",
  "support",
] as const;

export const priorities = ["low", "normal", "high", "urgent"] as const;

export const statuses = ["open", "in_progress", "done"] as const;
