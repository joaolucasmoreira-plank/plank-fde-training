"use client";

import { cn } from "cn";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { buttonVariants } from "@/components/ui/button";
import { entityLinks } from "@/lib/entity-links";

/** The admin sections, in the order the side navigation lists them. */
export const adminSections = [
  { href: "/admin/overview", label: "Overview" },
  { href: "/admin/inbox", label: "Inbox" },
  { href: "/admin/traces", label: "Traces" },
  { href: "/admin/prompts", label: "Prompts" },
  { href: "/admin/evals", label: "Evals" },
  { href: "/admin/tickets", label: "Tickets" },
  { href: "/admin/assistant", label: "Assistant" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/settings", label: "Settings" },
  ...entityLinks.admin,
];

/** Links to each admin section, highlighting the one being viewed. */
export function AdminNav() {
  const pathname = usePathname();

  return (
    <ul className="flex flex-wrap gap-1 md:flex-col md:flex-nowrap">
      {adminSections.map(({ href, label }) => {
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <li key={href}>
            <Link
              href={href}
              aria-current={current ? "page" : undefined}
              className={cn(
                buttonVariants({ variant: "ghost" }),
                "w-full justify-start",
                current && "bg-muted",
              )}
            >
              {label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
