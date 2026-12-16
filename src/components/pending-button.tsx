"use client";

import { Loader2 } from "lucide-react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";

/**
 * A submit button that is disabled while its form's action runs. Given a
 * `busy` label, it shows that with a spinner meanwhile, in place of its
 * children.
 */
export function PendingButton({
  busy,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "type" | "disabled"> & {
  busy?: React.ReactNode;
}) {
  const { pending } = useFormStatus();
  return (
    <Button {...props} type="submit" disabled={pending}>
      {pending && busy !== undefined ? (
        <>
          <Loader2 aria-hidden className="animate-spin" />
          {busy}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
