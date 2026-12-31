import type { Metadata } from "next";
import { Suspense } from "react";

import { People } from "@/components/people";
import { Services } from "@/components/services";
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
        <div className="mt-6 flex flex-col gap-1">
          <h2 className="text-lg font-semibold tracking-tight">Services</h2>
          <p className="text-muted-foreground">
            Other programs that call the API, each with a level and its own
            keys. They send a key as{" "}
            <code className="font-mono text-sm">Authorization: Bearer</code>. A
            key never opens a page, and it ends when the admin who issued it is
            removed or gets a lower level.
          </p>
        </div>
        <Services />
      </Suspense>
    </>
  );
}
