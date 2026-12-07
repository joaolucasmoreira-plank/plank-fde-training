import Link from "next/link";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { PolicySummary } from "@/lib/policies";

/** Every policy with its owner and the date it last changed. */
export function PoliciesTable({ policies }: { policies: PolicySummary[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Policy</TableHead>
          <TableHead>Owner</TableHead>
          <TableHead>Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {policies.map((policy) => (
          <TableRow key={policy.slug}>
            <TableCell className="min-w-48 font-medium whitespace-normal">
              <Link
                href={`/policies/${policy.slug}`}
                className="underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
              >
                {policy.title}
              </Link>
            </TableCell>
            <TableCell>{policy.owner}</TableCell>
            <TableCell className="text-muted-foreground tabular-nums">
              <time dateTime={policy.updated}>{policy.updated}</time>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
