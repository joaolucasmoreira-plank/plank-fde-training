import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { OutsideChat } from "./outside-chat";

const segment = vi.hoisted(() => vi.fn<() => string | null>());
vi.mock("next/navigation", () => ({ useSelectedLayoutSegment: segment }));

it.each([
  ["chat", ""],
  [null, "footer"], // the home page
  ["requests", "footer"],
  ["admin", "footer"],
])("on the %s segment, shows %j", (name, shown) => {
  segment.mockReturnValue(name);

  expect(renderToStaticMarkup(<OutsideChat>footer</OutsideChat>)).toBe(shown);
});
