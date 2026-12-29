/**
 * Active Camouflage's self-cast Invisible lasts until the END of the caster's GENUINELY next turn,
 * even when cast mid-turn (`expiry-matcher-collapse` Phase 2.1, `decisions/0132`).
 * Ported from `cli/scripts/active-camouflage.sh`.
 *
 * `ms_active_camouflage` (core-rulebook content, RAW "You become Invisible ... until the end of
 * your next turn") lands one `StatusInstance` named Invisible on its caster with expiry
 * `{kind:"turn",edge:"end",who:"source"}`. Cast DURING atk's own turn, it must survive that same
 * turn's end (the first-turn punt fix), survive two non-source turn-ends (npc mark, pc decoy) and
 * round 1 closing, survive atk's next turn START, and clear only at atk's next turn END. Undo
 * restores the exact instance (its `appliedTurn: 1` stamp included) and redo re-clears it.
 *
 * `decoy` is a second pc-side unit that makes the round-1-close / round-2-reopen shape
 * unambiguous: decoy acts last in round 1, so round 2 opens npc (mark), then atk.
 *
 * Active Camouflage draws no dice. The script ran every call as the GM; so does the port.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "active-camouflage";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // coreRulebookSidecar also stages the NPC .lcp the script copied into its --packs dir.
  world = await ProofWorld.up({ dice: [], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

type Status = { name: string; [k: string]: unknown };

async function atkStatuses(): Promise<Status[]> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.atk.statuses ?? [];
}

async function invisible(): Promise<Status[]> {
  return (await atkStatuses()).filter((s) => s.name === "Invisible");
}

test("active-camouflage: a mid-turn self-cast Invisible clears only at the caster's genuinely-next turn end, undoably", async () => {
  // ATK: an Everest that has earned (Metalmark LL3) and equipped Active Camouflage.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Sam Vale", "--json")).json!.pilotId;
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Wraith", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "6"));
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "metalmark", "--rank", "3"));
  expectOk(await gm("roster", "equip-system", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--system", "ms_active_camouflage"));

  // DECOY: a second pc-side Everest, needed only to close round 1 legally.
  const decoy = expectOk(await gm("roster", "create-pilot", "--callsign", "Bystander", "--name", "J. Doe", "--json")).json!.pilotId;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", decoy, "--name", "Sidecar", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", decoy, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Ghost", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", decoy, "--mech", "0", "--name", "Decoy", "--combatant-id", "decoy"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Mark", "--combatant-id", "mark"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "decoy", "--to", "1,0"));
  expectOk(await enc("place", "--combatant", "mark", "--to", "2,0"));
  expect(await invisible()).toHaveLength(0);

  // 1. Activate Active Camouflage mid-turn: one self-cast Invisible lands with a source turn-end expiry.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("activate", "atk", "ms_active_camouflage"));
  const cast = await invisible();
  expect(cast).toHaveLength(1);
  expect(cast[0]).toMatchObject({ appliedTurn: 1, expiry: { kind: "turn", edge: "end", who: "source" } });

  // 2. THE FIX: Invisible survives the end of the same turn it was cast during.
  expectOk(await enc("end-turn", "atk"));
  expect(await invisible()).toEqual(cast);

  // 3a. A non-source npc turn-end leaves it standing.
  expectOk(await enc("activate-unit", "mark"));
  expectOk(await enc("end-turn", "mark"));
  expect(await invisible()).toEqual(cast);

  // 3b. A non-source pc turn-end leaves it standing; round 1 is now complete.
  expectOk(await enc("activate-unit", "decoy"));
  expectOk(await enc("end-turn", "decoy"));
  expect(await invisible()).toEqual(cast);

  // 4. Close round 1; round 2 opens npc (decoy, pc, went last). Still standing after mark's turn.
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "mark"));
  expectOk(await enc("end-turn", "mark"));
  expect(await invisible()).toEqual(cast);

  // 5a. atk's genuinely-next turn STARTS: the edge is `end`, so it is still standing.
  expectOk(await enc("activate-unit", "atk"));
  expect(await invisible()).toEqual(cast);

  // 5b. atk's genuinely-next turn ENDS: Invisible clears.
  expectOk(await enc("end-turn", "atk"));
  expect(await invisible()).toHaveLength(0);

  // 6. Undo restores the exact cleared instance, appliedTurn:1 stamp included.
  const undone = expectOk(await enc("undo", "--json")).json!;
  const restored = (undone.state.combatants.atk.statuses as Status[]).filter((s) => s.name === "Invisible");
  expect(restored).toEqual(cast);
  expect(restored[0]!.appliedTurn).toBe(1);
  expect(await invisible()).toEqual(cast);

  // 6b. Redo re-clears it.
  expectOk(await enc("redo"));
  expect(await invisible()).toHaveLength(0);
});
