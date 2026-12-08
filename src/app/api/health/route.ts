import { connection } from "next/server";

import { config } from "@/lib/config";
import { databaseReachable } from "@/lib/db";

import type { GetHealthResponse, UnavailableHealthResponse } from "./types";

export async function GET() {
  // Run on every request instead of being prerendered at build time,
  // so a response proves the server is actually up.
  await connection();

  const headers = { "Cache-Control": "no-store" };

  if (await databaseReachable()) {
    return Response.json(
      {
        status: "ok",
        commit: config.commit,
        database: "ok",
      } satisfies GetHealthResponse,
      { headers },
    );
  }

  return Response.json(
    {
      status: "error",
      commit: config.commit,
      database: "unreachable",
    } satisfies UnavailableHealthResponse,
    { status: 503, headers },
  );
}
