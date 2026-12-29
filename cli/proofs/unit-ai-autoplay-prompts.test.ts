/**
 * The shipped prompt policy answers real prompts over a real server (unit-ai Phase 3.2
 * acceptance, `projects/unit-ai.md`). Ported from `cli/scripts/unit-ai-autoplay-prompts.sh`.
 *
 * `@lancer-vtt/ai`'s `answerPrompt` is `autoplayActivation`'s default `promptPolicy`. A PC mech
 * `atk` at (2,0) starts double-engaged between two real tier-1 NPCs, `sniper` at (1,0) and `foe`
 * at (3,0). The evaluator's `positionTerm` penalizes more than one engagement, so the advisor
 * moves before attacking, which raises `sniper`'s Overwatch move-checkpoint offer against atk's
 * adjacent `from` cell. The policy must answer it "take", and autoplay must finish the activation
 * with no rejection and no unhandled prompt.
 *
 * Dice: none scripted, verbatim from the script. Real NPC stats and real dice mean neither shot
 * is a guaranteed hit, so the test asserts only what is dice-independent: autoplay completed,
 * sniper spent its Overwatch, and atk is no longer acting. Whether atk Braced (only when the
 * sibling shot hit) is logged, not asserted, as in the script. The variable-damage-type class is
 * not reachable with shipped content; `backend/src/encounter-cli.integration.test.ts` and
 * `packages/ai/src/promptPolicy.test.ts` cover it.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "unit-ai-autoplay-prompts";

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

test("autoplay: the shipped prompt policy takes sniper's Overwatch checkpoint and finishes atk's activation", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. atk (PC mech, sole Assault Rifle) at (2,0), sandwiched between sniper (1,0) and foe (3,0).
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Sniper", "--combatant-id", "sniper"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "2,0"));
  expectOk(await enc("move", "--combatant", "sniper", "--to", "1,0"));
  expectOk(await enc("move", "--combatant", "foe", "--to", "3,0"));
  expectOk(await enc("activate-unit", "atk"));

  // 2. Autoplay atk's whole activation: no rejection, no unhandled prompt.
  const autoplay = expectOk(await enc("autoplay", "atk", "--json")).json!;
  expect(autoplay.ok).toBe(true);
  expect(autoplay.kind).toBe("completed");

  // 3. The Overwatch checkpoint fired and was taken: sniper's named reaction cap is spent.
  const state = expectOk(await enc("show", "--json")).json!.state;
  expect(state.activation.reactionUses.sniper?.overwatch ?? 0).toBeGreaterThan(0);

  // 4. Best effort, real dice: atk Braces only when sniper's shot hit. Not an assertion.
  const atkBrace = state.activation.reactionUses.atk?.brace ?? 0;
  if (atkBrace === 0) console.info("atk did not Brace this run: sniper's real-dice shot missed or dealt no damage");

  // 5. The activation ended: atk is no longer the acting combatant.
  const turn = state.activation.turn;
  expect(turn.phase === "acting" && turn.actor === "atk").toBe(false);
});
