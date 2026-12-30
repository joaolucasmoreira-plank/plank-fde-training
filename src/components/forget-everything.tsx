import { customer } from "@/lib/customer";
import { PendingButton } from "@/components/pending-button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { forgetEverything } from "@/lib/memory-actions";

/**
 * A Forget everything button that asks before WorkBot forgets everything it
 * keeps about the person, as deleting a request does.
 */
export function ForgetEverything() {
  return (
    <AlertDialog>
      <AlertDialogTrigger
        className={buttonVariants({ variant: "outline", className: "w-fit" })}
      >
        Forget everything
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Forget everything?</AlertDialogTitle>
          <AlertDialogDescription>
            {customer.assistant} will forget everything it remembers about you.
            This can’t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <form action={forgetEverything}>
            <PendingButton variant="destructive" className="w-full">
              Forget everything
            </PendingButton>
          </form>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
