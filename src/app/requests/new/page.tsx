import type { Metadata } from "next";
import { FileText } from "lucide-react";
import { Suspense } from "react";

import { customer, teamLabels } from "@/lib/customer";
import { FileUpload } from "@/components/file-upload";
import { RequestForm } from "@/components/request-form";
import { Track } from "@/lib/analytics";
import { requireUser } from "@/lib/auth";
import { submitDocument } from "@/lib/requests/actions";

export const metadata: Metadata = {
  title: "New request",
  description: "Describe what you need and which team should pick it up.",
};

// Filing from a document reads it with two model calls, the second retried
// up to 3 times, in the Server Action on this page.
export const maxDuration = 120;

/** The document upload and the form, once the visitor is signed in. */
async function NewRequestForm() {
  await requireUser("/requests/new", "agent");
  return (
    <>
      <section
        aria-label="File it from a document"
        className="flex flex-col gap-3 rounded-lg border p-4"
      >
        <p className="text-sm text-muted-foreground">
          Have an invoice, email, letter or job posting? {customer.assistant}{" "}
          reads it and files the request for you.
        </p>
        <FileUpload
          action={submitDocument}
          name="document"
          accept=".pdf,image/png,image/jpeg,image/webp"
          align="start"
          label="File it from a document"
          pending="Reading the document…"
          icon={<FileText aria-hidden />}
        />
      </section>
      <RequestForm teams={teamLabels} defaultTeam={customer.defaultTeam} />
      <Track event="request_form_viewed" properties={{}} />
    </>
  );
}

export default function NewRequestPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">New request</h1>
        <p className="text-muted-foreground">
          Describe what you need and which team should pick it up.
        </p>
      </div>

      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <NewRequestForm />
      </Suspense>
    </main>
  );
}
