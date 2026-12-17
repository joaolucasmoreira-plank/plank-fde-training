import type { Metadata } from "next";

import { DocumentsTable } from "@/components/documents-table";
import { listPolicies } from "@/lib/policies";

export const metadata: Metadata = {
  title: "Policies",
  description: "The rules the company runs on, each owned by a team.",
};

export default function PoliciesPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Policies</h1>
        <p className="text-muted-foreground">
          The rules the company runs on, each owned by a team.
        </p>
      </div>
      <DocumentsTable
        heading="Policy"
        documents={listPolicies().map((policy) => ({
          ...policy,
          href: `/policies/${policy.slug}`,
        }))}
      />
    </main>
  );
}
