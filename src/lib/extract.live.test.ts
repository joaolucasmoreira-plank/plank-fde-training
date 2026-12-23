// Extracts records on Haiku: run with `pnpm test:live`, never `pnpm test`.
// Chrome renders an invoice as a PDF and a visitor form as a screenshot, so
// both go to the model as files; those two are skipped without Chrome. The
// damaged-delivery email is read from content/eval/documents/email-1.html,
// after the model tells it's an email.
// A run costs about a cent.
import { readFile } from "node:fs/promises";
import path from "node:path";

import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Email, Invoice, Letter } from "./document-model";
import {
  classify,
  extract,
  fittingKind,
  fromPath,
  UnfitDocumentError,
} from "./extract";
import type { Usage } from "./models";
import { modelOf } from "./routing";

const hasChrome = await chromium
  .launch({ channel: "chrome", headless: true })
  .then(
    (chrome) => chrome.close().then(() => true),
    () => false,
  );

const model = modelOf("anthropic/small");

const invoiceHtml = `<body style="font:14px sans-serif;padding:40px">
<h1>Acme Plumbing</h1>
<p>12 Harbor Road, Springfield</p>
<h2>Invoice INV-4411</h2>
<p>Issued: September 1, 2026<br>Due: October 1, 2026</p>
<table border="1" cellpadding="6" style="border-collapse:collapse">
<tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr>
<tr><td>Pipe repair</td><td>2</td><td>$400.00</td><td>$800.00</td></tr>
<tr><td>Valve replacement</td><td>1</td><td>$200.00</td><td>$200.00</td></tr>
</table>
<p>Subtotal: $1,000.00<br>Tax (25%): $250.00<br><b>Total due: $1,250.00 USD</b></p>
<p>Payment terms: Net 30</p>
</body>`;

const formHtml = `<body style="font:18px sans-serif;padding:40px;background:#fff">
<h1>Visitor registration</h1>
<p>Riverside Offices, front desk</p>
<table cellpadding="10" style="border-collapse:collapse">
<tr><td>Visitor name</td><td style="border-bottom:1px solid #000;font-family:cursive">Sam Ortiz</td></tr>
<tr><td>Company</td><td style="border-bottom:1px solid #000;font-family:cursive">Blue Fern Design</td></tr>
<tr><td>Visiting</td><td style="border-bottom:1px solid #000;font-family:cursive">Priya Shah, 4th floor</td></tr>
<tr><td>Date</td><td style="border-bottom:1px solid #000;font-family:cursive">2026-12-17</td></tr>
<tr><td>Parking permit needed</td><td style="border-bottom:1px solid #000;font-family:cursive">Yes</td></tr>
</table>
</body>`;

const spent: Usage[] = [];

describe.skipIf(!hasChrome)("documents Chrome renders", () => {
  let chrome: Browser;
  beforeAll(async () => {
    chrome = await chromium.launch({ channel: "chrome", headless: true });
  });
  afterAll(() => chrome?.close());

  it("reads an invoice from a PDF", async () => {
    const page = await chrome.newPage();
    await page.setContent(invoiceHtml);
    const data = new Uint8Array(await page.pdf({ format: "A4" }));
    await page.close();

    const result = await extract(
      { kind: "file", data, mediaType: "application/pdf" },
      Invoice,
      model,
      { spent },
    );
    expect(result.data.vendor).toMatch(/Acme Plumbing/);
    expect(result.data.number).toBe("INV-4411");
    expect(result.data.dueDate).toBe("2026-10-01");
    expect(result.data.total).toBe(1250);
  });

  it("reads a filled form from a screenshot", async () => {
    const page = await chrome.newPage({
      viewport: { width: 900, height: 600 },
    });
    await page.setContent(formHtml);
    const data = new Uint8Array(await page.screenshot());
    await page.close();

    const result = await extract(
      { kind: "file", data, mediaType: "image/png" },
      Letter,
      model,
      { spent },
    );
    const values = result.data.fields.map((field) => field.value);
    expect(values).toContain("Sam Ortiz");
  });
});

it("tells the damaged-delivery email is an email, then reads it as a complaint with high urgency", async () => {
  const file = path.join(
    import.meta.dirname,
    "../../content/eval/documents/email-1.html",
  );
  expect(await readFile(file, "utf8")).toContain("arrived broken");
  const source = await fromPath(file);
  expect(fittingKind(await classify(source, model, { spent }))).toBe("email");
  const result = await extract(source, Email, model, { spent });
  expect(result.data.intent).toBe("complaint");
  expect(result.data.urgency).toBe("high");
});

it("refuses a product requirements document, which fits none of the kinds", async () => {
  const source = await fromPath(
    path.join(import.meta.dirname, "../../content/eval/documents/other-1.html"),
  );
  const answer = await classify(source, model, { spent });
  expect(() => fittingKind(answer)).toThrow(UnfitDocumentError);
});
