/**
 * INTERCEDE over the `lvtt` command surface (core `t_bonded:2` "Sundance", carried by the
 * "Bondmate" status: the `redirect_pending_damage` transform). Ported from
 * `cli/scripts/intercede.sh`.
 *
 * RAW: Reaction, 1/round, granted by Bonded rank 2 (the protector holds `t_bonded:2`). "You are adjacent to your Bondmate and they take damage from a source
 * within your line of sight. You may take the damage instead." The PROTECTOR's pilot names the
 * BONDMATE on the roster (`roster set-bondmate`), and deploying both plants the protector's
 * Bondmate status; an ENEMY attacks the bondmate; the interception
 * window gathers the protector's Bondmate offer off the PROTECTOR's own overlay (the
 * protector-gather direction, `compileProtectorOffers`). Accepting redirects the FULL
 * pre-mitigation damage to the protector, which mitigates it with its own Armor; the bondmate
 * takes nothing (never a split). The protector's `"intercede"`-named 1/round cap is spent. One
 * undo reverses the whole batch, because the protector's hp_delta is a step inside the
 * attacker's own resolution batch.
 *
 * The GM pre-records every answer with `--choice`, so this proves the mechanism end to end; the
 * prompt-routing identity (`who` = the protector) is pinned at the resolver tier
 * (`resolve.p3.test.ts`).
 *
 * The Bondmate mechanization is pack content (`packs/core-rulebook/sidecar/overlay/bondmate.json`),
 * so the world seeds the core-rulebook sidecar; without it the status confers nothing.
 *
 * Dice: to-hit d20=8 (hits Everest evasion 8 exactly, not a crit), damage d6=5 (assault rifle, no
 * AP) → 5 redirects whole to the protector (armor 0).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "intercede";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [8, 5], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** HP of both bonded combatants, the protector's statuses, and its "intercede" reaction use. */
async function snapshot(): Promise<{ bondmateHp: number; protectorHp: number; protectorStatuses: string[]; intercedeUses: unknown }> {
  const s = await state();
  return {
    bondmateHp: s.combatants.bondmate.current.hp,
    protectorHp: s.combatants.protector.current.hp,
    protectorStatuses: (s.combatants.protector.statuses ?? []).map((x: { name: string }) => x.name),
    intercedeUses: s.activation.reactionUses?.protector?.intercede,
  };
}

/** An Everest for a fresh pilot; returns the pilot id and the create-mech record. */
async function everest(callsign: string, name: string, mechName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return { pilotId: pilot.pilotId as string, mech };
}

test("intercede: the protector takes the bondmate's full hit through its own armor, spends its intercede use; one undo reverses both", async () => {
  const protector = await everest("Protector", "Protector Pilot", "Guardian");
  // Intercede is Bonded rank 2 (Core p.90): the protector's pilot needs LL1 and `t_bonded` at rank 2.
  expectOk(await gm("roster", "set-level", "--pilot", protector.pilotId, "--level", "1"));
  expectOk(await gm("roster", "set-talent", "--pilot", protector.pilotId, "--talent", "t_bonded", "--rank", "2"));
  const bondmate = await everest("Bondmate", "Bondmate", "Steadfast");
  const enemy = await everest("Foe", "Enemy", "Raider");
  expectOk(await gm("roster", "equip", "--pilot", enemy.pilotId, "--mech", enemy.mech.mechId, "--loadout", enemy.mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));

  // The protector names the bondmate on the roster; the deploy then plants the pair.
  expectOk(await gm("roster", "set-bondmate", "--pilot", protector.pilotId, "--bondmate", bondmate.pilotId));

  // 1. Protector and bondmate adjacent at (4,0)/(3,0); the enemy at (0,0) with range and LoS. The
  //    protector deploys first: nothing to plant until its bondmate is on the board, and no warning.
  const protectorAdd = expectOk(await enc("add", "--pilot", protector.pilotId, "--mech", "0", "--name", "Protector", "--combatant-id", "protector", "--json")).json!;
  expect(protectorAdd.warnings).toEqual([]);
  expect((await state()).combatants.protector.statuses.map((st: JsonRecord) => st.name)).not.toContain("Bondmate");
  expectOk(await enc("add", "--pilot", bondmate.pilotId, "--mech", "0", "--name", "Bondmate", "--combatant-id", "bondmate"));
  expectOk(await enc("add", "--pilot", enemy.pilotId, "--mech", "0", "--name", "Enemy", "--combatant-id", "enemy"));
  expectOk(await enc("move", "--combatant", "enemy", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "bondmate", "--to", "3,0"));
  expectOk(await enc("move", "--combatant", "protector", "--to", "4,0"));
  const before = await snapshot();
  expect(before.intercedeUses ?? 0).toBe(0);

  // 2. Deploying the bondmate planted the protector's Bondmate, partnered to it. The bondmate's
  //    pilot isn't Bonded, so it carries none.
  const bonded = expectOk(await enc("show", "--json")).json!.state;
  expect(bonded.combatants.protector.statuses.find((st: JsonRecord) => st.name === "Bondmate")?.partner).toBe("bondmate");
  expect(bonded.combatants.bondmate.statuses.map((st: JsonRecord) => st.name)).not.toContain("Bondmate");

  // 3. The enemy attacks the bondmate: Brace declined, the protector's Intercede offer accepted
  //    (its prompt id carries the decider, the protector).
  expectOk(await enc("activate-unit", "enemy"));
  expectOk(await enc("attack", "enemy", "bondmate", "--weapon", "mw_assault_rifle", "--choice", "brace:bondmate=decline", "--choice", "protector#0:protector=use"));
  const hit = await snapshot();
  expect(hit.bondmateHp).toBe(before.bondmateHp);
  expect(hit.protectorHp).toBe(before.protectorHp - 5);
  expect(hit.intercedeUses).toBe(1);

  // 4. One undo restores both sides and the reaction spend.
  expectOk(await enc("undo"));
  const undone = await snapshot();
  expect(undone.bondmateHp).toBe(before.bondmateHp);
  expect(undone.protectorHp).toBe(before.protectorHp);
  expect(undone.intercedeUses ?? 0).toBe(0);
});
