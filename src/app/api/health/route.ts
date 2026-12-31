import { connection } from "next/server";

import { currentUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { databaseReachable } from "@/lib/db";

import type { GetHealthResponse, UnavailableHealthResponse } from "./types";

export async function GET() {
  // Run on every request instead of being prerendered at build time,
  // so a response proves the server is actually up.
  await connection();

  const headers = { "Cache-Control": "no-store" };
  if (await databaseReachable()) {
    // Which commit runs tells an attacker which known bugs it has, so only a
    // signed-in person sees it. Asked only now, since it reads the database.
    const commit = (await currentUser()) ? { commit: config.commit } : {};
    return Response.json(
      {
        status: "ok",
        ...commit,
        database: "ok",
      } satisfies GetHealthResponse,
      { headers },
    );
  }

  return Response.json(
    {
      status: "error",
      database: "unreachable",
    } satisfies UnavailableHealthResponse,
    { status: 503, headers },
  );
}
