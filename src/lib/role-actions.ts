"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireAdmin } from "@/lib/auth";
import { config } from "@/lib/config";
import { customer } from "@/lib/customer";
import { giveRole, removeRole } from "@/lib/roles";

const change = z.object({
  email: z.string().refine((email) => config.adminEmails.includes(email), {
    error: "Only an admin can hold a role",
  }),
  role: z.enum(customer.roles.map(({ id }) => id)),
  change: z.enum(["give", "remove"]),
});

/**
 * Gives an admin a role, or removes it. Admins only. The settings page sends
 * only what this accepts, so anything else throws.
 */
export async function changeRole(formData: FormData): Promise<void> {
  const admin = await requireAdmin("/admin/settings");
  const { email, role, ...input } = change.parse(Object.fromEntries(formData));
  if (input.change === "give") await giveRole(email, role, admin.email);
  else await removeRole(email, role);
  refresh();
}
