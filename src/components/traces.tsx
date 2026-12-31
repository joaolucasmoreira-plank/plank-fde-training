import { connection } from "next/server";

import { AdminCards, AdminSection } from "@/components/admin-section";
import { Badge } from "@/components/ui/badge";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireUser } from "@/lib/auth";
import { traceSummary, type TraceSummary } from "@/lib/tracing";

type Call = TraceSummary["latest"][number];

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});

const none = "—";
const money = (dollars: number | null) =>
  dollars === null ? none : `$${dollars.toFixed(4)}`;
const whole = (value: number | null) =>
  value === null ? none : String(Math.round(value));
const tokens = (value: number | null) =>
  value === null ? none : value.toLocaleString("en-US");

/**
 * The model calls of the last 24 hours: their count, spend, errors and times,
 * then the spend by person and by prompt version, then the newest calls.
 * Admins only: anyone else goes to sign in, or gets the not-found page.
 */
export async function Traces() {
  await requireUser("/admin/traces", "admin");
  await connection();
  const summary = await traceSummary(24);

  if (summary.calls === 0) {
    return (
      <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed px-6 py-12 text-center">
        <p className="font-medium">No model calls in the last 24 hours</p>
        <p className="text-sm text-muted-foreground">
          Send a chat message, and its call shows here.
        </p>
      </div>
    );
  }

  const cards = [
    ["Calls", summary.calls.toLocaleString("en-US")],
    ["Spend", money(summary.dollars)],
    ["Errors", `${((summary.errors / summary.calls) * 100).toFixed(1)}%`],
    [
      "Latency p50 / p95",
      <>
        {whole(summary.p50)} / {whole(summary.p95)}{" "}
        <span className="text-base font-normal text-muted-foreground">ms</span>
      </>,
    ],
  ] as const;

  return (
    <>
      <AdminCards cards={cards} />

      <div className="grid gap-6 xl:grid-cols-2">
        <AdminSection
          id="spend-by-person"
          title="Spend by person"
          columns={["Person", "Calls", "Spend"]}
        >
          {summary.people.map(({ person, calls, dollars }) => (
            <TableRow key={person}>
              <TableCell>{person}</TableCell>
              <TableCell>{calls}</TableCell>
              <TableCell>{money(dollars)}</TableCell>
            </TableRow>
          ))}
        </AdminSection>
        <AdminSection
          id="by-prompt-version"
          title="By prompt version"
          columns={["Prompt", "Calls", "Spend", "p50 (ms)"]}
        >
          {summary.prompts.map(({ prompt, calls, dollars, p50 }) => (
            <TableRow key={prompt}>
              <TableCell>{prompt}</TableCell>
              <TableCell>{calls}</TableCell>
              <TableCell>{money(dollars)}</TableCell>
              <TableCell>{whole(p50)}</TableCell>
            </TableRow>
          ))}
        </AdminSection>
      </div>

      <AdminSection
        id="latest-calls"
        title="Latest calls"
        columns={[
          "When (UTC)",
          "Person",
          "Call",
          "Model",
          "In / cached / out",
          "Spend",
          "Time (ms)",
          "Result",
        ]}
      >
        {summary.latest.map((call) => (
          <TableRow key={call.id}>
            <TableCell>
              <time dateTime={call.createdAt}>
                {clock.format(new Date(call.createdAt))}
              </time>
            </TableCell>
            <TableCell title={call.person} className="max-w-24 truncate">
              {call.person}
            </TableCell>
            <TableCell>{call.name}</TableCell>
            <TableCell>{call.model}</TableCell>
            <TableCell>
              {tokens(call.input)} / {tokens(call.cached)} /{" "}
              {tokens(call.output)}
            </TableCell>
            <TableCell>{money(call.dollars)}</TableCell>
            <TableCell>{whole(call.ms)}</TableCell>
            <TableCell>
              <Result call={call} />
            </TableCell>
          </TableRow>
        ))}
      </AdminSection>
    </>
  );
}

function Result({ call }: { call: Call }) {
  if (call.stopped) {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        stopped
      </Badge>
    );
  }
  if (call.ok) {
    return (
      <Badge
        variant="outline"
        className="border-green-600/20 bg-green-500/10 text-green-700 dark:text-green-400"
      >
        ok
      </Badge>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Badge
        variant="outline"
        className="border-destructive/20 bg-destructive/10 text-destructive"
      >
        error
      </Badge>
      <span
        title={call.error ?? undefined}
        className="max-w-60 truncate text-muted-foreground"
      >
        {call.error}
      </span>
    </div>
  );
}
