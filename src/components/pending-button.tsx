"use client";

import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";

/** A submit button that is disabled while its form's action runs. */
export function PendingButton(
  props: Omit<React.ComponentProps<typeof Button>, "type" | "disabled">,
) {
  const { pending } = useFormStatus();
  return <Button {...props} type="submit" disabled={pending} />;
}
