/**
 * BOLSTER, the quick tech action, over the `lvtt` command surface (tech-action-menu Phase 1, Lancer
 * Core p.69). Ported from `cli/scripts/bolster.sh`.
 *
 * `activate <bolsterer> act_bolster --target <ally>` is Sensors-gated (no line of sight). On success
 * the ally gains the `Bolster` status (+2◆ on its next skill check or save, until the end of its
 * next turn). The only save the engine rolls today is the `save_ends` turn-start re-save, so the
 * ally carries a `save_ends` Stunned, is bolstered, then starts its turn: the re-save rolls with the
 * boon and Bolster is consumed at turn START (consumed by the save, not expired at turn end). Undo
 * restores it. The exact +2◆ on the save step is proven in
 * `packages/rules/src/encounter/bolster.test.ts`.
 *
 * Dice: the ally's save is 0; the boon makes the first re-save d20 + 2 accuracy d6. The stream is
 * over-provisioned high, verbatim from the script; pass/fail doesn't matter to the consume.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "bolster";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 6, 6, 18, 6, 6, 18, 6, 6] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** Status names per combatant id. */
async function statuses(): Promise<Record<string, string[]>> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const out: Record<string, string[]> = {};
  for (const [id, c] of Object.entries(state.combatants as Record<string, { statuses?: { name: string }[] }>)) {
    out[id] = (c.statuses ?? []).map((s) => s.name);
  }
  return out;
}

test("bolster: the ally gains Bolster, its turn-start save consumes it, and undo restores it", async () => {
  const pilots: Record<string, string> = {};
  for (const who of ["bol", "ally"]) {
    const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", `${who}-cs`, "--name", `${who} pilot`, "--json")).json!;
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${who}-mech`, "--json")).json!;
    expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
    pilots[who] = pilot.pilotId;
  }

  // Adjacent, so the Sensors gate (Everest Sensors 10) passes.
  expectOk(await enc("add", "--pilot", pilots.bol!, "--mech", "0", "--name", "Caster", "--combatant-id", "bol"));
  expectOk(await enc("add", "--pilot", pilots.ally!, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("place", "--combatant", "bol", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "1,0"));

  // The save the ally will roll at its turn start.
  expectOk(await enc("status", "add", "--combatant", "ally", "--status", "Stunned", "--expiry", "save_ends"));
  const before = await statuses();
  expect(before.ally).not.toContain("Bolster");

  // Script check 1: the ally carries Bolster after the quick tech action (and the caster doesn't).
  expectOk(await enc("activate", "bol", "act_bolster", "--target", "ally"));
  const bolstered = await statuses();
  expect(bolstered.ally).toContain("Bolster");
  expect(bolstered.ally).toContain("Stunned");
  expect(bolstered.bol).not.toContain("Bolster");

  // Script check 2: starting the ally's turn re-saves Stunned with the boon, consuming Bolster.
  expectOk(await enc("activate-unit", "ally"));
  const consumed = await statuses();
  expect(consumed.ally).not.toContain("Bolster");
  expect(consumed.bol).not.toContain("Bolster");

  // Script check 3: undo reverses the save resolution and Bolster is back on the ally.
  expectOk(await enc("undo"));
  const undone = await statuses();
  expect(undone.ally).toContain("Bolster");
});
