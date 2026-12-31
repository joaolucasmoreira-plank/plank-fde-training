import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { PolicyBody } from "@/components/policy-body";
import { currentUser, requireUser } from "@/lib/auth";
import { getDocument } from "@/lib/knowledge";

/**
 * Titles the page after its document, but only for someone signed in: signed
 * out, the title would say what a document is called.
 */
export async function generateMetadata({
  params,
}: PageProps<"/knowledge/[section]/[slug]">): Promise<Metadata> {
  await connection();
  if (!(await currentUser())) return { title: "Knowledge base" };
  const { section, slug } = await params;
  const document = getDocument(`${section}/${slug}`);
  return document
    ? { title: document.title, description: document.summary }
    : { title: "Document not found" };
}

/**
 * The document, once the person is signed in. An unknown path shows the
 * not-found page; its status stays 200, since the page has started streaming.
 */
async function SignedInDocument({
  params,
}: PageProps<"/knowledge/[section]/[slug]">) {
  const { section, slug } = await params;
  await requireUser(`/knowledge/${section}/${slug}`, "viewer");
  const document = getDocument(`${section}/${slug}`);
  if (!document) notFound();

  return (
    <article className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          {document.owner} · updated{" "}
          <time dateTime={document.updated}>{document.updated}</time>
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          {document.title}
        </h1>
        <p className="text-muted-foreground">{document.summary}</p>
      </header>
      <PolicyBody markdown={document.body} />
    </article>
  );
}

export default function KnowledgeDocumentPage(
  props: PageProps<"/knowledge/[section]/[slug]">,
) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <Link
        href="/knowledge"
        className="inline-flex w-fit items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Knowledge base
      </Link>
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <SignedInDocument {...props} />
      </Suspense>
    </main>
  );
}
