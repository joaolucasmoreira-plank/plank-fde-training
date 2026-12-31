import type { Metadata } from "next";
import { Suspense } from "react";

import { People } from "@/components/people";
import { customer } from "@/lib/customer";

export const metadata: Metadata = {
  title: "Users",
  description: "Who can sign in, and what they can do.",
};

export default function AdminUsersPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
        <p className="text-muted-foreground">
          Only these people can sign in to {customer.assistant}. A viewer reads
          requests, policies and the knowledge base. An agent also files and
          changes requests, and uses the chat, the voice line and dashboards. An
          admin also manages this area. A change applies right away.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <People />
      </Suspense>
    </>
  );
}
