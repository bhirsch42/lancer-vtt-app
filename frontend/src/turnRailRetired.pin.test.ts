/**
 * Pins the TURN rail's retirement (`turn-state-on-the-map` 4.4, `decisions/0190`): no source or flow
 * under `frontend/` names the rail's component or its class family again, and the round header that
 * replaced it is still mounted by COMBAT.app. A reintroduced rail would bring back the second surface
 * every flow once had to keep in step with the board.
 *
 * The needles are built by concatenation so this file does not match itself.
 */
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { resolve } from "node:path";

const FRONTEND = resolve(import.meta.dir, "..");
const RAIL_CLASS = "combat-" + "turnpanel";
const RAIL_COMPONENT = "TurnTracker" + "Hud";

async function filesMentioning(needle: string): Promise<string[]> {
  const hits: string[] = [];
  for (const pattern of ["src/**/*.{ts,tsx,css}", "e2e/**/*.ts"]) {
    for await (const path of new Glob(pattern).scan({ cwd: FRONTEND })) {
      if ((await Bun.file(resolve(FRONTEND, path)).text()).includes(needle)) hits.push(path);
    }
  }
  return hits.sort();
}

describe("the TURN rail stays retired", () => {
  test("no source or flow names the rail's class family or component", async () => {
    expect(await filesMentioning(RAIL_CLASS)).toEqual([]);
    expect(await filesMentioning(RAIL_COMPONENT)).toEqual([]);
  });

  test("COMBAT.app still mounts the round header (the positive control for the absence above)", async () => {
    const app = await Bun.file(resolve(FRONTEND, "src/routes/home/combatApp/CombatApp.tsx")).text();
    expect(app).toContain("<RoundHeader");
    expect(await filesMentioning("combat-roundheader")).toContain("src/routes/home/combatApp/RoundHeader.tsx");
  });
});
