"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { requestInputSchema } from "./schema";
import { createRequest } from "./store";

const fields = ["title", "details", "team", "priority"] as const;

type Field = (typeof fields)[number];

export type SubmitRequestState = {
  /** One message per field that failed; only these reach the browser. */
  errors?: Partial<Record<Field, string>>;
  /** What was typed, so the form can show it again. */
  values?: Partial<Record<Field, string>>;
};

export async function submitRequest(
  _previous: SubmitRequestState,
  formData: FormData,
): Promise<SubmitRequestState> {
  const values: Partial<Record<Field, string>> = {};
  for (const field of fields) {
    const value = formData.get(field);
    // Browsers send textarea line breaks as CRLF; count each as one
    // character, as the textarea's maxLength does.
    if (typeof value === "string") values[field] = value.replace(/\r\n/g, "\n");
  }

  const parsed = requestInputSchema.safeParse(values);
  if (!parsed.success) {
    const { fieldErrors } = z.flattenError(parsed.error);
    const errors: SubmitRequestState["errors"] = {};
    for (const field of fields) {
      const message = fieldErrors[field]?.[0];
      if (message) errors[field] = message;
    }
    return { errors, values };
  }

  createRequest(parsed.data);
  redirect("/requests");
}
