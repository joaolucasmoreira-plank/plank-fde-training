import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

/** A row of cards, each a label over its number, with a line under it if there's a hint. */
export function AdminCards({
  cards,
}: {
  cards: readonly (readonly [label: string, value: ReactNode, hint?: string])[];
}) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(([label, value, hint]) => (
        <Card key={label} className="gap-1 px-(--card-spacing)">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
          {hint && <dd className="text-sm text-muted-foreground">{hint}</dd>}
        </Card>
      ))}
    </dl>
  );
}

/** A titled table, scrolled sideways when it's wider than the page. */
export function AdminSection({
  id,
  title,
  columns,
  aside,
  before,
  children,
}: {
  id: string;
  title: string;
  columns: readonly string[];
  /** Shown across from the title. */
  aside?: ReactNode;
  /** Shown between the title and the table. */
  before?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex items-end justify-between gap-4">
        <h2 id={id} className="text-sm font-medium text-muted-foreground">
          {title}
        </h2>
        {aside}
      </div>
      {before}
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
