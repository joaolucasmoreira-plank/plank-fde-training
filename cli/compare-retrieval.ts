// Compares the two ways of answering from the knowledge base: the 5 best
// chunks pasted into one call, and the research analyst, whose knowledge
// specialist explores with find, ls, cat and grep. Both run on the read task's model,
// so the comparison measures retrieval, and each pair prints as soon as it's ready, then the totals. A run costs a few cents.
//
//   pnpm compare:retrieval
//
// Like pnpm chat, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It searches DATABASE_URL's index, with
// voyage-3.5 when VOYAGE_API_KEY is set; each pair says how many of its
// searches compared meanings and how many fell back to matching words.

import { voyageEmbedder } from "../src/lib/embeddings.ts";
import { modelFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";
import {
  compareRetrieval,
  formatPair,
  formatTotals,
  openingLine,
  retrievalQuestions,
} from "./retrieval.ts";

console.log(`${openingLine}\n`);
try {
  const { totals } = await withTrace({ tenant: "terminal" }, () =>
    compareRetrieval(retrievalQuestions, {
      model: modelFor("read"),
      embedder: voyageEmbedder(),
      onPair: (pair, index) => console.log(`${formatPair(pair, index)}\n`),
    }),
  );
  console.log(formatTotals(totals));
} catch (error) {
  console.error(
    `The comparison stopped: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
// The database client keeps a connection open, which would keep Node running.
process.exit(0);
