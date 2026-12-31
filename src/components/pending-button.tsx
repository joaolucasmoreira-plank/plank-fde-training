"use client";

import { Loader2 } from "lucide-react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";

/**
 * A submit button that is disabled while its form's action runs. Given a
 * `busy` label, it shows that with a spinner meanwhile, in place of its
 * children. In a form with several, only the one pressed does: give each a
 * `name` and `value`.
 */
export function PendingButton({
  busy,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "type" | "disabled"> & {
  busy?: React.ReactNode;
}) {
  const { pending, data } = useFormStatus();
  const pressed =
    pending && (!props.name || data.get(props.name) === props.value);
  return (
    <Button {...props} type="submit" disabled={pending}>
      {pressed && busy !== undefined ? (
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
