/**
 * `lvtt encounter autoplay <unit>` drives a whole activation to end-turn with zero rejections
 * (unit-ai Phase 3.1 acceptance, `projects/unit-ai.md`). Ported from `cli/scripts/unit-ai-autoplay.sh`.
 *
 * Autoplay is a mutating ws client over `@lancer-vtt/ai`'s `autoplayActivation` policy and the
 * `MatchHandle` seam (`cli/src/wsMatchHandle.ts`): each iteration asks the advisor for the acting
 * unit's best next (move, attack) plan, submits it, observes the authoritative broadcast (real
 * dice, never resolved locally) and re-plans until the activation ends. A rejected submission
 * aborts the run, so `ok: true` + `kind: "completed"` is the zero-rejection claim.
 *
 * Scenario: `atk` (a PC Everest armed with a sole Assault Rifle, Range 10, Speed 4) opens 12 cells
 * from `foe` (a tier-1 Assault NPC), beyond the rifle's range, so the advisor must close distance
 * before it can fire: a real receding-horizon replan, not one static attack.
 *
 * Dice: none scripted (the script left `LVTT_DICE` unset); the claim holds for any roll.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "unit-ai-autoplay";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

test("unit-ai-autoplay: autoplay drives atk from out of range through move+attack to end-turn with zero rejections", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. atk (PC mech, sole Assault Rifle) at (0,0) vs foe (tier-1 Assault NPC) at (12,0): beyond Range 10.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", join(world.dir, "packs"), "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "foe", "--to", "12,0"));
  expectOk(await enc("activate-unit", "atk"));

  // 2. One autoplay invocation completes cleanly after at least one step.
  const autoplay = expectOk(await enc("autoplay", "atk", "--json")).json!;
  expect(autoplay.ok).toBe(true);
  expect(autoplay.kind).toBe("completed");
  expect(autoplay.steps).toBeGreaterThanOrEqual(1);

  // 3. The activation actually ended: atk is no longer the acting combatant.
  const turn = expectOk(await enc("show", "--json")).json!.state.activation.turn;
  expect(turn.phase === "acting" && turn.actor === "atk").toBe(false);
});
