// The choices every customer's requests have. Kept free of Zod so Client
// Components can import them without shipping the schema to the browser.

export const priorities = ["low", "normal", "high", "urgent"] as const;

export const statuses = ["open", "in_progress", "done"] as const;
