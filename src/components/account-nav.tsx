import { cn } from "cn";
import Link from "next/link";

import { AccountMenu } from "@/components/account-menu";
import { SignOutForm } from "@/components/sign-out-form";
import { buttonVariants } from "@/components/ui/button";
import { currentUser } from "@/lib/auth";
import { signOut } from "@/lib/auth-actions";
import { entityLinks } from "@/lib/entity-links";
import { atLeast } from "@/lib/levels";

// Tighter on phones, so the logo and the link fit a 320px screen.
const navLink = cn(buttonVariants({ variant: "ghost" }), "px-2 sm:px-2.5");

const menuItem = cn(
  buttonVariants({ variant: "ghost" }),
  "w-full justify-start font-normal",
);

/**
 * The header's links, which depend on who's signed in: only Sign in for a
 * visitor; for a signed-in person, a menu under their name and level with
 * Requests, Policies, Knowledge base, the entities open to everyone, Settings
 * and Sign out, with Chat, Voice and Dashboards for agents and admins, and
 * Admin for admins.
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
  const agent = atLeast(user.level, "agent");
  return (
    <AccountMenu label={`${user.name} · ${user.level}`} title={user.email}>
      <p className="truncate px-2.5 py-1.5 text-xs text-muted-foreground">
        {user.email}
      </p>
      {agent && (
        <Link href="/chat" className={menuItem}>
          Chat
        </Link>
      )}
      <Link href="/requests" className={menuItem}>
        Requests
      </Link>
      {agent && (
        <Link href="/voice" className={menuItem}>
          Voice
        </Link>
      )}
      <Link href="/policies" className={menuItem}>
        Policies
      </Link>
      <Link href="/knowledge" className={menuItem}>
        Knowledge base
      </Link>
      {agent && (
        <Link href="/dashboards" className={menuItem}>
          Dashboards
        </Link>
      )}
      {entityLinks.user.map(({ href, label }) => (
        <Link key={href} href={href} className={menuItem}>
          {label}
        </Link>
      ))}
      {user.level === "admin" ? (
        <Link href="/admin" className={menuItem}>
          Admin
        </Link>
      ) : null}
      <Link href="/settings" className={menuItem}>
        Settings
      </Link>
      <div role="separator" className="-mx-1 my-1 h-px bg-border" />
      <SignOutForm action={signOut} email={user.email}>
        <button type="submit" className={menuItem}>
          Sign out
        </button>
      </SignOutForm>
    </AccountMenu>
  );
}
