// Writes the table, API, page, link and test of every entity described in
// content/entities.
//
//   pnpm generate [--check]
//
// --check writes nothing, and fails when a generated file isn't what the
// descriptions ask for.

import { parseArgs } from "node:util";

import { apply, plan } from "./generator.ts";

try {
  const { values } = parseArgs({ options: { check: { type: "boolean" } } });
  const changes = await plan(process.cwd());
  for (const { path, problem, fix } of changes) {
    console.log(`${path} ${values.check ? problem : fix}`);
  }
  if (changes.length === 0) {
    console.log("The generated files match content/entities.");
  } else if (values.check) {
    throw new Error("Run pnpm generate, and commit what it writes.");
  } else {
    await apply(process.cwd(), changes);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
