import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireUser } from "@/lib/auth";
import { customer } from "@/lib/customer";
import { adminEmails } from "@/lib/people";
import { changeRole } from "@/lib/role-actions";
import { heldRoles } from "@/lib/roles";

// With the year, since a role can be held for years.
const when = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1);

/** Every admin with the roles they hold, and a button to give or remove each. Admins only. */
export async function RolesCard() {
  await requireUser("/admin/settings", "admin");
  const admins = await adminEmails();
  const held = await heldRoles(admins);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Roles</CardTitle>
        <CardDescription>
          Who reviews what. While nobody holds a role, every admin does its
          reviews.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {admins.flatMap((email) =>
            customer.roles.map(({ id, name }) => {
              const given = held.find(
                (one) => one.email === email && one.role === id,
              );
              return (
                <li
                  key={`${email} ${id}`}
                  className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="font-medium break-words">{email}</p>
                    <p className="text-sm break-words text-muted-foreground">
                      {given ? (
                        <>
                          {capitalized(name)}, given by {given.givenBy} on{" "}
                          <time dateTime={given.givenAt}>
                            {when.format(new Date(given.givenAt))} UTC
                          </time>
                        </>
                      ) : (
                        `Not a ${name}`
                      )}
                    </p>
                  </div>
                  <form action={changeRole}>
                    <input type="hidden" name="email" value={email} />
                    <input type="hidden" name="role" value={id} />
                    <Button
                      type="submit"
                      name="change"
                      value={given ? "remove" : "give"}
                      variant="outline"
                      size="sm"
                      aria-label={`${given ? "Remove" : "Make"} ${email} ${given ? "as " : ""}${name}`}
                    >
                      {given ? `Remove ${name}` : `Make ${name}`}
                    </Button>
                  </form>
                </li>
              );
            }),
          )}
        </ul>
      </CardContent>
    </Card>
  );
}
