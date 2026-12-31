import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// `pnpm check` skips a task whose inputs didn't change, so an input missing
// from turbo.json would let an old result stand in for a new one.

const read = (file: string) =>
  readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
const { tasks } = JSON.parse(read("turbo.json")) as {
  tasks: Record<
    string,
    { inputs?: string[]; env?: string[]; outputs?: string[] }
  >;
};
const scriptsOf = (file: string) =>
  (JSON.parse(read(file)) as { scripts: Record<string, string> }).scripts;

describe("turbo.json", () => {
  it("runs all 10 tasks in pnpm check", () => {
    const { check } = scriptsOf("package.json");
    const names = /turbo run (.+?) --/.exec(check)?.[1].split(" ") ?? [];
    const site = scriptsOf("site/package.json");

    expect([
      ...names.map((name) => `//#${name}`),
      ...names.filter((name) => name in site),
    ]).toEqual(Object.keys(tasks));
    expect(Object.keys(tasks)).toHaveLength(10);
  });

  it("builds again when any setting changes, and tests when the customer does", () => {
    const config = read("src/lib/config.ts");
    const settings = [
      ...config.matchAll(/process\.env\.(\w+)|readEmailList\("(\w+)"/g),
    ].map(([, direct, list]) => direct ?? list);

    expect(settings).toContain("DATABASE_URL");
    expect(tasks["//#build"].env).toEqual([...new Set(settings)].sort());
    expect(tasks["//#build"].inputs).toContain(".env*");
    expect(tasks["//#test"].env).toEqual(["CUSTOMER"]);
  });

  it("leaves only the site's pages out of what the app's tasks read", () => {
    for (const name of Object.keys(tasks)) {
      const left = tasks[name].inputs?.filter((input) => input[0] === "!");
      expect(left ?? []).toEqual(
        name.startsWith("//#") && name !== "//#format:check"
          ? ["!site/app/**"]
          : [],
      );
    }
  });

  it("saves the build without Next.js's cache and development files", () => {
    for (const name of ["//#build", "build"]) {
      expect(tasks[name].outputs).toEqual([
        ".next/**",
        "!.next/cache/**",
        "!.next/dev/**",
      ]);
    }
  });
});
