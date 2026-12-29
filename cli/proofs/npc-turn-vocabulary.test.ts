/**
 * The NPC action vocabulary (npc-turn-control Phase 2, RAW Core p.280) resolves end to end on a
 * REAL tier-2 `npcc_scourer` spawned from the v3 Massif fixture. Ported from
 * `cli/scripts/npc-turn-vocabulary.sh`.
 *
 * One NPC turn sequence: activate → move → GRAPPLE → the target's contested-HULL BREAK → STABILIZE
 * (the NPC subset: clears heat + Exposed, never heals HP), then RAM, IMPROVISED ATTACK (flat tier-2
 * damage 4, not a rolled 1d6) and a BARRAGE with the frozen Thermal Lance. The scourer's frozen
 * `base.attackBonus` is 0, so each melee-action HIT is explained only by the tier-2 +2 melee-action
 * bonus (`resolve/weapons.ts`'s `npcMeleeActionProfile`).
 *
 * npc-atk stands adjacent to three hostiles, so it is Engaged throughout. Engaged's -1 accuracy is
 * ranged-only (`status-catalog-completion` P1.1), so it folds on the Barrage and not on the melee
 * actions. Dice, in draw order:
 *   1. GRAPPLE  d20=10 + 2 = 12 ≥ Evasion 8 → HIT.
 *   2. break contest: m-grapple (hull 0) d20=15 → 15; npc-atk (hull 2) d20=2 → 4. Breaker wins.
 *   3. RAM      d20=9 + 2 = 11 ≥ 8 → HIT (Prone).
 *   4. IMPROVISED d20=8 + 2 = 10 ≥ 8 → HIT, flat 4 damage.
 *   5. BARRAGE  d20=9 + weapon +2 = 11 ≥ 8 → HIT. Engaged's -1 folds but the lance's Accuracy +1
 *      cancels it, so no accuracy d6 is drawn; the script's trailing 1 is kept verbatim.
 * Stabilize draws no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-turn-vocab";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 15, 2, 9, 8, 9, 1] });
  gm = world.gm;
  // The script staged the NPC pack in a side directory passed via `--packs`: the CLI freezes the
  // NPC base from it before the round trip, and the server never loads it.
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-turn-vocab-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/**
 * The read-only attack forecast for npc-atk against a target. The script's claim is the arithmetic
 * (tier-2 +2, and no Engaged fold on a melee action), which the dice alone cannot show: every roll
 * below would still clear Evasion 8 with a +0 bonus. So each attack is preceded by its forecast.
 */
async function forecast(target: string, weapon: string): Promise<JsonRecord> {
  return expectOk(await enc("forecast-attack", "--attacker", "npc-atk", "--target", target, "--weapon", weapon, "--json")).json!.forecast;
}

/** A melee action's forecast: the tier-2 +2 bonus, and Engaged contributes nothing. */
async function expectMeleeForecast(target: string, action: string): Promise<void> {
  const f = await forecast(target, action);
  expect(f.bonus).toBe(2);
  expect(f.net).toBe(0);
  expect(f.contributions).not.toContainEqual(expect.objectContaining({ name: "Engaged" }));
  expect(f.defence).toEqual({ vs: "evasion", value: 8 });
}

function statusNames(s: JsonRecord, id: string): string[] {
  return s.combatants[id].statuses.map((st: { name: string }) => st.name);
}

test("npc-turn-vocabulary: Grapple, grapple-break, Stabilize, Ram, Improvised Attack and Barrage resolve for a real tier-2 NPC", async () => {
  // A level-0 Everest mech is the target source (Evasion 8, HULL 0).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. A tier-2 scourer plus one mech target per demo, so no demo's HP or statuses leak into another.
  expectOk(await enc("add", "--npc", "scourer", "--tier", "2", "--packs", packs, "--name", "Scourer", "--combatant-id", "npc-atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Grapple Target", "--combatant-id", "m-grapple"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Ram Target", "--combatant-id", "m-ram"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Improvised Target", "--combatant-id", "m-improv"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Barrage Target", "--combatant-id", "m-barrage"));
  // m-grapple starts two spaces off; m-ram and m-improv are one off npc-atk's post-move cell (1,0).
  expectOk(await enc("place", "--combatant", "npc-atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "m-grapple", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "m-ram", "--to", "1,1"));
  expectOk(await enc("place", "--combatant", "m-improv", "--to", "0,1"));
  expectOk(await enc("place", "--combatant", "m-barrage", "--to", "0,5"));

  // 2. The frozen base carries no class-level attack bonus, so the +2 below is the tier bonus.
  //    The script printed these; the port asserts them.
  const spawned = await state();
  const npc = spawned.combatants["npc-atk"];
  expect(npc.tier).toBe(2);
  expect(npc.base.attackBonus).toBe(0);
  expect(npc.base.hull).toBe(2);
  expect(npc.base.noCrits).toBe(true);
  expect(statusNames(spawned, "npc-atk")).toContain("Engaged");

  // 3a. Flip to the NPC side and activate npc-atk the gameplay way.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "npc-atk"));

  // 3b. Move adjacent to m-grapple. Both overwatch checkpoint answers are load-bearing: unanswered,
  //     the move does not happen and the Grapple below fails its reach gate.
  const moved = expectOk(
    await enc(
      "move", "--combatant", "npc-atk", "--to", "1,0",
      "--choice", "move_checkpoint:overwatch:m-ram=decline",
      "--choice", "move_checkpoint:overwatch:m-improv=decline",
      "--json",
    ),
  ).json!.state;
  expect(moved.combatants["npc-atk"].pos).toEqual(expect.objectContaining({ x: 1, y: 0 }));

  // 3c. GRAPPLE: d20=10 + 2 = 12 beats Evasion 8 → HIT, and both sides become Grappled + Engaged.
  await expectMeleeForecast("m-grapple", "act_grapple");
  const grapple = expectOk(await enc("attack", "npc-atk", "m-grapple", "--weapon", "act_grapple", "--json")).json!;
  expect(grapple.hit).toBe(true);
  expect(grapple.targets).toEqual([expect.objectContaining({ target: "m-grapple", outcome: "hit" })]);
  const grappled = await state();
  for (const id of ["npc-atk", "m-grapple"]) {
    expect(statusNames(grappled, id)).toContain("Grappled");
    expect(statusNames(grappled, id)).toContain("Engaged");
  }

  // 3d. On m-grapple's turn, the contested-HULL break: 15 vs 4, the breaker wins.
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "m-grapple"));
  const broke = expectOk(await enc("grapple-break", "m-grapple", "--json")).json!;
  expect(broke.won).toBe(true);
  expect(broke.cleared).toBe(true);
  const released = await state();
  for (const id of ["npc-atk", "m-grapple"]) expect(statusNames(released, id)).not.toContain("Grappled");

  // 3e. Back to npc-atk with heat, Exposed and damage pre-loaded (GM fiat), then STABILIZE:
  //     heat clears and Exposed goes, but HP stays at 6 (the NPC subset never heals).
  //     The script printed the result; the port asserts it.
  expectOk(await enc("set-activation", "--side", "npc", "--activating", "npc-atk"));
  expectOk(await enc("set-heat", "--combatant", "npc-atk", "--heat", "5"));
  expectOk(await enc("status", "add", "--combatant", "npc-atk", "--status", "Exposed"));
  expectOk(await enc("set-hp", "--combatant", "npc-atk", "--hp", "6"));
  expectOk(await enc("stabilize", "npc-atk", "--primary", "cool", "--secondary", "reload"));
  const stabilized = await state();
  expect(stabilized.combatants["npc-atk"].current.heat).toBe(0);
  expect(stabilized.combatants["npc-atk"].current.hp).toBe(6);
  expect(statusNames(stabilized, "npc-atk")).not.toContain("Exposed");

  // 4. RAM: d20=9 + 2 = 11 vs 8 → HIT, m-ram knocked Prone.
  expectOk(await enc("set-activation", "--side", "npc", "--activating", "npc-atk"));
  await expectMeleeForecast("m-ram", "act_ram");
  const ram = expectOk(await enc("attack", "npc-atk", "m-ram", "--weapon", "act_ram", "--json")).json!;
  expect(ram.hit).toBe(true);
  expect(ram.targets).toEqual([expect.objectContaining({ target: "m-ram", outcome: "hit" })]);
  expect(statusNames(ram.state, "m-ram")).toContain("Prone");

  // 5. IMPROVISED ATTACK: d20=8 + 2 = 10 vs 8 → HIT for the flat tier-2 figure, 4 (Brace declined).
  expectOk(await enc("set-activation", "--side", "npc", "--activating", "npc-atk"));
  await expectMeleeForecast("m-improv", "act_improvised_attack");
  const improv = expectOk(
    await enc("attack", "npc-atk", "m-improv", "--weapon", "act_improvised_attack", "--choice", "brace:m-improv=decline", "--json"),
  ).json!;
  expect(improv.hit).toBe(true);
  expect(improv.damage).toBe(4);
  expect(improv.targets).toEqual([expect.objectContaining({ target: "m-improv", outcome: "hit", damage: 4 })]);
  expect(improv.afterHp).toBe(improv.beforeHp - 4);
  expect(improv.state.combatants["m-improv"].current.hp).toBe(improv.beforeHp - 4);

  // 6. BARRAGE with the frozen Thermal Lance (Range 8, attack bonus +2): Engaged's -1 folds on this
  //    ranged attack. The lance's own Accuracy +1 offsets it, so the net is 0 and the d20=9 hits
  //    Evasion 8 at 11; the script's "acc-d6=1 → total 10" comment predates that and the trailing
  //    die is kept verbatim.
  expectOk(await enc("set-activation", "--side", "npc", "--activating", "npc-atk"));
  const weapon = (await state()).combatants["npc-atk"].base.weapons[0];
  const weaponId: string = weapon.instanceId ?? weapon.id;
  const barrageForecast = await forecast("m-barrage", weaponId);
  expect(barrageForecast.bonus).toBe(2);
  expect(barrageForecast.contributions).toContainEqual(expect.objectContaining({ name: "Engaged", side: "attacker", value: -1 }));
  const barrage = expectOk(
    await enc("barrage", "npc-atk", "--weapon", weaponId, "--mounts", weaponId, "--target", "m-barrage", "--choice", "brace:m-barrage=decline", "--json"),
  ).json!;
  expect(barrage.result).toBe("hit");
  expect(barrage.targets).toEqual([expect.objectContaining({ target: "m-barrage", outcome: "hit" })]);
});
