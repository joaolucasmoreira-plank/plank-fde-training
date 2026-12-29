import { connection } from "next/server";

import { SyncButton } from "@/components/sync-button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { UtcTime } from "@/components/utc-time";
import { requireAdmin } from "@/lib/auth";
import { lastSync, listTickets, ticketSource } from "@/lib/tickets";

/**
 * Our copy of the customer's tickets, the newest change first, under a button
 * that pulls them now and the time of the last complete pull. Admins only:
 * anyone else goes to sign in, or gets the not-found page.
 */
export async function Tickets() {
  await requireAdmin("/admin/tickets");
  await connection();
  const source = ticketSource();
  if (!source) {
    return (
      <Empty
        title="No ticketing system is connected"
        hint="WorkBot needs a GitHub repository and a token to copy its tickets."
      />
    );
  }
  const [tickets, pulledAt] = await Promise.all([
    listTickets(),
    lastSync(source),
  ]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SyncButton />
        <p className="text-sm text-muted-foreground tabular-nums">
          {pulledAt ? (
            <>
              Last pulled <UtcTime iso={pulledAt} seconds />
            </>
          ) : (
            "Not pulled yet"
          )}
        </p>
      </div>

      {tickets.length === 0 ? (
        <Empty
          title="No tickets yet"
          hint="Tickets show up here after a sync finds them."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Ticket</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Assignee</TableHead>
              <TableHead>Labels</TableHead>
              <TableHead>Changed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tickets.map((ticket) => (
              <TableRow key={ticket.id}>
                <TableCell className="min-w-56 whitespace-normal">
                  <span className="font-mono text-xs text-muted-foreground">
                    #{ticket.id.split("#")[1]}
                  </span>{" "}
                  <a
                    href={ticket.link}
                    target="_blank"
                    rel="noreferrer"
                    className="underline-offset-4 hover:underline"
                  >
                    {ticket.title}
                  </a>
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{ticket.state}</Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {ticket.assignee ?? "—"}
                </TableCell>
                <TableCell className="whitespace-normal text-muted-foreground">
                  {ticket.labels.join(", ")}
                </TableCell>
                <TableCell className="text-muted-foreground tabular-nums">
                  <UtcTime iso={ticket.updatedAt} seconds />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

function Empty({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed px-6 py-12 text-center">
      <p className="font-medium">{title}</p>
      <p className="text-sm text-muted-foreground">{hint}</p>
    </div>
  );
}
