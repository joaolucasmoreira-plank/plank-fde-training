import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { createRequest, deleteRequest } from "@/lib/requests/store";

import { readUpTo } from "@/lib/video";

import { getRecording, listRecordings, saveRecording } from "./recordings";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

const request = { title: "Fix the refund form", details: "See the video." };

const read = (name: string) => ({
  name,
  seconds: 5.2,
  scenes: [
    { at: 0, text: "Login page" },
    { at: 2, text: "Login page" },
    { at: 4, text: "Refund form with an error" },
  ],
  summary: [
    { from: 0, to: 2, text: "Login page" },
    { from: 4, to: 4, text: "Refund form with an error" },
  ],
});

beforeEach(async () => {
  await asOwner("truncate requests cascade");
});

describe("saveRecording", () => {
  it("saves what was read in a recording and returns it", async () => {
    const { id } = await createRequest(request);
    const before = Date.now();

    const saved = await saveRecording(id, read("walk.mp4"));

    expect(saved).toMatchObject({ requestId: id, ...read("walk.mp4") });
    expect(Date.parse(saved.createdAt)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("stores the notes and the timeline as lists, not as JSON text", async () => {
    const { id } = await createRequest(request);
    await saveRecording(id, read("walk.mp4"));

    const [row] = await query(
      "select jsonb_typeof(scenes) as scenes, jsonb_typeof(summary) as summary from recordings",
    );

    expect(row).toEqual({ scenes: "array", summary: "array" });
  });
});

describe("listRecordings", () => {
  it("lists a request's recordings oldest first, and none of another's", async () => {
    const { id } = await createRequest(request);
    const other = await createRequest(request);
    const first = await saveRecording(id, read("first.mp4"));
    const second = await saveRecording(id, read("second.mp4"));
    await saveRecording(other.id, read("other.mp4"));

    const recordings = await listRecordings(id);

    expect(recordings).toEqual(
      [first, second].map(({ scenes, ...rest }) => ({
        ...rest,
        frames: scenes.length,
        readUpTo: null,
      })),
    );
    expect(recordings[0]).not.toHaveProperty("scenes");
  });

  it("gives the count of notes and where reading stopped, not the notes", async () => {
    const { id } = await createRequest(request);
    const scenes = Array.from({ length: 90 }, (_, i) => ({
      at: i * 2,
      text: "Spreadsheet",
    }));
    await saveRecording(id, { ...read("long.mp4"), scenes });

    const [listed] = await listRecordings(id);

    expect(listed).not.toHaveProperty("scenes");
    expect(listed.frames).toBe(90);
    expect(listed.readUpTo).toBe(readUpTo(scenes));
    expect(listed.readUpTo).toBe(180);
  });

  it("is empty for a request with none, or an id that isn't one", async () => {
    const { id } = await createRequest(request);

    expect(await listRecordings(id)).toEqual([]);
    expect(await listRecordings("not-an-id")).toEqual([]);
  });

  it("loses a request's recordings when the request is deleted", async () => {
    const { id } = await createRequest(request);
    await saveRecording(id, read("walk.mp4"));

    await deleteRequest(id);

    expect(await listRecordings(id)).toEqual([]);
    const [{ count }] = await query(
      "select count(*)::int as count from recordings",
    );
    expect(count).toBe(0);
  });
});

describe("getRecording", () => {
  it("finds a recording by its id, and nothing for an unknown or bad id", async () => {
    const { id } = await createRequest(request);
    const saved = await saveRecording(id, read("walk.mp4"));

    expect(await getRecording(saved.id)).toEqual(saved);
    expect(await getRecording(crypto.randomUUID())).toBeUndefined();
    expect(await getRecording("not-an-id")).toBeUndefined();
  });
});
