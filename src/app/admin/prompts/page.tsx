import type { Metadata } from "next";
import { Suspense } from "react";

import { Prompts } from "@/components/prompts";

export const metadata: Metadata = {
  title: "Prompts",
  description: "The versions of the chat's prompt, and who gets each.",
};

export default function AdminPromptsPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Prompts</h1>
        <p className="text-muted-foreground">
          The versions of the chat&apos;s prompt and the share of people who get
          each. A change applies from the next message. To roll back, give the
          old version 100%.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Prompts />
      </Suspense>
    </>
  );
}
