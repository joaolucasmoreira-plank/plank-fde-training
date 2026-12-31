import "server-only";

import { z } from "zod";

import { customer } from "@/lib/customer";
import { query } from "@/lib/db";
import { reviewerRole } from "@/lib/rules";

// Who holds each role of the customer's file. Only an admin has a role's
// powers: a row for anyone else is kept, and counts for nothing.

const HeldRole = z.object({
  email: z.string(),
  role: z.string(),
  givenBy: z.string(),
  /** As an ISO string in UTC. */
  givenAt: z.date().transform((date) => date.toISOString()),
});
export type HeldRole = z.infer<typeof HeldRole>;

/** Every role that these admins hold. */
export async function heldRoles(
  admins: readonly string[],
): Promise<HeldRole[]> {
  const rows = await query(
    `select email, role, given_by as "givenBy", given_at as "givenAt"
     from roles where email = any($1::text[]) order by given_at`,
    [admins],
  );
  return rows.map((row) => HeldRole.parse(row));
}

/** Gives a role. Someone who holds it already keeps it as it was given. */
export async function giveRole(
  email: string,
  role: string,
  givenBy: string,
): Promise<void> {
  await query(
    `insert into roles (email, role, given_by) values ($1, $2, $3)
     on conflict (tenant, email, role) do nothing`,
    [email, role, givenBy],
  );
}

export async function removeRole(email: string, role: string): Promise<void> {
  await query(`delete from roles where email = $1 and role = $2`, [
    email,
    role,
  ]);
}

/**
 * Who may review a document: the holders of the role its rule names, with the
 * role's name, or every admin when no rule names one or nobody holds it.
 */
export function reviewersOf(
  document: Parameters<typeof reviewerRole>[0],
  held: readonly HeldRole[],
  admins: readonly string[],
): { emails: readonly string[]; role: string | null } {
  const id = reviewerRole(document);
  const emails = held.filter(({ role }) => role === id).map((r) => r.email);
  if (emails.length === 0) return { emails: admins, role: null };
  return {
    emails,
    role: customer.roles.find((role) => role.id === id)?.name ?? null,
  };
}
