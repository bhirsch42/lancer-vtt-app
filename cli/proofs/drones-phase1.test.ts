/**
 * DRONES over the `lvtt` command surface (`projects/drones-and-mines.md` Phase 1, `decisions/0074`).
 * Ported from `cli/scripts/drones-phase1.sh`.
 *
 * A drone is the first kind where `isCharacter` (tech-targetable, saves) diverges from `isActor`
 * (takes a turn): a non-actor character combatant, spawned directly with `add --drone`.
 *
 *  1. Two drones spawn with RAW's flat defaults: one GM-owned (no `--owner`), one PC-owned.
 *  2. Side (D3): the GM-owned drone reads `{NPC}`, the PC-owned one `{PC}`; `sideOf` for a drone
 *     derives from `controllerSlotId`, not kind.
 *  3. `activate-unit` on a drone is rejected: it is not an actor (D1/D2).
 *  4. Pass-through occupancy (D4): a hostile mech threads through the drone's cell mid-path but
 *     cannot end its move there.
 *  5. A tech attack against a drone is not rejected (D2) and hits vs its E-Defense (the engine's
 *     default is 8; RAW's DRONE tag gives none, and printed drones say 10 — d20=10 hits either way).
 *  6. A weapon's on-crit forced save (Power Knuckles' Hull save → Prone) resolves a real save
 *     against the PC-owned drone and fails (D2).
 *  7. The GM-owned drone is destroyed outright on the hit that drops it to 0 HP (D9).
 *
 * Everything runs as the GM (host key), as the script did. Dice, one stream in draw order:
 *  5. tech attack plain→d_npc: d20=10 (≥ 8 and ≥ 10) → 10.
 *  6. Power Knuckles crit cm→d_pc: to-hit 18 (+grit 6 = 24, crit), crit damage 2×1d3 keep
 *     highest (3,1) +1 = 4 leaves d_pc at 1 HP, on-crit Hull save d20=1 vs DC 16 fails → 18,3,1,1.
 *  7. fallback-weapon attack plain→d_npc: d20=10 hits, d6=6 vs 5 HP → destroyed → 10,6.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "drn";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The Power Knuckles on-crit rider is pack content from the core-rulebook sidecar.
  world = await ProofWorld.up({ dice: [10, 18, 3, 1, 1, 10, 6], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function combatants(): Promise<Record<string, JsonRecord>> {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

/** A level-0 Everest pilot; returns its pilot id and the mech's ids. */
async function mkmech(callsign: string, name: string, mechName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(
    await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
  );
  return { pilotId: pilot.pilotId as string, mechId: mech.mechId as string, loadoutId: mech.loadoutId as string };
}

const hasStatus = (c: JsonRecord, name: string) => (c.statuses ?? []).some((s: { name: string }) => s.name === name);

test("drones phase 1: spawn, side, activation exclusion, pass-through, tech attack, forced save, destroyed at 0 HP", async () => {
  // The plain attacker: level 0, unweaponed, so the fallback weapon strikes.
  const plain = await mkmech("Plain", "Plain Attacker", "Plainmech");

  // The crit attacker: level 12 (grit 6, save target 16), Power Knuckles on the Aux mount.
  const cm = await mkmech("Smasher", "Crit Attacker", "Knuckler");
  expectOk(await gm("roster", "set-level", "--pilot", cm.pilotId, "--level", "12"));
  expectOk(await gm("roster", "set-license", "--pilot", cm.pilotId, "--license", "nelson", "--rank", "3"));
  expectOk(
    await gm(
      "roster", "equip", "--pilot", cm.pilotId, "--mech", cm.mechId, "--loadout", cm.loadoutId,
      "--mount", "1", "--slot", "0", "--weapon", "mw_power_knuckles",
    ),
  );

  // The mover: level 0, Speed 4.
  const mover = await mkmech("Mover", "Mover", "Movermech");

  // 1. Spawn.
  expectOk(await enc("add", "--pilot", plain.pilotId, "--mech", "0", "--name", "Plain", "--combatant-id", "plain"));
  expectOk(await enc("add", "--pilot", cm.pilotId, "--mech", "0", "--name", "Smasher", "--combatant-id", "cm"));
  expectOk(await enc("add", "--pilot", mover.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("add", "--drone", "NPC Drone", "--combatant-id", "d_npc"));
  expectOk(await enc("add", "--drone", "PC Drone", "--owner", "test-slot-1", "--combatant-id", "d_pc"));
  expectOk(await enc("place", "--combatant", "plain", "--to", "6,4"));
  expectOk(await enc("place", "--combatant", "d_npc", "--to", "5,5"));
  expectOk(await enc("place", "--combatant", "cm", "--to", "6,0"));
  expectOk(await enc("place", "--combatant", "d_pc", "--to", "7,0"));
  expectOk(await enc("place", "--combatant", "mover", "--to", "4,5"));

  // 2. Side: the `{NPC}` / `{PC}` tag in the render is sideOf's output, so the render is the claim.
  const render = expectOk(await enc("show")).stdout.split("\n");
  const npcLine = render.find((l) => l.includes("d_npc"));
  const pcLine = render.find((l) => l.includes("d_pc"));
  expect(npcLine).toContain("{NPC}");
  expect(pcLine).toContain("{PC}");
  const spawned = await combatants();
  expect(spawned.d_npc!.kind).toBe("drone");
  expect(spawned.d_pc!.kind).toBe("drone");
  expect(spawned.d_npc!.controllerSlotId ?? null).toBeNull();
  expect(spawned.d_pc!.controllerSlotId).toBe("test-slot-1");

  // 3. Activation exclusion: a drone is not an actor.
  const actBefore = expectOk(await enc("show", "--json")).json!.state;
  expectRejected(await enc("activate-unit", "d_npc"), "not an actor");
  const actAfter = expectOk(await enc("show", "--json")).json!.state;
  expect(actAfter.activation).toEqual(actBefore.activation);
  expect(actAfter.combatants.d_npc).toEqual(actBefore.combatants.d_npc);

  // 4. Pass-through occupancy: the mover threads 4,5 → 5,5 (the drone) → 6,5, but cannot end on 5,5.
  // Every other column-5 cell within the mover's Speed 4 is solid, so 5,5 is the only way across.
  for (const y of [1, 2, 3, 4, 6, 7, 8, 9]) {
    expectOk(await enc("terrain", "set", "--cell", `5,${y}`, "--solid"));
  }
  expectOk(await enc("activate-unit", "mover"));
  expectOk(await enc("move", "--combatant", "mover", "--to", "6,5"));
  const through = await combatants();
  expect(through.mover!.pos).toMatchObject({ x: 6, y: 5 });
  // One cell with 2 move left, so the only thing stopping it is ending on the drone's cell.
  expectRejected(await enc("move", "--combatant", "mover", "--to", "5,5"), "cannot reach 5,5 from 6,5");
  const endBlocked = await combatants();
  expect(endBlocked.mover!.pos).toMatchObject({ x: 6, y: 5 });
  expect(endBlocked.d_npc!.pos).toMatchObject({ x: 5, y: 5 });
  expectOk(await enc("end-turn", "mover"));

  // 5. A tech attack against a drone resolves and hits (d20=10 vs the engine-default E-Defense 8).
  const tech = expectOk(await enc("attack", "plain", "d_npc", "--tech", "--json")).json!;
  expect(tech.hit).toBe(true);

  // 6. Power Knuckles crits d_pc; the on-crit Hull save fails and d_pc goes Prone.
  expect(hasStatus((await combatants()).d_pc!, "Prone")).toBe(false);
  expectOk(await enc("attack", "cm", "d_pc", "--weapon", "mw_power_knuckles"));
  const afterCrit = await combatants();
  expect(hasStatus(afterCrit.d_pc!, "Prone")).toBe(true);
  // 5 HP − 4 crit damage: d_pc survives at 1 HP.
  expect(afterCrit.d_pc!.current.hp).toBe(1);

  // 7. d_npc (still 5 HP: the tech attack dealt no damage) is destroyed by the 6-damage hit.
  expect(afterCrit.d_npc!.current.hp).toBe(5);
  const kill = expectOk(await enc("attack", "plain", "d_npc", "--json")).json!;
  expect(kill.destroyed).toBe(true);
  // D9: the typed state is Destroyed at 0 HP, not the pilot's Down-and-Out path.
  const dead = (await combatants()).d_npc!;
  expect(dead.current.hp).toBe(0);
  expect(hasStatus(dead, "Destroyed")).toBe(true);
  expect(hasStatus(dead, "Down and Out")).toBe(false);
});
