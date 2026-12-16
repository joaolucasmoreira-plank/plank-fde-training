import { InvestigateForm } from "@/components/investigate-button";
import { ChatMarkdown } from "@/components/markdown";
import type { Report } from "@/lib/reports";
import { investigateRequest } from "@/lib/requests/actions";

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
 * many findings it has and what it cost, and a button that investigates the
 * request again.
 */
export function RequestResearch({
  requestId,
  report,
}: {
  requestId: string;
  report: Report | undefined;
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
            "No report yet. Investigate to have the research analyst look into this request in the knowledge base and on the web."
          )}
        </p>
      </div>

      {report && <ChatMarkdown text={report.report} />}

      <InvestigateForm action={investigateRequest.bind(null, requestId)} />
    </section>
  );
}
