// Calls the real Voyage AI API: run with `pnpm test:live`, never `pnpm test`.
// Skipped without VOYAGE_API_KEY. Two requests, a few hundred tokens: free
// within Voyage's free tokens.
import { expect, it } from "vitest";

import { config } from "./config";
import { voyageEmbedder } from "./embeddings";
import { indexKnowledge, loadKnowledge, searchIndex } from "./knowledge";

it.skipIf(!config.voyageApiKey)(
  "embeds chunks with voyage-3.5 and finds one by meaning, without shared words",
  async () => {
    const embedder = voyageEmbedder()!;
    // Two documents, so the index takes one request on the free tier.
    const documents = loadKnowledge().filter((document) =>
      ["vpn-access", "annual-leave"].includes(document.slug),
    );
    expect(documents).toHaveLength(2);

    const report = await indexKnowledge(embedder, { documents });
    expect(report).toMatchObject({ documents: 2, embedded: true });

    const { mode, hits } = await searchIndex(
      "I'm working from a café and can't reach internal tools",
      embedder,
    );
    expect(mode).toBe("vector");
    expect(hits[0].path).toBe("it/vpn-access");
    expect(hits[0].score).toBeGreaterThan(hits.at(-1)!.score);
    console.log(
      `voyage-3.5: ${report.chunks} chunks; best "${hits[0].heading}" at ${hits[0].score.toFixed(3)}`,
    );
  },
);
