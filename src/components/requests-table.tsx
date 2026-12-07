import Link from "next/link";

import {
  PriorityBadge,
  StatusBadge,
  TeamBadge,
} from "@/components/request-tags";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Request } from "@/lib/requests/schema";

/** Every request in a table, or a prompt to submit the first one. */
export function RequestsTable({ requests }: { requests: Request[] }) {
  if (requests.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-lg border border-dashed px-6 py-12 text-center">
        <div className="flex flex-col gap-1">
          <p className="font-medium">No requests yet</p>
          <p className="text-sm text-muted-foreground">
            Submitted requests show up here.
          </p>
        </div>
        <Link
          href="/requests/new"
          className={buttonVariants({ variant: "outline" })}
        >
          New request
        </Link>
      </div>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Request</TableHead>
          <TableHead>Team</TableHead>
          <TableHead>Priority</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {requests.map((request) => (
          <TableRow key={request.id}>
            <TableCell className="min-w-48 font-medium whitespace-normal">
              {request.title}
            </TableCell>
            <TableCell>
              <TeamBadge team={request.team} />
            </TableCell>
            <TableCell>
              <PriorityBadge priority={request.priority} />
            </TableCell>
            <TableCell>
              <StatusBadge status={request.status} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
