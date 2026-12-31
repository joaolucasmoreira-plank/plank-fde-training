"use server";

import { refresh } from "next/cache";

import { customer } from "@/lib/customer";
import { requireUser } from "@/lib/auth";
import { reasonOf } from "@/lib/db";
import {
  applyRules,
  mapContacts,
  mapRequests,
  reconcile,
  syncTickets,
} from "@/lib/tickets";

/** Syncs the tickets and contacts now, without waiting for the scheduled run. Admins only. */
export async function syncNow(): Promise<{ error?: string }> {
  await requireUser("/admin/tickets", "admin");
  return attempt(
    "Syncing the tickets",
    `${customer.assistant} couldn't sync.`,
    async () => {
      // First what doesn't need GitHub, so it runs even while GitHub is down.
      await mapRequests();
      await mapContacts();
      await applyRules();
      await syncTickets();
    },
  );
}

/** Reconciles the copy with GitHub now, without waiting for the night. Admins only. */
export async function reconcileNow(): Promise<{ error?: string }> {
  await requireUser("/admin/tickets", "admin");
  return attempt(
    "Reconciling the tickets",
    `${customer.assistant} couldn't reconcile, so it dropped nothing.`,
    reconcile,
  );
}

async function attempt(
  what: string,
  failure: string,
  work: () => Promise<unknown>,
): Promise<{ error?: string }> {
  try {
    await work();
    return {};
  } catch (error) {
    console.error(`${what} failed:`, reasonOf(error));
    return { error: `${failure} Try again.` };
  } finally {
    // After a failure too: what was saved before it is in the copy.
    refresh();
  }
}
