import Link from "next/link";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Owner } from "@/lib/knowledge";

/** A row: the document's title, linking to its page, its owner and date. */
type DocumentRow = {
  href: string;
  title: string;
  owner: Owner;
  updated: string;
};

/** Knowledge base documents with their owners and the dates they last changed. */
export function DocumentsTable({
  heading,
  documents,
}: {
  /** The first column's heading, such as "Policy". */
  heading: string;
  documents: DocumentRow[];
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{heading}</TableHead>
          <TableHead>Owner</TableHead>
          <TableHead>Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {documents.map((document) => (
          <TableRow key={document.href}>
            <TableCell className="min-w-48 font-medium whitespace-normal">
              <Link
                href={document.href}
                className="underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
              >
                {document.title}
              </Link>
            </TableCell>
            <TableCell>{document.owner}</TableCell>
            <TableCell className="text-muted-foreground tabular-nums">
              <time dateTime={document.updated}>{document.updated}</time>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
