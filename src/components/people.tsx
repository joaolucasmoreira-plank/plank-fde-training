import { connection } from "next/server";

import { AdminSection } from "@/components/admin-section";
import { AddPersonForm, PersonForm } from "@/components/people-forms";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireUser } from "@/lib/auth";
import { listPeople } from "@/lib/people";

/** Who can sign in: a form that adds someone, then everyone, by name. Admins only. */
export async function People() {
  await requireUser("/admin/users", "admin");
  await connection();
  const people = await listPeople();
  return (
    <>
      <AddPersonForm />
      <div className="group/people">
        <AdminSection
          id="people"
          title="Everyone who can sign in"
          columns={["Name", "Email", "Level"]}
          before={
            <p
              role="status"
              className="hidden rounded-md border border-dashed px-3 py-2 text-sm group-has-data-unsaved/people:block"
            >
              There are unsaved changes. Press Save on each changed row.
            </p>
          }
        >
          {people.map(({ email, name, level }) => (
            <TableRow key={email}>
              <TableCell className="max-w-60 min-w-28 font-medium break-words whitespace-normal">
                {name}
              </TableCell>
              <TableCell className="text-muted-foreground">{email}</TableCell>
              <TableCell>
                <PersonForm key={level} email={email} level={level} />
              </TableCell>
            </TableRow>
          ))}
        </AdminSection>
      </div>
    </>
  );
}
