import { RefreshCw, ScanSearch } from "lucide-react";
import { connection } from "next/server";

import { AdminCards, AdminSection } from "@/components/admin-section";
import { SyncButton } from "@/components/sync-button";
import { Badge } from "@/components/ui/badge";
import { TableCell, TableRow } from "@/components/ui/table";
import { UtcTime } from "@/components/utc-time";
import { requireUser } from "@/lib/auth";
import { listContacts } from "@/lib/contacts";
import { pageReads } from "@/lib/page-cache";
import { reconcileNow, syncNow } from "@/lib/ticket-actions";
import {
  freshness,
  lastSync,
  listTickets,
  type Ticket,
  ticketSource,
} from "@/lib/tickets";

const none = "—";
/** Where a contact was first seen, in words. */
const places = {
  github: "GitHub",
  invoice: "An invoice",
  email: "An email",
  letter: "A letter",
  job: "A job posting",
};
const counted = (count: number, thing: string) =>
  `${count.toLocaleString("en-US")} ${thing}${count === 1 ? "" : "s"}`;

/** A time in the largest unit it fills: 2 s, 1 min, 3 h. */
function duration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

/**
 * The customer's tickets and WorkBot's requests, the newest change first,
 * with the rules that changed each, and the contacts, under how many there are,
 * how far behind GitHub the copy runs, how often a kept web page was used, and
 * the buttons that bring the copy up to date. Admins only: anyone else goes to sign in,
 * or gets the not-found page.
 */
export async function Tickets() {
  await requireUser("/admin/tickets", "admin");
  await connection();
  const source = ticketSource();
  const [tickets, contacts, pulledAt, copy, pages] = await Promise.all([
    listTickets(),
    listContacts(),
    source ? lastSync(source) : null,
    freshness(),
    pageReads(),
  ]);

  const nothingFound = copy.missed + copy.gone === 0 && !copy.reconciled;
  const cards = [
    [
      "In the one shape",
      counted(copy.tickets, "ticket"),
      counted(copy.contacts, "contact"),
    ],
    [
      "Behind by webhook, median",
      copy.webhook === null ? none : duration(copy.webhook),
      copy.webhook === null && copy.pull === null
        ? "Nothing logged in 7 days"
        : `${copy.pull === null ? "nothing" : duration(copy.pull)} by pull, in 7 days`,
    ],
    [
      "Reconciliation found",
      nothingFound ? none : `${copy.missed} missed`,
      nothingFound
        ? "Hasn't run in the last day"
        : `${copy.gone} gone, in the last day`,
    ],
    [
      "Page cache",
      pages.reads === 0
        ? none
        : `${Math.round((100 * pages.hits) / pages.reads)}% hits`,
      pages.reads === 0
        ? "No pages read in 24 hours"
        : `${counted(pages.reads, "read")}, ${pages.stale} stale, median age ${pages.age === null ? none : duration(pages.age)}, in 24 hours`,
    ],
  ] as const;

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SyncButton action={syncNow} busy="Syncing…">
          <RefreshCw aria-hidden />
          Sync now
        </SyncButton>
        {source && (
          <SyncButton action={reconcileNow} busy="Reconciling…">
            <ScanSearch aria-hidden />
            Reconcile now
          </SyncButton>
        )}
        <p className="text-sm text-muted-foreground tabular-nums">
          {!source ? (
            "No ticketing system is connected, so only requests are here."
          ) : pulledAt ? (
            <>
              Last pulled <UtcTime iso={pulledAt} seconds />
            </>
          ) : (
            "Not pulled yet"
          )}
        </p>
      </div>

      <AdminCards cards={cards} />

      {tickets.length === 0 ? (
        <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed px-6 py-12 text-center">
          <p className="font-medium">No tickets yet</p>
          <p className="text-sm text-muted-foreground">
            Requests show up here as people file them, and tickets after a sync.
          </p>
        </div>
      ) : (
        <AdminSection
          id="tickets"
          title="Tickets"
          columns={[
            "Ticket",
            "Team",
            "State",
            "Assignee",
            "Labels",
            "Rules",
            "Changed",
          ]}
        >
          {tickets.map((ticket) => (
            <TicketRow key={ticket.id} ticket={ticket} />
          ))}
        </AdminSection>
      )}

      {contacts.length > 0 && (
        <AdminSection
          id="contacts"
          title="Contacts"
          columns={["Name", "Company", "Email", "Phone", "Seen in"]}
        >
          {contacts.map(
            ({ id, name, company, companyGuessed, email, phone, seen }) => (
              <TableRow key={id}>
                <TableCell className="min-w-40 whitespace-normal">
                  {name ?? none}
                </TableCell>
                <TableCell className="min-w-40 whitespace-normal text-muted-foreground">
                  {company ?? none}
                  {companyGuessed && " (a guess)"}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {email ?? none}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {phone ?? none}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {places[seen]}
                </TableCell>
              </TableRow>
            ),
          )}
        </AdminSection>
      )}
    </>
  );
}

function TicketRow({ ticket }: { ticket: Ticket }) {
  const github = ticket.source === "github";
  return (
    <TableRow>
      <TableCell className="min-w-56 whitespace-normal">
        <span className="font-mono text-xs text-muted-foreground">
          {github ? `#${ticket.id.split("#")[1]}` : "request"}
        </span>{" "}
        <a
          href={ticket.link}
          {...(github && { target: "_blank", rel: "noreferrer" })}
          className="underline-offset-4 hover:underline"
        >
          {ticket.title}
        </a>
      </TableCell>
      <TableCell className="text-muted-foreground">
        {ticket.team ?? none}
      </TableCell>
      <TableCell>
        <Badge variant={ticket.state === "open" ? "default" : "secondary"}>
          {ticket.state}
        </Badge>
      </TableCell>
      <TableCell className="text-muted-foreground">
        {ticket.assignee ?? none}
      </TableCell>
      <TableCell className="whitespace-normal text-muted-foreground">
        {ticket.labels.join(", ") || none}
      </TableCell>
      <TableCell className="font-mono text-xs text-muted-foreground">
        {ticket.changes.map(({ rule }) => rule).join(", ") || none}
      </TableCell>
      <TableCell className="text-muted-foreground">
        <UtcTime iso={ticket.updatedAt} />
      </TableCell>
    </TableRow>
  );
}
