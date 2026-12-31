import type { Metadata } from "next";
import { Suspense } from "react";

import { Assistant } from "@/components/assistant";
import { DocumentTitlesProvider } from "@/components/document-titles";
import { requireUser } from "@/lib/auth";
import { customer } from "@/lib/customer";
import { documentTitles } from "@/lib/knowledge";

export const metadata: Metadata = {
  title: "Assistant",
  description: `Ask ${customer.assistant} from the console.`,
};

/** The assistant, once an admin is signed in. */
async function AdminAssistant() {
  await requireUser("/admin/assistant", "admin");
  return (
    <DocumentTitlesProvider titles={documentTitles(customer.chatSections)}>
      <Assistant assistant={customer.assistant} />
    </DocumentTitlesProvider>
  );
}

export default function AssistantPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Assistant</h1>
      {/* A fixed height, capped to what the screen leaves below the header
          and heading: the messages scroll inside and the box stays in view. */}
      <section
        aria-label="Assistant"
        className="flex h-[32rem] max-h-[calc(100dvh-19rem)] md:max-h-[calc(100dvh-14rem)] min-h-80 flex-col overflow-hidden rounded-xl border"
      >
        <Suspense
          fallback={
            <p className="px-6 py-8 text-sm text-muted-foreground">Loading…</p>
          }
        >
          <AdminAssistant />
        </Suspense>
      </section>
    </>
  );
}
