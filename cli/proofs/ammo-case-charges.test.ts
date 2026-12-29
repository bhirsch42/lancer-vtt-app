/**
 * Walking Armory's Ammo Case charges over the `lvtt` command surface. RAW: the Ammo Case is Limited
 * 6; rank 2's rounds "each ... cost two charges rather than one".
 *
 * A rank-2 Walking Armory pilot's Everest fires its Main Assault Rifle with SABOT on three turns:
 * 2 charges each, so the Case's pool reads 6 spent. On the fourth turn THUMPER is not offered (the
 * pick spends nothing and applies nothing): the Assault isn't knocked back. Dice per attack: to-hit
 * d20 15 and 1d6 3.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "ammo-case-charges";
const CASE = "ms_walking_armory_2";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

test("SABOT spends 2 of the Case's 6 charges per attack, and an empty Case offers no round", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [15, 3, 15, 3, 15, 3, 15, 3] });
  const gm = world.gm;
  const enc: Lvtt = (...args) => gm("encounter", ...args, "--encounter", ENC);
  const state = async (): Promise<JsonRecord> => expectOk(await enc("show", "--json")).json!.state;

  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Armory", "--name", "Armory", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "1"));
  expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", "t_walking_armory", "--rank", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Armory Rig", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Armory Rig", "--combatant-id", "wa"));
  expectOk(await enc("place", "--combatant", "wa", "--to", "0,0"));
  expectOk(await enc("add", "--npc", "npcc_assault", "--name", "Assault", "--combatant-id", "foe"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "5,0"));

  const base = (await state()).combatants.wa.base;
  expect(base.affordances).toContainEqual({ key: CASE, source: { kind: "effect", entityId: CASE }, limited: { max: 6, pool: CASE } });
  const rifle = (base.weapons as { id: string; instanceId?: string }[]).find((w) => w.id === "mw_assault_rifle")!;
  const fire = (ammo: string) =>
    enc("attack", "wa", "foe", "--weapon", rifle.instanceId ?? rifle.id, "--choice", "optIn:walking_armory_expend=true", "--choice", `walking_armory:ammo=${ammo}`, "--choice", "foe#0:foe=decline");
  const spent = async (): Promise<number> => (await state()).combatants.wa.current.affordanceState?.[CASE]?.uses ?? 0;

  /** One round: the Armory fires `ammo` on its turn, the Assault passes. */
  const round = async (ammo: string) => {
    for (const id of ["wa", "foe", "wa"]) {
      if ((await enc("activate-unit", id)).exitCode !== 0) continue;
      if (id === "wa") expectOk(await fire(ammo));
      expectOk(await enc("end-turn", id));
      if (id === "wa") break;
    }
    if ((await enc("activate-unit", "foe")).exitCode === 0) expectOk(await enc("end-turn", "foe"));
    expectOk(await enc("end-round"));
  };

  for (let n = 1; n <= 3; n++) {
    await round("sabot");
    expect(await spent()).toBe(2 * n);
  }
  const before = (await state()).combatants.foe.pos;
  await round("thumper");
  expect(await spent()).toBe(6);
  // THUMPER's Knockback 1 never landed: the round was not offered.
  expect((await state()).combatants.foe.pos).toEqual(before);
});
