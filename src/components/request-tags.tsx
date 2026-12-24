import { cn } from "cn";
import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  Code,
  Headset,
  Monitor,
  SignalHigh,
  SignalLow,
  SignalMedium,
  TriangleAlert,
  Users,
  UsersRound,
  Wallet,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import type { Priority, Status, Team } from "@/lib/requests/model";
import { teamLabels } from "@/lib/requests/options";

type Display = { label: string; icon: LucideIcon };

/** Icons for common teams. One that isn't here gets a default. */
const teamIcons: Record<string, LucideIcon> = {
  operations: Workflow,
  engineering: Code,
  finance: Wallet,
  people: Users,
  it: Monitor,
  support: Headset,
};

export const teamDisplay: Record<Team, Display> = Object.fromEntries(
  Object.entries(teamLabels).map(([team, label]) => [
    team,
    { label, icon: teamIcons[team] ?? UsersRound },
  ]),
);

/** Colours run from calm to alarming: green, yellow, orange, red. */
export const priorityDisplay: Record<
  Priority,
  Display & { iconClass: string; badgeClass: string }
> = {
  low: {
    label: "Low",
    icon: SignalLow,
    iconClass: "text-green-600 dark:text-green-400",
    badgeClass:
      "border-green-600/20 bg-green-500/10 text-green-700 dark:text-green-400",
  },
  normal: {
    label: "Normal",
    icon: SignalMedium,
    iconClass: "text-yellow-600 dark:text-yellow-400",
    badgeClass:
      "border-yellow-600/20 bg-yellow-500/10 text-yellow-700 dark:text-yellow-400",
  },
  high: {
    label: "High",
    icon: SignalHigh,
    iconClass: "text-orange-600 dark:text-orange-400",
    badgeClass:
      "border-orange-600/20 bg-orange-500/10 text-orange-700 dark:text-orange-400",
  },
  urgent: {
    label: "Urgent",
    icon: TriangleAlert,
    iconClass: "text-red-600 dark:text-red-400",
    badgeClass:
      "border-red-600/20 bg-red-500/10 text-red-700 dark:text-red-400",
  },
};

/** Open is dark so new work stands out; in progress is blue, done green. */
export const statusDisplay: Record<Status, Display & { badgeClass: string }> = {
  open: {
    label: "Open",
    icon: CircleDot,
    badgeClass: "border-transparent bg-primary text-primary-foreground",
  },
  in_progress: {
    label: "In progress",
    icon: CircleDashed,
    badgeClass:
      "border-blue-600/20 bg-blue-500/10 text-blue-700 dark:text-blue-400",
  },
  done: {
    label: "Done",
    icon: CircleCheck,
    badgeClass:
      "border-green-600/20 bg-green-500/10 text-green-700 dark:text-green-400",
  },
};

/** Icon and name of a team, for lists and select options. */
export function TeamLabel({ team }: { team: Team }) {
  const { label, icon: Icon } = teamDisplay[team];
  return (
    <>
      <Icon aria-hidden className="text-muted-foreground" />
      {label}
    </>
  );
}

/** Coloured icon and name of a priority, for lists and select options. */
export function PriorityLabel({ priority }: { priority: Priority }) {
  const { label, icon: Icon, iconClass } = priorityDisplay[priority];
  return (
    <>
      <Icon aria-hidden className={iconClass} />
      {label}
    </>
  );
}

export function TeamBadge({
  team,
  className,
}: {
  team: Team;
  className?: string;
}) {
  return (
    <Badge variant="secondary" className={className}>
      <TeamLabel team={team} />
    </Badge>
  );
}

export function PriorityBadge({
  priority,
  className,
}: {
  priority: Priority;
  className?: string;
}) {
  const { label, icon: Icon, badgeClass } = priorityDisplay[priority];
  return (
    <Badge variant="outline" className={cn(badgeClass, className)}>
      <Icon aria-hidden />
      {label}
    </Badge>
  );
}

export function StatusBadge({
  status,
  className,
}: {
  status: Status;
  className?: string;
}) {
  const { label, icon: Icon, badgeClass } = statusDisplay[status];
  return (
    <Badge variant="outline" className={cn(badgeClass, className)}>
      <Icon aria-hidden />
      {label}
    </Badge>
  );
}
