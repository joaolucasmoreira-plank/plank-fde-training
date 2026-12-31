import { connection } from "next/server";

import { AdminSection } from "@/components/admin-section";
import {
  AddPersonForm,
  LevelForm,
  UnsavedNotice,
} from "@/components/people-forms";
import { PendingButton } from "@/components/pending-button";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireUser } from "@/lib/auth";
import { revokeGitHub } from "@/lib/github-token-actions";
import { connectedTokens } from "@/lib/github-tokens";
import { listPeople } from "@/lib/people";
import { changePerson } from "@/lib/people-actions";

/** Who can sign in: a form that adds someone, then everyone, by name. Admins only. */
export async function People() {
  await requireUser("/admin/users", "admin");
  await connection();
  const [people, connected] = await Promise.all([
    listPeople(),
    connectedTokens(),
  ]);
  const last4 = new Map(connected.map((one) => [one.email, one.last4]));
  return (
    <>
      <AddPersonForm />
      <div className="group/people">
        <AdminSection
          id="people"
          title="Everyone who can sign in"
          columns={["Name", "Email", "Level", "GitHub token"]}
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
              <TableCell>
                {last4.has(email) ? (
                  <form
                    action={revokeGitHub}
                    className="flex items-center gap-2"
                  >
                    <input type="hidden" name="email" value={email} />
                    <span className="font-mono">…{last4.get(email)}</span>
                    <PendingButton
                      variant="ghost"
                      busy="Revoking…"
                      aria-label={`Revoke the GitHub token of ${email}`}
                    >
                      Revoke
                    </PendingButton>
                  </form>
                ) : (
                  <span className="text-muted-foreground">None</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </AdminSection>
      </div>
    </>
  );
}
