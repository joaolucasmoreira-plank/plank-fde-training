import { connection } from "next/server";

import { config } from "@/lib/config";

export async function GET() {
  // Run on every request instead of being prerendered at build time,
  // so a response proves the server is actually up.
  await connection();

  return Response.json(
    {
      status: "ok",
      name: config.name,
      environment: config.environment,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
