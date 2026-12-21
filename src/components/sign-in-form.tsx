"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signIn, type SignInState } from "@/lib/auth-actions";

const start: SignInState = { step: "email" };

/**
 * A submit button of one of the forms. Every button waits while any form of the
 * page does (`busy`), but only the form that sends a code says what it does.
 */
function Submit({
  busy,
  label,
  working,
  link,
}: {
  busy: boolean;
  label: string;
  working?: string;
  link?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      disabled={busy}
      variant={link ? "link" : undefined}
      className={link ? "px-0" : undefined}
    >
      {pending && working ? working : label}
    </Button>
  );
}

/**
 * Asks for an email, then for the code sent to it. `next` is the page to open
 * once signed in.
 */
export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signIn, start);
  const error = state.error ? (
    <p id="sign-in-error" role="alert" className="text-sm text-destructive">
      {state.error}
    </p>
  ) : null;
  const described = state.error ? "sign-in-error" : undefined;

  if (state.step === "code") {
    return (
      <div className="flex flex-col gap-5">
        <form action={action} className="flex flex-col gap-5" noValidate>
          <p className="text-sm text-muted-foreground">
            If {state.email} can sign in, a 6-digit code is on its way there. It
            expires in a few minutes.
          </p>
          <input type="hidden" name="email" value={state.email} />
          <input type="hidden" name="next" value={next} />
          <div className="flex flex-col gap-2">
            <Label htmlFor="code">Code</Label>
            <Input
              // Keyed by the error, so a wrong code clears for the next try.
              key={state.error}
              id="code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              pattern="\d{6}"
              required
              autoFocus
              aria-invalid={state.error ? true : undefined}
              aria-describedby={described}
            />
            {error}
          </div>
          <div>
            <Submit busy={pending} label="Sign in" working="Signing in…" />
          </div>
        </form>
        <div className="flex flex-wrap gap-x-6">
          <form action={action}>
            <input type="hidden" name="email" value={state.email} />
            <Submit busy={pending} label="Send a new code" link />
          </form>
          <form action={action}>
            <input type="hidden" name="email" value={state.email} />
            <input type="hidden" name="change" value="" />
            <Submit busy={pending} label="Use a different email" link />
          </form>
        </div>
      </div>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          defaultValue={state.email}
          maxLength={254}
          required
          aria-invalid={state.error ? true : undefined}
          aria-describedby={described}
        />
        {error}
      </div>
      <div>
        <Submit busy={pending} label="Send code" working="Sending…" />
      </div>
    </form>
  );
}
