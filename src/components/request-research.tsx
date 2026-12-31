import { customer } from "@/lib/customer";
import { InvestigateForm } from "@/components/investigate-button";
import { ChatMarkdown } from "@/components/markdown";
import { linkDocuments, reportIsCurrent, type Report } from "@/lib/reports";
import { investigateRequest } from "@/lib/requests/actions";
import type { WorkRequest } from "@/lib/requests/model";

/** A fixed locale and time zone, so the server and every reader see the same time. */
const investigatedAt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

/** "1 finding", "4 findings". */
function findingCount(count: number): string {
  return `${count} ${count === 1 ? "finding" : "findings"}`;
}

/**
 * A request's Research section: its latest report, when it was written, how
 * many findings it has and what it cost, and, for those who may, a button that
 * investigates the request again. A report written before the request's title or details were
 * edited says so.
 */
export function RequestResearch({
  request,
  report,
  canChange,
}: {
  request: WorkRequest;
  report: Report | undefined;
  canChange: boolean;
}) {
  return (
    <section
      aria-labelledby="research-heading"
      className="flex flex-col gap-4 border-t pt-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id="research-heading" className="text-lg font-semibold">
          Research
        </h2>
        <p className="text-sm text-muted-foreground">
          {report ? (
            <>
              Investigated{" "}
              <time dateTime={report.createdAt}>
                {investigatedAt.format(new Date(report.createdAt))}
              </time>{" "}
              · {findingCount(report.findings.length)} · $
              {report.dollars.toFixed(4)}
            </>
          ) : (
            `No report yet.${canChange ? ` Investigate to have ${customer.assistant} look into this request in the knowledge base and on the web.` : ""}`
          )}
        </p>
        {report && !reportIsCurrent(report, request) && (
          <p className="text-sm text-amber-700 dark:text-amber-400">
            This report was written before the request was last edited.
            {canChange && " Investigate again to research it as it reads now."}
          </p>
        )}
      </div>

      {report && (
        // The model writes the report after reading the company's documents, so
        // a link of its own could carry their words to whoever runs the site.
        <ChatMarkdown
          text={linkDocuments(report.report)}
          linksTo={report.findings.map(({ source }) => source)}
        />
      )}

      {canChange && (
        <InvestigateForm action={investigateRequest.bind(null, request.id)} />
      )}
    </section>
  );
}
