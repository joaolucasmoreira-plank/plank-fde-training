import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  PriorityBadge,
  StatusBadge,
  TeamBadge,
  priorityDisplay,
  statusDisplay,
  teamDisplay,
} from "@/components/request-tags";
import { priorities, statuses, teams } from "@/lib/requests/options";

describe("TeamBadge", () => {
  it("shows the capitalized team name with an icon", () => {
    const markup = renderToStaticMarkup(<TeamBadge team="it" />);

    expect(markup).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(markup).toContain("</svg>IT</span>");
  });

  it("has a label and icon for every team", () => {
    for (const team of teams) {
      expect(teamDisplay[team].label).toMatch(/^[A-Z]/);
      expect(teamDisplay[team].icon).toBeDefined();
    }
  });
});

describe("PriorityBadge", () => {
  it.each([
    ["low", "Low", "green"],
    ["normal", "Normal", "yellow"],
    ["high", "High", "orange"],
    ["urgent", "Urgent", "red"],
  ] as const)("shows %s as %s in %s", (priority, label, colour) => {
    const markup = renderToStaticMarkup(<PriorityBadge priority={priority} />);

    expect(markup).toContain(`</svg>${label}</span>`);
    expect(markup).toContain(`text-${colour}-700`);
  });

  it("has a display entry for every priority", () => {
    expect(Object.keys(priorityDisplay)).toEqual([...priorities]);
  });
});

describe("StatusBadge", () => {
  it.each([
    ["open", "Open", "bg-primary"],
    ["in_progress", "In progress", "text-blue-700"],
    ["done", "Done", "text-green-700"],
  ] as const)("shows %s as %s", (status, label, colour) => {
    const markup = renderToStaticMarkup(<StatusBadge status={status} />);

    expect(markup).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(markup).toContain(`</svg>${label}</span>`);
    expect(markup).toContain(colour);
  });

  it("has a display entry for every status", () => {
    expect(Object.keys(statusDisplay)).toEqual([...statuses]);
  });
});
