import "server-only";

import { connection } from "next/server";
import { z } from "zod";

import { query } from "@/lib/db";

/** A recording attached to a request, as the page shows it: never the video, only what WorkBot read in it. */
export type Recording = z.infer<typeof recordingSchema>;

const recordingSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  /** The file's name, as it was uploaded. */
  name: z.string(),
  /** The recording's length. */
  seconds: z.number(),
  /** The model's note on each frame, at its time in seconds. */
  scenes: z.array(z.object({ at: z.number(), text: z.string() })),
  /** The timeline merged from the notes, each span from and to a frame time. */
  summary: z.array(
    z.object({ from: z.number(), to: z.number(), text: z.string() }),
  ),
  /** When WorkBot read it, as an ISO string in UTC. */
  createdAt: z.string(),
});

// As in src/lib/reports.ts, the time is formatted in SQL so it reads the same
// from every driver. Both drivers return jsonb already parsed.
const columns = `id, request_id as "requestId", name, seconds, scenes, summary,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`;

/** Saves what WorkBot read in a recording on the request with this id, and returns it. */
export async function saveRecording(
  requestId: string,
  {
    name,
    seconds,
    scenes,
    summary,
  }: Pick<Recording, "name" | "seconds" | "scenes" | "summary">,
): Promise<Recording> {
  // The lists go as text and Postgres parses them: postgres.js would
  // JSON-encode a string bound to jsonb a second time, saving one JSON string.
  const [row] = await query(
    `insert into recordings (request_id, name, seconds, scenes, summary)
     values ($1, $2, $3, $4::text::jsonb, $5::text::jsonb)
     returning ${columns}`,
    [requestId, name, seconds, JSON.stringify(scenes), JSON.stringify(summary)],
  );
  return recordingSchema.parse(row);
}

/**
 * The request's recordings, oldest first. Waits for a request first, so a
 * page never captures them at build time.
 */
export async function listRecordings(requestId: string): Promise<Recording[]> {
  await connection();
  if (!z.uuid().safeParse(requestId).success) return [];
  const rows = await query(
    `select ${columns} from recordings
     where request_id = $1
     order by created_at, seq`,
    [requestId],
  );
  return rows.map((row) => recordingSchema.parse(row));
}

/** The recording with this id, or undefined if there's none. */
export async function getRecording(id: string): Promise<Recording | undefined> {
  if (!z.uuid().safeParse(id).success) return undefined;
  const [row] = await query(`select ${columns} from recordings where id = $1`, [
    id,
  ]);
  return row && recordingSchema.parse(row);
}
