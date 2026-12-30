import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { catalog, catalogOf, catalogRules } from "./catalog";
import { customer, teams } from "./customer";
import { priorities } from "./requests/options";

const components = catalog.data.components;
type Name = keyof typeof components;

function props(name: Name) {
  return components[name].props as z.ZodObject;
}

const names: Name[] = [
  "Page",
  "Stack",
  "Grid",
  "Card",
  "Heading",
  "Text",
  "Metric",
  "Progress",
  "Badge",
  "Alert",
  "Link",
  "Table",
  "BarChart",
  "LineChart",
  "PieChart",
  "Timeline",
  "Tabs",
  "Form",
  "Input",
  "Textarea",
  "Select",
  "Checkbox",
  "Button",
];

const full = catalogOf({ ...customer, teams });

describe("catalog", () => {
  it("has the 23 components and the submit_request action", () => {
    expect(catalog.componentNames).toEqual(names);
    expect(catalog.actionNames).toEqual(["submit_request"]);
  });

  it("has at least 15 components", () => {
    expect(catalog.componentNames.length).toBeGreaterThanOrEqual(15);
  });

  it("gives every component a description", () => {
    for (const name of names) {
      expect(components[name].description.length, name).toBeGreaterThan(20);
    }
  });

  it("makes no prop optional, so the model sends every one", () => {
    for (const name of names) {
      for (const [key, field] of Object.entries(props(name).shape)) {
        expect(field.safeParse(undefined).success, `${name}.${key}`).toBe(
          false,
        );
      }
    }
  });

  it("takes null for the props that may be empty", () => {
    expect(
      props("Card").safeParse({ title: null, description: null }).success,
    ).toBe(true);
    expect(
      props("Input").safeParse({
        label: "Title",
        value: null,
        placeholder: null,
        error: null,
      }).success,
    ).toBe(true);
    expect(
      props("Alert").safeParse({
        title: "Heads up",
        description: null,
        tone: "info",
      }).success,
    ).toBe(true);
  });

  it("takes the selected tab as Tabs' value, so state can hold it", () => {
    expect(
      props("Tabs").safeParse({ labels: ["Teams", "Priorities"], value: null })
        .success,
    ).toBe(true);
    expect(components.Tabs.description).toContain("$bindState");
  });

  it("refuses a missing prop", () => {
    expect(props("Card").safeParse({ title: "Spend" }).success).toBe(false);
  });

  it.each(["neutral", "info", "success", "warning", "danger"])(
    "takes the badge tone %s",
    (tone) => {
      expect(props("Badge").safeParse({ text: "Open", tone }).success).toBe(
        true,
      );
    },
  );

  it("refuses a tone outside the list for badges and alerts", () => {
    expect(
      props("Badge").safeParse({ text: "Open", tone: "red" }).success,
    ).toBe(false);
    expect(
      props("Alert").safeParse({
        title: "Done",
        description: null,
        tone: "neutral",
      }).success,
    ).toBe(false);
  });

  it("takes 2 to 4 grid columns, and nothing else", () => {
    const grid = (columns: number) =>
      props("Grid").safeParse({ columns, gap: null }).success;
    expect([1, 2, 3, 4, 5, 2.5].map(grid)).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it.each(["$1,240", 17])("takes %j as a metric's value", (value) => {
    expect(
      props("Metric").safeParse({ label: "Spend", value, detail: null })
        .success,
    ).toBe(true);
  });

  it("takes the request form's fields as submit_request's params", () => {
    const params = catalog.data.actions.submit_request.params;
    expect(
      params.safeParse({ title: "New laptop", details: "Mine broke." }).success,
    ).toBe(true);
    expect(
      params.safeParse({ title: "", details: "Mine broke." }).success,
    ).toBe(false);
  });

  it("defaults team and priority when submit_request leaves them out", () => {
    const { params } = full.data.actions.submit_request;
    expect(
      params.parse({ title: "New laptop", details: "Mine broke." }),
    ).toMatchObject({ team: "operations", priority: "normal" });
  });

  it("checks the team only when it's built with the teams", () => {
    const request = { title: "Chairs", details: "Two.", team: "legal" };
    const accepts = (built: typeof catalog) =>
      built.data.actions.submit_request.params.safeParse(request).success;
    expect(accepts(full)).toBe(false);
    expect(accepts(catalog)).toBe(true);
    expect(catalog.prompt()).not.toContain("finance");
  });

  describe("prompt", () => {
    const prompt = catalog.prompt();

    it("names the main components and the submit_request action", () => {
      for (const name of [
        "Page",
        "Card",
        "Metric",
        "Table",
        "Form",
        "Button",
      ]) {
        expect(prompt).toContain(`- ${name}: {`);
      }
      expect(prompt).toContain("- submit_request:");
    });

    it.each(names)("lists %s with its props", (name) => {
      const line = prompt
        .split("\n")
        .find((line) => line.startsWith(`- ${name}: {`));
      expect(line).toBeDefined();
      for (const key of Object.keys(props(name).shape)) {
        expect(line).toMatch(new RegExp(`[{,] ${key}\\??:`));
      }
    });
  });

  describe("the prompt with the teams and the rules", () => {
    const prompt = full.prompt({ customRules: catalogRules });

    it("is the catalog's prompt plus the rules on null props", () => {
      expect(prompt).toContain("- Page: {");
      for (const rule of catalogRules) expect(prompt).toContain(rule);
    });

    it("tells the model to show what submit_request wrote to /submission", () => {
      for (const path of [
        "/submission/message",
        "/submission/tone",
        "/submission/status",
        "/submission/link",
        "/submission/errors/<param>",
      ]) {
        expect(prompt).toContain(`{ "$state": "${path}"`);
      }
      expect(prompt).toContain('"eq": "filed"');
    });

    it("gives each form field an error and Link a path", () => {
      for (const name of ["Input", "Textarea", "Select"] as const) {
        expect(Object.keys(props(name).shape)).toContain("error");
      }
      expect(Object.keys(props("Link").shape)).toEqual(["text", "href"]);
    });

    it("lists every team and priority submit_request accepts", () => {
      const line = prompt
        .split("\n")
        .find((line) => line.startsWith("- submit_request:"));
      for (const value of [...teams, ...priorities]) {
        expect(line).toContain(`"${value}"`);
      }
    });
  });
});
