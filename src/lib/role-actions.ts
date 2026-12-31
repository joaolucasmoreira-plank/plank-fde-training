"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireUser } from "@/lib/auth";
import { customer } from "@/lib/customer";
import { adminEmails } from "@/lib/people";
import { giveRole, removeRole } from "@/lib/roles";

const change = z.object({
  email: z.string(),
  role: z.enum(customer.roles.map(({ id }) => id)),
  change: z.enum(["give", "remove"]),
});

/**
 * Gives an admin a role, or removes it. Admins only. The settings page sends
 * only what this accepts, so anything else throws.
 */
export async function changeRole(formData: FormData): Promise<void> {
  const admin = await requireUser("/admin/settings", "admin");
  const { email, role, ...input } = change.parse(Object.fromEntries(formData));
  if (!(await adminEmails()).includes(email)) {
    throw new Error("Only an admin can hold a role");
  }
  if (input.change === "give") await giveRole(email, role, admin.email);
  else await removeRole(email, role);
  refresh();
}
