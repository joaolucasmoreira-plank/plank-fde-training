import type { Entity } from "../entity.ts";

/** An entity with every type of field, for the tests of the shared code: they'd break with each change to a real description. */
export const suppliersEntity = {
  name: "supplier",
  plural: "suppliers",
  label: "Suppliers",
  access: "admin",
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "email", label: "Email", type: "email" },
    { name: "phone", label: "Phone", type: "phone" },
    {
      name: "paymentTerms",
      label: "Payment terms",
      type: "choice",
      options: ["Net 15", "Net 30", "Net 60"],
      default: "Net 30",
    },
    { name: "notes", label: "Notes", type: "text", multiline: true },
  ],
} satisfies Entity;
