import type { z } from "zod";

/** A configuration file's contents, checked. Throws with every problem and where it is. */
export function checkFile<T extends z.ZodType>(
  schema: T,
  contents: unknown,
  file: string,
): z.output<T> {
  const parsed = schema.safeParse(contents);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(
    ({ path, message }) => `${path.join(".") || "the file"}: ${message}`,
  );
  throw new Error(`${file} is wrong. ${problems.join("; ")}.`);
}
