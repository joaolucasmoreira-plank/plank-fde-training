import { connection } from "next/server";

import { AdminSection } from "@/components/admin-section";
import {
  AddPersonForm,
  LevelForm,
  UnsavedNotice,
} from "@/components/people-forms";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireUser } from "@/lib/auth";
import { listPeople } from "@/lib/people";
import { changePerson } from "@/lib/people-actions";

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
          before={<UnsavedNotice />}
        >
          {people.map(({ email, name, level }) => (
            <TableRow key={email}>
              <TableCell className="max-w-60 min-w-28 font-medium break-words whitespace-normal">
                {name}
              </TableCell>
              <TableCell className="text-muted-foreground">{email}</TableCell>
              <TableCell>
                <LevelForm
                  key={level}
                  action={changePerson}
                  field="email"
                  who={email}
                  level={level}
                />
              </TableCell>
            </TableRow>
          ))}
        </AdminSection>
      </div>
    </>
  );
}
