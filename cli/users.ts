// Lists who can sign in and the services that can call the API, and changes
// them and the services' keys, for the customer in CUSTOMER. It adds the first
// admin to an empty database; after that, /admin/users does the same.
// `usersUsage` in cli/people.ts has the commands.
//
// Like pnpm knowledge:index, it loads .env.local with Node's
// --env-file-if-exists, runs with the react-server condition and uses
// DATABASE_URL's database, or the embedded one in .data/pg when that's unset.

import { createInterface } from "node:readline";
import { Writable } from "node:stream";

import { reasonOf } from "../src/lib/db.ts";
import { runUsers } from "./people.ts";

// Asks for a secret without showing it: what readline echoes goes nowhere.
async function askHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run this in a terminal: it asks for the token there.");
  }
  process.stdout.write(question);
  const input = createInterface({
    input: process.stdin,
    output: new Writable({ write: (_chunk, _encoding, done) => done() }),
    terminal: true,
  });
  const answer = await new Promise<string>((resolve) => {
    // Ctrl+C and Ctrl+D close it, and an empty answer is refused.
    input.once("close", () => resolve(""));
    input.question("", resolve);
  });
  input.close();
  process.stdout.write("\n");
  return answer;
}

try {
  console.log(await runUsers(process.argv.slice(2), askHidden));
} catch (error) {
  console.error(reasonOf(error));
  process.exit(1);
}
// The database client keeps a connection open, which would keep Node running.
process.exit(0);
