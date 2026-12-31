import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { DocumentsTable } from "@/components/documents-table";
import { requireUser } from "@/lib/auth";
import { listDocuments, sections, type Section } from "@/lib/knowledge";

export const metadata: Metadata = {
  title: "Knowledge base",
  description: `Every document ${customer.assistant} answers from, by section.`,
};

/** Each section's heading, and its first column's. */
const sectionNames: Record<Section, { heading: string; row: string }> = {
  policies: { heading: "Policies", row: "Policy" },
  manuals: { heading: "Manuals", row: "Manual" },
  it: { heading: "IT", row: "Document" },
  faq: { heading: "FAQ", row: "Topic" },
  people: { heading: "People", row: "Document" },
};

/** Every document, a table per section, once the person is signed in. */
async function SignedInSections() {
  await requireUser("/knowledge", "viewer");
  const documents = listDocuments();
  return sections.map((section) => (
    <section key={section} className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold tracking-tight">
        {sectionNames[section].heading}
      </h2>
      <DocumentsTable
        heading={sectionNames[section].row}
        documents={documents
          .filter((document) => document.section === section)
          .map((document) => ({
            ...document,
            href: `/knowledge/${document.path}`,
          }))}
      />
    </section>
  ));
}

export default function KnowledgePage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Knowledge base
        </h1>
        <p className="text-muted-foreground">
          Every document {customer.assistant} answers from, by section.
        </p>
      </div>
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <SignedInSections />
      </Suspense>
    </main>
  );
}
