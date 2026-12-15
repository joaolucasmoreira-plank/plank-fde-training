import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

describe("in plain Node, as the terminal's agents run", () => {
  it("loads the browser and its bounds", async () => {
    const script = `
      const { chromeBrowser, bounds } = await import("./src/lib/browser-agent.ts");
      console.log(typeof chromeBrowser, typeof bounds);
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--input-type=module",
        "--eval",
        script,
      ],
      { cwd: process.cwd() },
    );

    expect(stdout).toBe("function function\n");
  });
});
