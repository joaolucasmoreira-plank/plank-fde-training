import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { Connections } from "@/components/connections";
import { MemoryList } from "@/components/memory-list";

export const metadata: Metadata = {
  title: "Settings",
  description: `What ${customer.assistant} remembers about you, and a way to forget it.`,
};

export default function SettingsPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-10 px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <section className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="text-muted-foreground">Memory</h2>
          <p className="text-sm text-muted-foreground">
            What {customer.assistant} has learned about you from your
            conversations. It uses this to answer better, and forgets anything
            you ask it to.
          </p>
        </div>
        <Suspense
          fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
        >
          <MemoryList />
        </Suspense>
      </section>

      {/* Only admins have this section, so nobody waits for it. */}
      <Suspense>
        <Connections />
      </Suspense>
    </main>
  );
}
