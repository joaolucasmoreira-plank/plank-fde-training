import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DocumentFields } from "@/components/document-fields";

const invoice = {
  vendor: "Acme Supplies Co.",
  dueDate: null,
  total: 1551.35,
  lines: [{ description: "Chair", quantity: 4, unitPrice: 310, amount: 1240 }],
  tax: null,
};

describe("DocumentFields", () => {
  const markup = renderToStaticMarkup(
    <DocumentFields data={invoice} review={["dueDate", "total"]} />,
  );

  it("labels each top-level field in words", () => {
    for (const label of ["Vendor", "Due date", "Total", "Lines", "Tax"]) {
      expect(markup).toContain(
        `<dt class="flex items-start gap-2 text-muted-foreground">${label}`,
      );
    }
  });

  it("marks the fields to review with a Check badge, and only those", () => {
    expect(markup.match(/>Check</g)).toHaveLength(2);
    expect(markup).toMatch(/Due date<span[^>]*>Check<\/span>/);
    expect(markup).toMatch(/Total<span[^>]*>Check<\/span>/);
    expect(markup).not.toMatch(/Vendor<span/);
  });

  it("shows numbers grouped, lists as bullets, objects as key and value, and null as Not given", () => {
    expect(markup).toContain("1,551.35");
    expect(markup).toContain(
      "<li>Description: Chair, Quantity: 4, Unit price: 310, Amount: 1,240</li>",
    );
    expect(markup.match(/Not given/g)).toHaveLength(2);
  });

  it("shows numbers at the precision they were read", () => {
    const markup = renderToStaticMarkup(
      <DocumentFields
        data={{ unitPrice: 0.004, quantity: 1.125, total: 12345.5 }}
        review={[]}
      />,
    );
    expect(markup).toContain(">0.004<");
    expect(markup).toContain(">1.125<");
    expect(markup).toContain(">12,345.5<");
  });

  it("says None for an empty list", () => {
    expect(
      renderToStaticMarkup(
        <DocumentFields data={{ actions: [] }} review={[]} />,
      ),
    ).toContain(">None<");
  });
});
