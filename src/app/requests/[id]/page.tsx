import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { RequestDetail } from "@/components/request-detail";
import { requestProperties, Track } from "@/lib/analytics";
import { currentUser, requireUser } from "@/lib/auth";
import { getRequest } from "@/lib/requests/store";

export async function generateMetadata({
  params,
}: PageProps<"/requests/[id]">): Promise<Metadata> {
  await connection();
  // Signed out, the title would say what the request is.
  if (!(await currentUser())) return { title: "Request" };
  const request = await getRequest((await params).id);
  return request
    ? { title: request.title, description: "A request submitted to WorkBot." }
    : { title: "Request not found" };
}

/**
 * Reads the store on every visit, so a new request opens straight away.
 * An unknown id renders the not-found page.
 */
async function RequestContent({
  params,
}: {
  params: PageProps<"/requests/[id]">["params"];
}) {
  const { id } = await params;
  await requireUser(`/requests/${encodeURIComponent(id)}`);
  await connection();
  const request = await getRequest(id);
  if (!request) notFound();
  return (
    <>
      <RequestDetail request={request} />
      <Track event="request_viewed" properties={requestProperties(request)} />
    </>
  );
}

export default function RequestPage({ params }: PageProps<"/requests/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <RequestContent params={params} />
      </Suspense>
    </main>
  );
}
