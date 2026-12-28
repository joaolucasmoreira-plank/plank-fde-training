"use server";

import { refresh } from "next/cache";

import { requireAdmin } from "@/lib/auth";
import { reasonOf } from "@/lib/db";
import { syncTickets } from "@/lib/tickets";

/** Pulls the tickets now, without waiting for the scheduled sync. Admins only. */
export async function syncNow(): Promise<{ error?: string }> {
  await requireAdmin("/admin/tickets");
  try {
    await syncTickets();
    return {};
  } catch (error) {
    console.error("Pulling the tickets failed:", reasonOf(error));
    return { error: "WorkBot couldn't pull the tickets. Try again." };
  } finally {
    // After a failure too: the pages saved before it are in the copy.
    refresh();
  }
}
