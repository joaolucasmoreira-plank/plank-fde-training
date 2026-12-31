import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import { asOwner } from "./test-database";
import { maxNoteLength, saveNote } from "./notes";

beforeEach(async () => {
  await asOwner("truncate notes");
});

describe("saveNote", () => {
  it("saves the note in the notes table and returns its id", async () => {
    const id = await saveNote("Call the badge printer vendor on Friday.");

    expect(await query("select id, content, created_at from notes")).toEqual([
      {
        id,
        content: "Call the badge printer vendor on Friday.",
        created_at: expect.any(Date),
      },
    ]);
  });

  it("keeps SQL in a note as text", async () => {
    const content = "'); drop table notes; --";

    await saveNote(content);

    expect(await query("select content from notes")).toEqual([{ content }]);
  });

  it.each(["", "   "])("refuses an empty note (%j)", async (content) => {
    await expect(saveNote(content)).rejects.toThrow("can't be empty");
    expect(await query("select 1 from notes")).toEqual([]);
  });

  it("refuses a note over the length limit", async () => {
    await expect(saveNote("a".repeat(maxNoteLength + 1))).rejects.toThrow(
      `longer than ${maxNoteLength}`,
    );
    await saveNote("a".repeat(maxNoteLength));
    expect(await query("select 1 from notes")).toHaveLength(1);
  });

  it("refuses a note with a null character", async () => {
    await expect(saveNote("Call the vendor\0 on Friday.")).rejects.toThrow(
      "A note can't contain a null character.",
    );
    expect(await query("select 1 from notes")).toEqual([]);
  });
});
