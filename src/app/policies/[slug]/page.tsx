import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PolicyBody } from "@/components/policy-body";
import { getPolicy, listPolicies } from "@/lib/policies";

/** Every policy is prerendered at build; any other slug is a 404. */
export function generateStaticParams() {
  return listPolicies().map(({ slug }) => ({ slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/policies/[slug]">): Promise<Metadata> {
  const policy = getPolicy((await params).slug);
  if (!policy) return { title: "Policy not found" };
  return { title: policy.title, description: policy.summary };
}

export default async function PolicyPage({
  params,
}: PageProps<"/policies/[slug]">) {
  const policy = getPolicy((await params).slug);
  if (!policy) notFound();

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <Link
        href="/policies"
        className="inline-flex w-fit items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Policies
      </Link>

      <article className="flex flex-col gap-6">
        <header className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {policy.owner} · updated{" "}
            <time dateTime={policy.updated}>{policy.updated}</time>
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">
            {policy.title}
          </h1>
        </header>
        <PolicyBody markdown={policy.body} />
      </article>
    </main>
  );
}
