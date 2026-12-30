import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { SignInForm } from "@/components/sign-in-form";
import { currentUser } from "@/lib/auth";
import { safeNext } from "@/lib/auth-paths";
import { config } from "@/lib/config";

export const metadata: Metadata = {
  title: "Sign in",
  description: `Sign in to ${customer.assistant} with a code sent to your email.`,
};

/** Someone already signed in goes straight on to `next`. */
async function SignIn({
  searchParams,
}: {
  searchParams: PageProps<"/sign-in">["searchParams"];
}) {
  const next = safeNext((await searchParams).next);
  if (await currentUser()) redirect(next);
  if (!config.neonAuth) {
    return (
      <p className="text-muted-foreground">
        Sign-in isn&apos;t set up on this copy of {customer.assistant}.
      </p>
    );
  }
  return <SignInForm next={next} />;
}

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-8 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-muted-foreground">
          We&apos;ll email you a code. No password needed.
        </p>
      </div>
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <SignIn searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
