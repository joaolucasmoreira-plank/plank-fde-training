import type { Metadata } from "next";

import { RequestForm } from "@/components/request-form";

export const metadata: Metadata = {
  title: "New request",
  description: "Describe what you need and which team should pick it up.",
};

export default function NewRequestPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">New request</h1>
        <p className="text-muted-foreground">
          Describe what you need and which team should pick it up.
        </p>
      </div>

      <RequestForm />
    </main>
  );
}
