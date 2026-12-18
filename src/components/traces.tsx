import { connection } from "next/server";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth";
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
 * then the spend by tenant and by prompt version, then the newest calls.
 * Admins only: anyone else goes to sign in, or gets the not-found page.
 */
export async function Traces() {
  await requireAdmin("/admin/traces");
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
      <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, value]) => (
          <Card key={label} className="gap-1 px-(--card-spacing)">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
          </Card>
        ))}
      </dl>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section
          id="spend-by-tenant"
          title="Spend by tenant"
          columns={["Tenant", "Calls", "Spend"]}
        >
          {summary.tenants.map(({ tenant, calls, dollars }) => (
            <TableRow key={tenant}>
              <TableCell>{tenant}</TableCell>
              <TableCell>{calls}</TableCell>
              <TableCell>{money(dollars)}</TableCell>
            </TableRow>
          ))}
        </Section>
        <Section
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
        </Section>
      </div>

      <Section
        id="latest-calls"
        title="Latest calls"
        columns={[
          "When (UTC)",
          "Tenant",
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
            <TableCell title={call.tenant} className="max-w-40 truncate">
              {call.tenant}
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
      </Section>
    </>
  );
}

/** A titled table, scrolled sideways when it's wider than the page. */
function Section({
  id,
  title,
  columns,
  children,
}: {
  id: string;
  title: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <h2 id={id} className="text-sm font-medium text-muted-foreground">
        {title}
      </h2>
      <Table className="tabular-nums">
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableHead key={column}>{column}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </section>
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
