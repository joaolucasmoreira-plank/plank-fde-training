// Lists who can sign in, adds someone, changes their level or removes them, in
// the list of the customer in CUSTOMER. It adds the first admin to an empty
// database; after that, /admin/users does the same.
//
//   pnpm users [add <email> <level> "<name>" | level <email> <level> | remove <email>]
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
