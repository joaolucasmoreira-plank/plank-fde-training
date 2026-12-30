import { z } from "zod";

import { teams } from "../customer";
import { statuses } from "./options";
import type { WorkRequest, Status, Team } from "./model";
import type { Sort } from "./sort";

export type Filters = { team?: Team; status?: Status };

/** The first value of a repeated parameter, as `?team=a&team=b` gives an array. */
const firstValue = (value: unknown) =>
  Array.isArray(value) ? value[0] : value;

/** A known option, or undefined (no filter) when it is missing or unknown. */
const option = <const T extends readonly string[]>(values: T) =>
  z.preprocess(firstValue, z.enum(values).optional().catch(undefined));

/**
 * The filters a `/requests` URL can carry. Unknown values are dropped rather
 * than rejected, so a stale or hand-edited link still shows a list.
 */
export const filtersSchema = z.object({
  team: option(teams),
  status: option(statuses),
});

/** The filters in the URL. Parameters other than team and status are ignored. */
export function parseFilters(params: Record<string, unknown>): Filters {
  const { team, status } = filtersSchema.parse(params);
  return {
    ...(team && { team }),
    ...(status && { status }),
  };
}

/** The requests that match every filter set, in the order given. */
export function filterRequests(requests: WorkRequest[], filters: Filters) {
  if (!filters.team && !filters.status) return requests;
  return requests.filter(
    (request) =>
      (!filters.team || request.team === filters.team) &&
      (!filters.status || request.status === filters.status),
  );
}

/** Whether any filter is set. */
export const isFiltered = (filters: Filters) =>
  Boolean(filters.team || filters.status);

/** The filters as search parameters, in a fixed order. */
export function filterParams(filters: Filters): [string, string][] {
  const params: [string, string][] = [];
  if (filters.team) params.push(["team", filters.team]);
  if (filters.status) params.push(["status", filters.status]);
  return params;
}

/**
 * The link a filter option points at: sets or clears one filter, and keeps
 * the other filter and the active sort.
 */
export function filterHref(
  change: Filters,
  current: Filters,
  sort: Sort | null,
) {
  const params = new URLSearchParams(filterParams({ ...current, ...change }));
  if (sort) {
    params.set("sort", sort.key);
    params.set("dir", sort.dir);
  }
  const query = params.toString();
  return query ? `?${query}` : "/requests";
}
