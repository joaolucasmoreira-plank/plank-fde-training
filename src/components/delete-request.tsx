import { Trash2 } from "lucide-react";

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
import { deleteRequest } from "@/lib/requests/actions";

/**
 * A Delete link that asks before it deletes the request for good, then
 * opens the list.
 */
export function DeleteRequest({ id, title }: { id: string; title: string }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger className="-mr-1 inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md px-1 text-sm font-medium text-destructive transition-colors hover:text-destructive/80 focus-visible:ring-[3px] focus-visible:ring-destructive/30 focus-visible:outline-none">
        <Trash2 aria-hidden className="size-4" />
        Delete
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this request?</AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            “{title}” will be deleted for good. This can’t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <form action={deleteRequest.bind(null, id)}>
            <PendingButton variant="destructive" className="w-full">
              Delete request
            </PendingButton>
          </form>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
