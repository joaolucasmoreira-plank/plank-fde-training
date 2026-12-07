import { redirect } from "next/navigation";

/** The admin area opens on its overview. */
export default function AdminPage() {
  redirect("/admin/overview");
}
