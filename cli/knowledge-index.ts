// Indexes the knowledge base: splits each document in content/knowledge into
// chunks and writes them to the database's chunks table, with embeddings when
// VOYAGE_API_KEY is set. A document that hasn't changed since the last run is
// left alone; --force writes every one again.
//
//   pnpm knowledge:index [--force]
//
// Like pnpm chat, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It writes to DATABASE_URL's database, or the
// embedded one in .data/pg when that's unset.

import { voyageEmbedder } from "../src/lib/embeddings.ts";
import { indexKnowledge } from "../src/lib/knowledge.ts";
import { indexLine, parseIndexArgs } from "./knowledge.ts";

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

let force;
try {
  ({ force } = parseIndexArgs(process.argv.slice(2)));
} catch (error) {
  console.error(reason(error));
  process.exit(1);
}

const embedder = voyageEmbedder();
try {
  console.log(
    indexLine(await indexKnowledge(embedder, { force }), embedder?.model),
  );
} catch (error) {
  console.error(`Couldn't index the knowledge base: ${reason(error)}`);
  process.exit(1);
}
// The database client keeps a connection open, which would keep Node running.
process.exit(0);
