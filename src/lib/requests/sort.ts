import { filterParams, type Filters } from "./filter";
import { teamLabels } from "../customer";
import { priorities, statuses } from "./options";
import type { WorkRequest } from "./model";

export const sortKeys = ["title", "team", "priority", "status"] as const;
export type SortKey = (typeof sortKeys)[number];
export type SortDirection = "asc" | "desc";
export type Sort = { key: SortKey; dir: SortDirection };

/**
 * The direction of a column's first click: A to Z for text, the most
 * severe priority first, and status in the order work moves (open first).
 */
const firstDirection: Record<SortKey, SortDirection> = {
  title: "asc",
  team: "asc",
  priority: "desc",
  status: "asc",
};

/** One collator for every comparison: case-insensitive, numbers read as numbers. */
const text = new Intl.Collator("en", { sensitivity: "base", numeric: true })
  .compare;

/** Ascending order for each column. Priority and status go by rank. */
const compare: Record<SortKey, (a: WorkRequest, b: WorkRequest) => number> = {
  title: (a, b) => text(a.title, b.title),
  team: (a, b) => text(teamLabels[a.team], teamLabels[b.team]),
  priority: (a, b) =>
    priorities.indexOf(a.priority) - priorities.indexOf(b.priority),
  status: (a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status),
};

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/** The sort in the URL, or null (newest first) if it is missing or unknown. */
export function parseSort(params: {
  sort?: string | string[];
  dir?: string | string[];
}): Sort | null {
  const key = sortKeys.find((option) => option === first(params.sort));
  if (!key) return null;
  const dir = first(params.dir);
  return {
    key,
    dir: dir === "asc" || dir === "desc" ? dir : firstDirection[key],
  };
}

/**
 * The requests in the chosen order. Expects them newest first, and keeps
 * that order between requests that tie, because the sort is stable.
 */
export function sortRequests(requests: WorkRequest[], sort: Sort | null) {
  if (!sort) return requests;
  const sign = sort.dir === "asc" ? 1 : -1;
  return requests.toSorted((a, b) => sign * compare[sort.key](a, b));
}

/**
 * The link a column heading points at: reverses the active column, else
 * starts it. Keeps any filters set.
 */
export function sortHref(
  key: SortKey,
  current: Sort | null,
  filters: Filters = {},
) {
  const dir =
    current?.key === key
      ? current.dir === "asc"
        ? "desc"
        : "asc"
      : firstDirection[key];
  return `?${new URLSearchParams([["sort", key], ["dir", dir], ...filterParams(filters)])}`;
}
