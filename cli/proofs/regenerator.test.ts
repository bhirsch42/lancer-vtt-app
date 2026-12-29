/**
 * Regenerator (Monstrosity) over the `lvtt` command surface (`npc-gaps` 2.6): "[rules text omitted]
 *
 * ."
 *
 * A wounded Monstrosity heals ceil(14 / 4) = 4 at its own turn end. GM damage of 3 energy (2 after
 * its Armor 1) marks it Regenerator Suppressed, and that turn end heals nothing. 3 kinetic does not
 * suppress. End-turn carries no advisory either way: the suppression is mechanized.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "regen";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** A tier-1 Monstrosity with Regenerator at `hp`, mid its own turn. */
async function woundedOnItsTurn(hp: number): Promise<void> {
  expectOk(await enc("add", "--npc", "npcc_monstrosity", "--tier", "1", "--feature", "npcf_regenerator_monstrosity", "--name", "Old Growth", "--combatant-id", "mon"));
  // No PC in this encounter, so hand the NPC side the turn.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("set-hp", "--combatant", "mon", "--hp", String(hp)));
  expectOk(await enc("activate-unit", "mon"));
}

async function endTurn() {
  return expectOk(await enc("end-turn", "mon", "--json")).json!;
}

test("a wounded Regenerator Monstrosity heals 4 at its turn end, with no advisory", async () => {
  await woundedOnItsTurn(2);
  const ended = await endTurn();
  expect(ended.state.combatants.mon.current.hp).toBe(6);
  expect(ended.warnings).toBeUndefined();
});

test("energy damage this round suppresses the heal; kinetic damage does not", async () => {
  await woundedOnItsTurn(8);
  expectOk(await enc("damage", "mon", "--amount", "3", "--type", "energy"));
  let mon = expectOk(await enc("show", "--json")).json!.state.combatants.mon;
  expect(mon.current.hp).toBe(6);
  expect(mon.statuses.map((s: { name: string }) => s.name)).toContain("Regenerator Suppressed");
  expect((await endTurn()).state.combatants.mon.current.hp).toBe(6);

  // The same round replayed with kinetic damage instead: no mark, and the heal lands.
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  expectOk(await enc("damage", "mon", "--amount", "3", "--type", "kinetic"));
  mon = expectOk(await enc("show", "--json")).json!.state.combatants.mon;
  expect(mon.statuses.map((s: { name: string }) => s.name)).not.toContain("Regenerator Suppressed");
  expect((await endTurn()).state.combatants.mon.current.hp).toBe(10);
});
