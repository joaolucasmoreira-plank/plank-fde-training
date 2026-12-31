import type { Metadata } from "next";
import { Suspense } from "react";

import { Conversations } from "@/components/conversations";
import { DocumentTitlesProvider } from "@/components/document-titles";
import { requireUser } from "@/lib/auth";
import { customer } from "@/lib/customer";
import { documentTitles } from "@/lib/knowledge";

export const metadata: Metadata = {
  title: "Chat",
  description: `Ask ${customer.assistant}, and watch each tool it calls.`,
};

/** The chat and the person's saved conversations, once they're signed in. */
async function SignedInChat() {
  const user = await requireUser("/chat", "agent");
  return (
    <DocumentTitlesProvider titles={documentTitles(customer.chatSections)}>
      <Conversations owner={user.email} assistant={customer.assistant} />
    </DocumentTitlesProvider>
  );
}

export default function ChatPage() {
  return (
    // The header is 4rem and a 1px border: the page fills the rest of the
    // screen, so the messages scroll inside it and the box stays at the bottom.
    <main className="flex h-[calc(100dvh-4rem-1px)] min-h-80 flex-col">
      <h1 className="sr-only">Chat</h1>
      <Suspense
        fallback={
          <p className="mx-auto w-full max-w-3xl px-6 py-8 text-sm text-muted-foreground">
            Loading…
          </p>
        }
      >
        <SignedInChat />
      </Suspense>
    </main>
  );
}
