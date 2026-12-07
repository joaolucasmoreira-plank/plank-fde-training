// Reads the front matter at the top of a Markdown file: flat `key: value`
// pairs between two --- lines. Callers validate the values themselves.

export type FrontMatter = Record<string, string>;

// The closing --- must be a line of its own: followed by a line break or the
// end of the file, so `---extra` isn't taken as the end of the front matter.
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/**
 * Splits a file into its front matter and the Markdown body after it.
 * Throws if the front matter is missing or malformed.
 */
export function splitFrontMatter(source: string): {
  data: FrontMatter;
  body: string;
} {
  const match = FRONT_MATTER.exec(source);
  if (!match) throw new Error("Missing front matter between --- lines.");

  const data: FrontMatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!pair) throw new Error(`Invalid front matter line: "${line}".`);
    const [, key, raw] = pair;
    if (key in data) throw new Error(`Duplicate front matter key "${key}".`);
    data[key] = unquote(raw.trim());
  }
  return { data, body: source.slice(match[0].length) };
}

function unquote(value: string): string {
  // Only quotes that wrap the whole value, so `"a" and "b"` stays as written.
  const quoted = /^(["'])((?:(?!\1).)*)\1$/.exec(value);
  return quoted ? quoted[2] : value;
}
