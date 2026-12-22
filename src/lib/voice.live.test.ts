// Calls the real Anthropic API with the small model the voice line runs on:
// run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { voiceTurn } from "./voice";
import type { Turn } from "./voice-model";
import { modelOf } from "./routing";

/** What a caller who'd been asked anything would answer. */
const answers = [
  "It's the one at the front desk in the main lobby.",
  "Yes, visitors are queueing right now and can't get in without a badge.",
];

it("files Dana's call about the badge printer as an open, high-priority request that names the printer", async () => {
  const turns: Turn[] = [
    {
      speaker: "caller",
      text: "Hi, this is Dana at reception. The badge printer is out of labels and visitors can't get their badges. Can someone sort it today?",
    },
  ];

  // At most 2 questions, then the line files what it has.
  for (let asked = 0; asked <= 2; asked++) {
    const turn = await voiceTurn(turns, modelOf("anthropic/small"));
    console.log("WorkBot:", turn);
    if (!turn.ok) throw new Error(`The turn failed: ${turn.reason}`);
    expect(turn.say).not.toMatch(/[*#]|^\s*-/m);

    if (turn.request) {
      expect(turn.request.status).toBe("open");
      expect(turn.request.priority).toBe("high");
      expect(turn.request.title).toMatch(/printer/i);
      expect(turn.say).toContain(`with the ${turn.request.team} team`);
      expect(turn.say).toContain(turn.request.title);
      return;
    }
    turns.push(
      { speaker: "workbot", text: turn.say },
      { speaker: "caller", text: answers[asked] },
    );
  }
  throw new Error("The call never filed a request.");
});
