import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { VoiceLine } from "@/components/voice-line";
import { requireUser } from "@/lib/auth";
import { transcriptionAvailable } from "@/lib/transcribe";

export const metadata: Metadata = {
  title: "Voice line",
  description: `Call ${customer.assistant}: say what happened, and it files the request for the right team.`,
};

/** The call, once the person is signed in: each turn costs a model call. */
async function SignedInVoiceLine() {
  await requireUser("/voice", "agent");
  return <VoiceLine canHear={transcriptionAvailable()} />;
}

export default function VoicePage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Voice line</h1>
        <p className="text-sm text-muted-foreground">
          Say what happened. {customer.assistant} asks what it needs to know,
          files the request, and tells you where it went. Interrupt cuts it off.
        </p>
      </div>

      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <SignedInVoiceLine />
      </Suspense>
    </main>
  );
}
