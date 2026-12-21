"use client";

import type { ReactNode } from "react";

import { clearConversations } from "@/lib/conversations";

/**
 * The sign-out form. When it's submitted, it first removes the person's
 * conversations from this browser, then the Server Action signs out. Without
 * JavaScript the action still runs, and the conversations stay.
 */
export function SignOutForm({
  action,
  email,
  children,
}: {
  action: () => void | Promise<void>;
  email: string;
  children: ReactNode;
}) {
  return (
    <form action={action} onSubmit={() => clearConversations(email)}>
      {children}
    </form>
  );
}
