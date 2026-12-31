import { connection } from "next/server";

import { ServicesPanel } from "@/components/service-forms";
import { requireUser } from "@/lib/auth";
import { listServices } from "@/lib/services";

/** The programs that can call the API, and their keys. Admins only. */
export async function Services() {
  await requireUser("/admin/users", "admin");
  await connection();
  return <ServicesPanel services={await listServices()} />;
}
