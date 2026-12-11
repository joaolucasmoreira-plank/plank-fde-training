// Notes the save_note tool keeps, in WorkBot's database. cli/chat.ts runs the
// tools in Node, outside Next.js, so this file imports by relative path.

import { query } from "./db.ts";

/** The longest note saved, matching the notes table's check. */
export const maxNoteLength = 10_000;

/** Saves a note and returns its id. */
export async function saveNote(content: string): Promise<string> {
  if (content.trim() === "") throw new Error("A note can't be empty.");
  if (content.length > maxNoteLength) {
    throw new Error(`A note can't be longer than ${maxNoteLength} characters.`);
  }
  // Postgres can't store a null character in a text column, so refuse it here
  // with a message the model can act on, not the driver's error.
  if (content.includes("\0")) {
    throw new Error("A note can't contain a null character.");
  }
  const [row] = await query<{ id: string }>(
    "insert into notes (content) values ($1) returning id",
    [content],
  );
  return row.id;
}
