"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireUser } from "@/lib/auth";
import { addVersion, InvalidSplitError, setShares } from "@/lib/prompts";
import { systemName } from "@/lib/system-prompt";

// The prompts page's actions (/admin/prompts). Each checks for an admin
// before it reads or changes anything.

const page = "/admin/prompts";

/** What a form shows after its action: why it was refused, and what was typed. */
export type PromptFormState = {
  error?: string;
  values?: Record<string, string>;
};

const share = z.string().trim().regex(/^\d+$/).transform(Number);

/** Saves the split: a `share-<version>` field for every version. */
export async function saveSplit(
  _previous: PromptFormState,
  formData: FormData,
): Promise<PromptFormState> {
  await requireUser(page, "admin");

  const values: Record<string, string> = {};
  const shares: Record<number, number> = {};
  for (const [field, value] of formData) {
    const version = /^share-([1-9]\d{0,8})$/.exec(field)?.[1];
    if (!version) continue;
    values[field] = String(value);
    const parsed = share.safeParse(value);
    shares[Number(version)] = parsed.success ? parsed.data : NaN;
  }

  try {
    await setShares(systemName, shares);
  } catch (error) {
    if (!(error instanceof InvalidSplitError)) throw error;
    return { error: error.message, values };
  }
  refresh();
  return {};
}

/** A field's text. Browsers send a text area's line breaks as CRLF. */
const field = (label: string, max: number) =>
  z
    .string({ error: `Write ${label}.` })
    .transform((value) => value.replaceAll("\r\n", "\n").trim())
    .pipe(
      z
        .string()
        .min(1, `Write ${label}.`)
        .max(
          max,
          `Keep ${label} under ${(max + 1).toLocaleString("en-US")} characters.`,
        ),
    );

const newVersion = z.object({
  note: field("the note", 200),
  text: field("the prompt", 10_000),
});

/** Adds a version with no traffic. */
export async function addPromptVersion(
  _previous: PromptFormState,
  formData: FormData,
): Promise<PromptFormState> {
  await requireUser(page, "admin");

  const values = {
    note: formData.get("note"),
    text: formData.get("text"),
  };
  const parsed = newVersion.safeParse(values);
  if (!parsed.success) {
    return {
      error: parsed.error.issues.map(({ message }) => message).join(" "),
      values: {
        note: String(values.note ?? ""),
        text: String(values.text ?? ""),
      },
    };
  }
  await addVersion(systemName, parsed.data.text, parsed.data.note);
  refresh();
  return {};
}
