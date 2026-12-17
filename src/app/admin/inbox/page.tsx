import type { Metadata } from "next";
import { Suspense } from "react";

import { Inbox } from "@/components/inbox";

export const metadata: Metadata = {
  title: "Inbox",
  description: "Documents WorkBot is filing, and the messages it would send.",
};

export default function AdminInboxPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Inbox />
      </Suspense>
    </>
  );
}
