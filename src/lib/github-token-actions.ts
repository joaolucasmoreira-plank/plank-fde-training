"use server";

import { refresh } from "next/cache";

import { requireUser } from "@/lib/auth";
import {
  connectToken,
  disconnectToken,
  GitHubToken,
} from "@/lib/github-tokens";
import { Email, PeopleError } from "@/lib/people";

// The actions that connect and end admins' GitHub tokens: their own at
// /settings, and anyone's at /admin/users. None ever gives a token back.

/** Connects the signed-in admin's token, or says why not. */
export async function connectGitHub(
  _previous: { error?: string },
  formData: FormData,
): Promise<{ error?: string }> {
  const { email } = await requireUser("/settings", "admin");
  const token = GitHubToken.safeParse(formData.get("token") ?? "");
  if (!token.success) return { error: token.error.issues[0].message };
  try {
    await connectToken(email.toLowerCase(), token.data);
  } catch (error) {
    if (!(error instanceof PeopleError)) throw error;
    return { error: error.message };
  }
  refresh();
  return {};
}

export async function disconnectGitHub(): Promise<void> {
  const { email } = await requireUser("/settings", "admin");
  await disconnectToken(email.toLowerCase());
  refresh();
}

/** Ends anyone's token. */
export async function revokeGitHub(formData: FormData): Promise<void> {
  await requireUser("/admin/users", "admin");
  await disconnectToken(Email.parse(formData.get("email")));
  refresh();
}
