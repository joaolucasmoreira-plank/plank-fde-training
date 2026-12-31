import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { cache, Suspense } from "react";

import { customer } from "@/lib/customer";
import { RequestDetail } from "@/components/request-detail";
import { RequestDocuments } from "@/components/request-documents";
import { RequestRecordings } from "@/components/request-recordings";
import { RequestResearch } from "@/components/request-research";
import { requestProperties, Track } from "@/lib/analytics";
import { currentUser, requireUser } from "@/lib/auth";
import { listDocuments } from "@/lib/documents";
import { atLeast } from "@/lib/levels";
import { listRecordings } from "@/lib/recordings";
import { latestReport } from "@/lib/reports";
import { getRequest } from "@/lib/requests/store";

// One read per render: the metadata and the content share it, and the next
// request reads the database again.
const getRequestOnce = cache(getRequest);

// The Research section's investigation runs as a Server Action on this page:
// it stops after 240 seconds (pageInvestigationTime), and the report
// is saved before this limit.
export const maxDuration = 300;

export async function generateMetadata({
  params,
}: PageProps<"/requests/[id]">): Promise<Metadata> {
  await connection();
  // Signed out, the title would say what the request is.
  if (!(await currentUser())) return { title: "Request" };
  const request = await getRequestOnce((await params).id);
  return request
    ? {
        title: request.title,
        description: `A request submitted to ${customer.assistant}.`,
      }
    : { title: "Request not found" };
}

/**
 * Reads the store on every visit, so a new request opens straight away,
 * with the documents it was filed from, its latest research report and its
 * recordings. An unknown id renders the not-found page.
 */
async function RequestContent({
  params,
}: {
  params: PageProps<"/requests/[id]">["params"];
}) {
  const { id } = await params;
  const { level } = await requireUser(
    `/requests/${encodeURIComponent(id)}`,
    "viewer",
  );
  await connection();
  const [request, documents, report, recordings] = await Promise.all([
    getRequestOnce(id),
    listDocuments(id),
    latestReport(id),
    listRecordings(id),
  ]);
  if (!request) notFound();
  const canChange = atLeast(level, "agent");
  return (
    <>
      <RequestDetail request={request} canChange={canChange} />
      <RequestDocuments documents={documents} />
      <RequestResearch
        request={request}
        report={report}
        canChange={canChange}
      />
      <RequestRecordings
        requestId={request.id}
        recordings={recordings}
        canChange={canChange}
      />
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
