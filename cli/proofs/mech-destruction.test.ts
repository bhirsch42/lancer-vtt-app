/**
 * MECH DESTRUCTION over the `lvtt` command surface: wreck conversion in the encounter and the
 * destroyed marker's persistence and recovery on the roster (`projects/mech-destruction.md`,
 * `decisions/0057`, Lancer Core p.81-82). Ported from `cli/scripts/mech-destruction.sh`.
 *
 * In the encounter:
 *  - A mech killed through the ordinary attack path leaves a NEW `object` combatant
 *    (`<dead>:wreck`) on its former footprint: hard cover, passable, move cost 2. The dead mech
 *    is unplaced but stays in `state.order`, never kind-flipped.
 *  - One undo reverses the whole outcome (the attack and its wreck conversion are one composite
 *    undo unit, `decisions/0100`); one redo restores it.
 *  - The wreck folds into the `encounter los` sightline as hard cover, and into movement as
 *    cost 2: a mover at distance Speed can't reach its cell, one at Speed-1 can, and ends on it.
 *  - A reactor meltdown vaporizes instead: Destroyed + Vaporized, unplaced, no wreck, and the
 *    cell reopens for placement.
 *
 * On the roster:
 *  - Commit writes `destroyed: "wreck"` / `"vaporized"`, and a destroyed mech can't redeploy.
 *  - The pooled 4-Repair restore rejects a contributor overdrawing its own Repair Cap, accepts
 *    a pool across two pilots' mechs, and really drains both pools.
 *  - Full Repair works on a wreck; a vaporized mech rejects it and only reprint clears it.
 *
 * Everything runs as the GM (host key), as the script did.
 *
 * Dice, verbatim from the script. Each kill is two attacks with the victim first set to 1 HP:
 *   15,4,6    to-hit 15 vs Evasion 8, fallback 1d6 damage 4, structure check 6: Glancing Blow.
 *   15,4,1,1  to-hit, damage, then two structure dice (Structure is 3, so 2 marked): Crushing Hit.
 * The first seven draws are the real kill; the next seven replay it in a throwaway room for the
 * narration check. The meltdown blast rolls nothing (no target in its burst).
 */
import { join } from "node:path";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "mechdestroy";
const NARR_ENC = "mechdestroy-narr";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 6, 15, 4, 1, 1, 15, 4, 6, 15, 4, 1, 1] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** A pilot with one Everest (Speed 4, Evasion 8, 10 HP, no weapon: attacks use the 1d6 fallback). */
async function mkmech(callsign: string): Promise<{ pilotId: string; mechId: string }> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}-mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return { pilotId: pilot.pilotId, mechId: mech.mechId };
}

async function addMech(pilotId: string, name: string, id: string) {
  return enc("add", "--pilot", pilotId, "--mech", "0", "--name", name, "--combatant-id", id);
}

/** The mech's Repair Cap max, from `roster show`'s computed stats (read live, never hardcoded). */
async function repcap(pilotId: string): Promise<number> {
  return expectOk(await gm("roster", "show", "--pilot", pilotId, "--json")).json!.pilot.mechs[0].stats.repcap;
}

/**
 * The mech's printed-mech record as the server wrote it through to `<world>/roster.json` (absent
 * fields mean full; an absent record means pristine). `roster show` doesn't carry it.
 */
async function printed(m: { pilotId: string; mechId: string }): Promise<JsonRecord> {
  const roster = JSON.parse(await Bun.file(join(world.dir, "roster.json")).text());
  return roster.state.pilots[m.pilotId].printedMechs?.[m.mechId] ?? {};
}

function statusNames(c: JsonRecord): string[] {
  return (c.statuses ?? []).map((s: { name: string }) => s.name);
}

function anyDestroyed(s: JsonRecord): boolean {
  return Object.values(s.combatants).some((c) => statusNames(c as JsonRecord).includes("Destroyed"));
}

test("mech destruction: wreck conversion, undo/redo, cover, movement, meltdown, commit, deploy gate, restore, full repair, reprint", async () => {
  const atk = await mkmech("Attacker");
  const victim = await mkmech("Victim");
  const obs = await mkmech("Observer");
  const moverA = await mkmech("MoverA");
  const moverB = await mkmech("MoverB");
  const melter = await mkmech("Melter");

  expectOk(await addMech(atk.pilotId, "Attacker", "atk"));
  // Read Speed live, so the movement arithmetic below follows the compendium.
  const speed: number = (await state()).combatants.atk.base.speed;

  // 1. Deploy: atk (0,0) and victim (1,0) adjacent; obs (2,0), so atk->obs crosses victim's cell.
  expectOk(await addMech(victim.pilotId, "Victim", "victim"));
  expectOk(await addMech(obs.pilotId, "Observer", "obs"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "victim", "--to", "1,0"));
  expectOk(await enc("place", "--combatant", "obs", "--to", "2,0"));
  // The script only printed the alive-victim cover; the call still has to succeed.
  expectOk(await enc("los", "--from", "atk", "--to", "obs", "--json"));

  // 2. Hit 1: Glancing Blow, Structure 4 -> 3, victim survives.
  expectOk(await enc("set-hp", "--combatant", "victim", "--hp", "1"));
  const r1 = expectOk(await enc("attack", "atk", "victim", "--json")).json!;
  const struct1 = (await state()).combatants.victim.current.structure;
  expect(struct1).toBe(3);
  expect(r1.destroyed).toBe(false);

  // 3. Hit 2: two ones on the structure check, Crushing Hit, destroyed.
  expectOk(await enc("set-hp", "--combatant", "victim", "--hp", "1"));
  const r2 = expectOk(await enc("attack", "atk", "victim", "--json")).json!;
  expect(r2.destroyed).toBe(true);

  // 3b. The same kill narrated, in a throwaway room so $ENC's history is untouched. The render is
  // the claim here: a GM reading the log can tell the mech died.
  const narr = (...args: string[]) => gm("encounter", ...args, "--encounter", NARR_ENC);
  expectOk(await narr("add", "--pilot", atk.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "na"));
  expectOk(await narr("add", "--pilot", victim.pilotId, "--mech", "0", "--name", "Victim", "--combatant-id", "nv"));
  expectOk(await narr("set-hp", "--combatant", "nv", "--hp", "1"));
  expectOk(await narr("attack", "na", "nv"));
  expectOk(await narr("set-hp", "--combatant", "nv", "--hp", "1"));
  const narrOut = expectOk(await narr("attack", "na", "nv")).stdout;
  expect(narrOut).toContain("— HIT, 4 damage. Victim is destroyed.");
  expect(narrOut).toContain("STRUCTURE Victim takes 1 structure damage.");
  expect(narrOut).toContain("DESTROYED Victim is destroyed.");

  const killed = await state();
  const struct2 = killed.combatants.victim.current.structure;
  const hp2 = killed.combatants.victim.current.hp;

  // The victim is unplaced but still in the rail; a new Size-1 object wreck (10 HP) stands on (1,0).
  expect(killed.combatants.victim.pos ?? null).toBeNull();
  expect(killed.order).toContain("victim");
  const wreck = killed.combatants["victim:wreck"];
  expect(wreck.kind).toBe("object");
  expect(wreck.pos).toEqual({ grid: "square", x: 1, y: 0 });
  expect(wreck.base.maxHp).toBe(10);
  // Hard cover, passable, move cost 2, no blocksSight.
  expect(wreck.base.objectProfile).toEqual({ cover: "hard", blocksMovement: false, moveCost: 2 });

  // 4. One undo reverses the attack and its wreck conversion together.
  expectOk(await enc("undo"));
  const undone = await state();
  expect(undone.combatants["victim:wreck"]).toBeUndefined();
  expect(undone.combatants.victim.pos).toEqual({ grid: "square", x: 1, y: 0 });
  expect(undone.combatants.victim.current.structure).toBe(struct1);
  expect(undone.combatants.victim.current.hp).toBe(1);
  expect(anyDestroyed(undone)).toBe(false);

  // One redo restores the whole outcome.
  expectOk(await enc("redo"));
  const redone = await state();
  expect(redone.combatants["victim:wreck"]?.kind).toBe("object");
  expect(redone.combatants.victim.pos ?? null).toBeNull();
  expect(redone.combatants.victim.current.structure).toBe(struct2);
  expect(redone.combatants.victim.current.hp).toBe(hp2);
  expect(statusNames(redone.combatants.victim)).toContain("Destroyed");

  // 5. The wreck is hard cover on the atk -> obs sightline.
  const los = expectOk(await enc("los", "--from", "atk", "--to", "obs", "--json")).json!;
  expect(los.result?.cover).toBe("hard");

  // 6. Movement onto the wreck's cell costs 2 and can end there. moverA at distance Speed would
  // need Speed+1; moverB at Speed-1 needs exactly Speed.
  const far = speed;
  const near = speed - 1;
  expectOk(await addMech(moverA.pilotId, "MoverA", "moverA"));
  expectOk(await addMech(moverB.pilotId, "MoverB", "moverB"));
  expectOk(await enc("place", "--combatant", "moverA", "--to", `1,${far}`));
  expectOk(await enc("place", "--combatant", "moverB", "--to", `1,${near}`));
  expectOk(await enc("activate-unit", "moverA"));
  expectRejected(await enc("move", "--combatant", "moverA", "--to", "1,0", "--no-boost"), `cannot reach 1,0 from 1,${far} within move budget ${speed}`);
  expect((await state()).combatants.moverA.pos).toEqual({ grid: "square", x: 1, y: far });
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "moverB"));
  expectOk(await enc("move", "--combatant", "moverB", "--to", "1,0"));
  expect((await state()).combatants.moverB.pos).toEqual({ grid: "square", x: 1, y: 0 });
  expectOk(await enc("end-turn", "moverB"));

  // 7. Meltdown vaporizes: seed a PRESENT 0 countdown (+1 then -1; an absent key reads 0 but
  // doesn't arm it), then one activate/end-turn detonates.
  expectOk(await addMech(melter.pilotId, "Melter", "melter"));
  expectOk(await enc("place", "--combatant", "melter", "--to", "10,10"));
  expectOk(await enc("resource", "delta", "--combatant", "melter", "--key", "meltdown_countdown", "--delta", "1"));
  expectOk(await enc("resource", "delta", "--combatant", "melter", "--key", "meltdown_countdown", "--delta", "-1"));
  expectOk(await enc("activate-unit", "melter"));
  expectOk(await enc("end-turn", "melter"));
  const melted = await state();
  expect(statusNames(melted.combatants.melter)).toContain("Destroyed");
  expect(statusNames(melted.combatants.melter)).toContain("Vaporized");
  expect(melted.combatants.melter.pos ?? null).toBeNull();
  expect(melted.order).toContain("melter");
  expect(melted.combatants["melter:wreck"]).toBeUndefined();
  // The melter's cell really reopens.
  expectOk(await enc("place", "--combatant", "moverA", "--to", "10,10"));
  expect((await state()).combatants.moverA.pos).toEqual({ grid: "square", x: 10, y: 10 });

  // 8. Commit writes the destroyed marker.
  const commitVictim = expectOk(await enc("commit", "--mech", "victim", "--json")).json!;
  const commitMelter = expectOk(await enc("commit", "--mech", "melter", "--json")).json!;
  expect(commitVictim.committed[0].record.destroyed).toBe("wreck");
  expect(commitMelter.committed[0].record.destroyed).toBe("vaporized");

  // 9. A destroyed printed mech, wreck or vaporized, can't redeploy.
  expectRejected(await addMech(victim.pilotId, "VictimRedeploy", "victim2"), 'is destroyed (wreck); can\'t deploy');
  expectRejected(await addMech(melter.pilotId, "MelterRedeploy", "melter2"), 'is destroyed (vaporized); can\'t deploy');
  const afterDeploy = await state();
  expect(afterDeploy.combatants.victim2).toBeUndefined();
  expect(afterDeploy.combatants.melter2).toBeUndefined();

  // 10. Pooled restore. Drain OBS to 1 and ATK to 3 remaining with --hp repairs (a flat 1 each;
  // --structure costs 1 on an Everest, not the RAW 2).
  const obsCap = await repcap(obs.pilotId);
  const atkCap = await repcap(atk.pilotId);
  for (let i = 0; i < obsCap - 1; i++) expectOk(await gm("roster", "repair", "--pilot", obs.pilotId, "--mech", obs.mechId, "--hp"));
  for (let i = 0; i < atkCap - 3; i++) expectOk(await gm("roster", "repair", "--pilot", atk.pilotId, "--mech", atk.mechId, "--hp"));
  expect((await printed(obs)).repairsRemaining).toBe(1);
  expect((await printed(atk)).repairsRemaining).toBe(3);

  // OBS alone pledging 4 overdraws its 1 remaining.
  expectRejected(
    await gm("roster", "restore-wreck", "--pilot", victim.pilotId, "--mech", victim.mechId, "--contrib", `${obs.pilotId}:${obs.mechId}:4`),
    "has 1 Repair(s) remaining but pledged 4",
  );
  expect((await printed(victim)).destroyed).toBe("wreck");
  expect((await printed(obs)).repairsRemaining).toBe(1);

  // OBS's 1 plus ATK's 3 (a different pilot) totals 4.
  const restored = expectOk(
    await gm(
      "roster", "restore-wreck", "--pilot", victim.pilotId, "--mech", victim.mechId,
      "--contrib", `${obs.pilotId}:${obs.mechId}:1`, "--contrib", `${atk.pilotId}:${atk.mechId}:3`, "--json",
    ),
  ).json!;
  expect(restored.printed).toEqual({ structure: 1, stress: 1 });

  // Both pools are really at 0: one more --hp repair rejects on each.
  expectRejected(await gm("roster", "repair", "--pilot", obs.pilotId, "--mech", obs.mechId, "--hp"), "costs 1 Repair(s) but only 0 of");
  expect((await printed(obs)).repairsRemaining).toBe(0);
  expectRejected(await gm("roster", "repair", "--pilot", atk.pilotId, "--mech", atk.mechId, "--hp"), "costs 1 Repair(s) but only 0 of");
  expect((await printed(atk)).repairsRemaining).toBe(0);

  // 11. Full Repair works directly on a wreck record (a GM force-applied Destroyed, dice-free).
  const wreckling = await mkmech("Wreckling");
  expectOk(await addMech(wreckling.pilotId, "Wreckling", "wreckling"));
  expectOk(await enc("place", "--combatant", "wreckling", "--to", "15,15"));
  expectOk(await enc("status", "add", "--combatant", "wreckling", "--status", "Destroyed", "--expiry", "scene"));
  const commitWreckling = expectOk(await enc("commit", "--mech", "wreckling", "--json")).json!;
  expect(commitWreckling.committed[0].record.destroyed).toBe("wreck");
  expectOk(await gm("roster", "full-repair", "--pilot", wreckling.pilotId, "--mech", wreckling.mechId));
  expect(await printed(wreckling)).toEqual({});
  expectOk(await addMech(wreckling.pilotId, "WrecklingReborn", "wreckling2"));
  expect((await state()).combatants.wreckling2?.kind).toBe("mech");

  // 12. Vaporized: Full Repair rejects; reprint clears it and the mech deploys again.
  expectRejected(
    await gm("roster", "full-repair", "--pilot", melter.pilotId, "--mech", melter.mechId),
    "was vaporized — wreckage not accessible, reprint required",
  );
  expect((await printed(melter)).destroyed).toBe("vaporized");
  expectOk(await gm("roster", "reprint", "--pilot", melter.pilotId, "--mech", melter.mechId));
  expect(await printed(melter)).toEqual({});
  expectOk(await addMech(melter.pilotId, "MelterReborn", "melter3"));
  expect((await state()).combatants.melter3?.kind).toBe("mech");
});
