"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireUser } from "@/lib/auth";

import { forget, forgetAll } from "./memory";

// The settings page's buttons. Each checks who is signed in before anything
// else and only touches that person's memories: the email comes from the
// session, never from the browser.

/**
 * Forgets one of the signed-in person's memories. The bound id still comes
 * from the browser, so one that isn't a UUID, or isn't theirs, forgets
 * nothing.
 */
export async function forgetMemory(id: string): Promise<void> {
  const { email } = await requireUser("/settings", "viewer");
  const parsed = z.uuid().safeParse(id);
  if (parsed.success) await forget(email, parsed.data);
  refresh();
}

/** Forgets everything WorkBot keeps about the signed-in person. */
export async function forgetEverything(): Promise<void> {
  const { email } = await requireUser("/settings", "viewer");
  await forgetAll(email);
  refresh();
}
