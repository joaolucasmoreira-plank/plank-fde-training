// Lists who can sign in and the services that can call the API, and changes
// them and the services' keys, for the customer in CUSTOMER. It adds the first
// admin to an empty database; after that, /admin/users does the same.
// `usersUsage` in cli/people.ts has the commands.
//
// Like pnpm knowledge:index, it loads .env.local with Node's
// --env-file-if-exists, runs with the react-server condition and uses
// DATABASE_URL's database, or the embedded one in .data/pg when that's unset.

import { reasonOf } from "../src/lib/db.ts";
import { runUsers } from "./people.ts";

try {
  console.log(await runUsers(process.argv.slice(2)));
} catch (error) {
  console.error(reasonOf(error));
  process.exit(1);
}
// The database client keeps a connection open, which would keep Node running.
process.exit(0);
