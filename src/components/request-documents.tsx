import { customer } from "@/lib/customer";
import { DocumentFields } from "@/components/document-fields";
import { readAt } from "@/components/request-recordings";
import { Badge } from "@/components/ui/badge";
import type { Kind } from "@/lib/document-model";
import type { StoredDocument } from "@/lib/documents";
import { reviewReasons } from "@/lib/rules";

const kindLabels: Record<Kind, string> = {
  invoice: "Invoice",
  email: "Email",
  letter: "Letter",
  job: "Job posting",
};

/**
 * A request's Documents section: each document it was filed from, as
 * WorkBot read it. Shows nothing for a request filed another way.
 */
export function RequestDocuments({
  documents,
}: {
  documents: StoredDocument[];
}) {
  if (documents.length === 0) return null;
  return (
    <section
      aria-labelledby="documents-heading"
      className="flex flex-col gap-4 border-t pt-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id="documents-heading" className="text-lg font-semibold">
          Documents
        </h2>
        <p className="text-sm text-muted-foreground">
          What this request was filed from, as {customer.assistant} read it.
          Check the marked fields.
        </p>
      </div>

      {documents.map((document) => (
        <article
          key={document.id}
          className="flex flex-col gap-3 rounded-lg border p-4"
        >
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">{kindLabels[document.kind]}</Badge>
              <h3 className="font-medium break-all">{document.name}</h3>
            </div>
            <p className="text-sm text-muted-foreground">
              read{" "}
              <time dateTime={document.createdAt}>
                {readAt.format(new Date(document.createdAt))}
              </time>
            </p>
          </div>
          <DocumentFields
            data={document.data}
            review={document.review}
            reasons={reviewReasons(document)}
          />
        </article>
      ))}
    </section>
  );
}
