import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { cache, Suspense } from "react";

import { customer, teamLabels } from "@/lib/customer";
import { RequestForm } from "@/components/request-form";
import { currentUser, requireUser } from "@/lib/auth";
import { editRequest } from "@/lib/requests/actions";
import { getRequest } from "@/lib/requests/store";

// One read per render: the metadata and the content share it, and the next
// request reads the database again.
const getRequestOnce = cache(getRequest);

export async function generateMetadata({
  params,
}: PageProps<"/requests/[id]/edit">): Promise<Metadata> {
  await connection();
  // Signed out, the title would say what the request is.
  if (!(await currentUser())) return { title: "Edit request" };
  const request = await getRequestOnce((await params).id);
  return request
    ? {
        title: `Edit ${request.title}`,
        description: `Edit a ${customer.assistant} request.`,
      }
    : { title: "Request not found" };
}

/**
 * Reads the store on every visit, so the form starts from the request's
 * current values. An unknown id renders the not-found page.
 */
async function EditContent({
  params,
}: {
  params: PageProps<"/requests/[id]/edit">["params"];
}) {
  const { id: requestId } = await params;
  await requireUser(`/requests/${encodeURIComponent(requestId)}/edit`, "agent");
  await connection();
  const request = await getRequestOnce(requestId);
  if (!request) notFound();
  const { id, title, details, team, priority } = request;

  return (
    <>
      <Link
        href={`/requests/${id}`}
        className="-ml-1 inline-flex w-fit items-center gap-1.5 rounded-md px-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Request
      </Link>

      <h1 className="text-2xl font-semibold tracking-tight">Edit request</h1>

      <RequestForm
        teams={teamLabels}
        defaultTeam={customer.defaultTeam}
        action={editRequest.bind(null, id)}
        initialState={{ values: { title, details, team, priority } }}
        submitLabel="Save changes"
        pendingLabel="Saving…"
      />
    </>
  );
}

export default function EditRequestPage({
  params,
}: PageProps<"/requests/[id]/edit">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-16">
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <EditContent params={params} />
      </Suspense>
    </main>
  );
}
