import { cn } from "cn";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { currentUser } from "@/lib/auth";
import { signOut } from "@/lib/auth-actions";

// Tighter on phones, so the logo and all the links fit a 320px screen.
const navLink = cn(buttonVariants({ variant: "ghost" }), "px-2 sm:px-2.5");

/**
 * The header's links, which depend on who's signed in: only Sign in for a
 * visitor; Chat, Requests, Policies, Dashboards, Admin for admins, Settings
 * and Sign out for a signed-in person.
 */
export async function AccountNav() {
  const user = await currentUser();
  if (!user) {
    return (
      <Link href="/sign-in" className={navLink}>
        Sign in
      </Link>
    );
  }
  return (
    <>
      <Link href="/chat" className={navLink}>
        Chat
      </Link>
      <Link href="/requests" className={navLink}>
        Requests
      </Link>
      <Link href="/policies" className={navLink}>
        Policies
      </Link>
      <Link href="/dashboards" className={navLink}>
        Dashboards
      </Link>
      {user.admin ? (
        <Link href="/admin" className={navLink}>
          Admin
        </Link>
      ) : null}
      <Link href="/settings" className={navLink}>
        Settings
      </Link>
      <form action={signOut}>
        <button type="submit" className={navLink} title={user.email}>
          Sign out
        </button>
      </form>
    </>
  );
}
