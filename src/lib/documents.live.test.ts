// Files a request from a document on Haiku: run with `pnpm test:live`, never
// `pnpm test`. Chrome prints content/eval/documents/invoice-1.html to a PDF,
// as a person would, and ingest reads it into a finance request; skipped
// without Chrome. A run costs about a fifth of a cent.
import path from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright-core";
import { expect, it, vi } from "vitest";

import { asOwner } from "./test-database";
import { ingest, listDocuments } from "./documents";
import type { Usage } from "./models";
import { modelOf } from "./routing";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

const hasChrome = await chromium
  .launch({ channel: "chrome", headless: true })
  .then(
    (chrome) => chrome.close().then(() => true),
    () => false,
  );

it.skipIf(!hasChrome)(
  "files invoice-1, printed to a PDF, as a finance request to pay it",
  async () => {
    await asOwner("truncate requests cascade");
    const chrome = await chromium.launch({ channel: "chrome", headless: true });
    let data;
    try {
      const page = await chrome.newPage();
      await page.goto(
        pathToFileURL(
          path.join(
            import.meta.dirname,
            "../../content/eval/documents/invoice-1.html",
          ),
        ).href,
      );
      data = new Uint8Array(await page.pdf({ format: "A4" }));
    } finally {
      await chrome.close();
    }

    const spent: Usage[] = [];
    const { request, document } = await ingest(
      { kind: "file", data, mediaType: "application/pdf" },
      "invoice-1.pdf",
      {
        triage: modelOf("anthropic/small"),
        extract: modelOf("anthropic/small"),
      },
      { spent },
    );
    console.log(request.title, document.review, spent);

    expect(request.title).toBe(
      "Pay Harbor Light Electrical invoice INV-2026-118, USD 2,592.00",
    );
    expect(request.team).toBe("finance");
    expect(document.kind).toBe("invoice");
    expect(await listDocuments(request.id)).toEqual([document]);
  },
);
