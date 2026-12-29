/**
 * The Grunt template's engine halves through the real `lvtt` path (`npc-gaps` 2.3): a Weak Grunt
 * that takes heat from the GM is destroyed, where a plain Assault only heats. (The Chaff Grunt's
 * save half has no CLI verb of its own to drive; its entry test covers the force_save and mine
 * paths.)
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-grunt";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);
const state = async (): Promise<JsonRecord> => expectOk(await enc("show", "--json")).json!.state;
const isDestroyed = (c: JsonRecord) => (c.statuses ?? []).some((s: { name: string }) => s.name === "Destroyed");

test("1 heat from the GM destroys a Weak Grunt; the same heat on a plain Assault only heats it", async () => {
  expectOk(await enc("add", "--npc", "assault", "--template", "npct_grunt", "--name", "Grunt", "--combatant-id", "grunt"));
  expectOk(await enc("add", "--npc", "assault", "--name", "Plain", "--combatant-id", "plain"));
  expectOk(await enc("place", "--combatant", "grunt", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "plain", "--to", "4,0"));
  const before = await state();
  expect(before.combatants.grunt.base.npcFeatureEffectIds).toContain("npcf_weak_grunt");

  expectOk(await enc("damage", "plain", "--amount", "1", "--type", "heat"));
  const plain = (await state()).combatants.plain;
  expect(plain.current.heat).toBe(1);
  expect(isDestroyed(plain)).toBe(false);

  expectOk(await enc("damage", "grunt", "--amount", "1", "--type", "heat"));
  expect(isDestroyed((await state()).combatants.grunt)).toBe(true);
});
