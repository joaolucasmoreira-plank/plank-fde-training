// Reads a recording on Haiku: run with `pnpm test:live`, never `pnpm test`.
// Chrome draws 3 labeled scenes and ffmpeg joins them, 3 seconds each, since
// not every ffmpeg build has the drawtext filter. Skipped without Chrome or
// ffmpeg. The recording stays at walk.mp4 in the system's temporary folder,
// and its path prints, so `pnpm video <path>` can be tried on it. A run
// costs about a tenth of a cent.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright-core";
import { expect, it } from "vitest";

import { agentModel } from "./investigate";
import { findModel, requestCost } from "./models";
import {
  askRecording,
  describeFrames,
  extractFrames,
  summarize,
  type Usage,
} from "./video";

const hasChrome = await chromium
  .launch({ channel: "chrome", headless: true })
  .then(
    (chrome) => chrome.close().then(() => true),
    () => false,
  );
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const labels = [
  "Invoice INV-4411 approved",
  "Payment sent to Acme Plumbing",
  "Ticket 812 closed",
];
const colors = ["#dbeafe", "#dcfce7", "#fef9c3"];

/** Draws each scene in Chrome and joins them, 3 seconds each, into `file`. */
async function record(file: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "scenes-"));
  const chrome = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await chrome.newPage({
      viewport: { width: 1280, height: 720 },
    });
    for (const [i, label] of labels.entries()) {
      await page.setContent(
        `<body style="margin:0;display:grid;place-items:center;height:100vh;background:${colors[i]};font:bold 72px sans-serif">${label}</body>`,
      );
      writeFileSync(
        path.join(dir, `scene${i + 1}.png`),
        await page.screenshot(),
      );
    }
  } finally {
    await chrome.close();
  }
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-framerate",
    "1/3",
    "-i",
    path.join(dir, "scene%d.png"),
    "-vf",
    "fps=10,format=yuv420p",
    file,
  ]);
  rmSync(dir, { recursive: true, force: true });
}

it.skipIf(!hasChrome || !hasFfmpeg)(
  "reads each scene's label, writes a timeline from 0:00 and says which scene said what",
  async () => {
    const file = path.join(tmpdir(), "walk.mp4");
    await record(file);
    console.log(`Recording: ${file}`);
    const model = agentModel("claude-haiku-5-5");

    const frames = await extractFrames(file);
    const spent: Usage[] = [];
    const scenes = await describeFrames(frames, model, spent);
    const timeline = await summarize(scenes, model, spent);
    const answer = await askRecording(
      scenes,
      "What did the second scene say?",
      model,
      spent,
    );

    const haiku = findModel("claude-haiku-5-5");
    const dollars = spent.reduce(
      (sum, call) => sum + (haiku ? requestCost(haiku, call) : 0),
      0,
    );
    console.log(
      scenes.map((s) => `${s.at} s: ${s.text}`).join("\n"),
      "\n",
      timeline,
      "\n",
      answer,
      `\n$${dollars.toFixed(6)}`,
    );

    const notes = scenes.map((scene) => scene.text).join("\n");
    for (const label of labels) {
      expect(notes.toLowerCase()).toContain(label.toLowerCase());
    }
    expect(timeline[0].from).toBe(0);
    expect(timeline.length).toBeGreaterThanOrEqual(3);
    expect(answer).toMatch(/Acme Plumbing/i);
    expect(answer).toMatch(/0:0[3-5]/);
  },
);
