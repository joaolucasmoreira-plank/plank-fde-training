// Calls the real Cohere Transcribe with COHERE_API_KEY from .env.local, and is
// skipped without it: run with `pnpm test:live`, never `pnpm test`.
import { readFile } from "node:fs/promises";

import { expect, it } from "vitest";

import { config } from "./config";
import { transcribe } from "./transcribe";

it.skipIf(!config.cohereApiKey)(
  "transcribes a recorded clip in the words that were said",
  async () => {
    // Opus in WebM, as the browser records it: macOS `say` reading the line below.
    const clip = new Uint8Array(
      await readFile(new URL("./fixtures/printer.webm", import.meta.url)),
    );

    const text = await transcribe(clip);
    console.log("Cohere heard:", text);

    expect(text.toLowerCase().replace(/[^a-z ]/g, "")).toMatch(
      /badge printer at reception is out of labels/,
    );
  },
  30_000,
);
