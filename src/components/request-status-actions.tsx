import { PendingButton } from "@/components/pending-button";
import { changeStatus } from "@/lib/requests/actions";
import { statuses, type Status } from "@/lib/requests/schema";

const actionLabel: Record<Status, string> = {
  open: "Reopen",
  in_progress: "Mark in progress",
  done: "Mark done",
};

/** One button per status the request isn't in, each moving it there. */
export function RequestStatusActions({
  id,
  status,
}: {
  id: string;
  status: Status;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {statuses
        .filter((other) => other !== status)
        .map((other) => (
          <form key={other} action={changeStatus.bind(null, id, other)}>
            <PendingButton variant="outline">
              {actionLabel[other]}
            </PendingButton>
          </form>
        ))}
    </div>
  );
}
