/**
 * The GM override (`gm_force`, `decisions/0209`) and the GM reload setter (`set_weapon_loaded`),
 * driven through `lvtt` on a REAL tier-1 `npcc_sniper` spawned from the v3 Massif fixture.
 *
 * The Sniper's Loading rifle is marked spent with `set-loaded --unloaded`. On the Sniper's turn the
 * gameplay Skirmish and Barrage are refused; `force attack` fires it, prints GM OVERRIDE, spends the
 * Full action a Barrage of it would, and leaves the rifle spent. Off its turn (the PC side acting) it fires again and spends
 * nothing. `set-loaded` reloads it, and undo takes the reload back.
 *
 * Dice: the rifle's Accuracy +2 draws two d6 after each d20. Both forced shots miss (2 + 2 + 1 = 5
 * against Evasion 8), so the target's HP never moves and no Brace or structure check draws.
 *
 * The Sniper's rifle is Superheavy, so its gameplay path is a Barrage (a Skirmish refuses it); a
 * forced attack is a Skirmish-shaped `request_attack`, which the override lets fire it.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "gm-override";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [2, 1, 1, 2, 1, 1] });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-gm-override-packs-"));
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

test("gm-override: a spent Loading rifle is refused, force attack fires it on and off turn, set-loaded reloads it", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--npc", "sniper", "--tier", "1", "--packs", packs, "--name", "Sniper", "--combatant-id", "sniper"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "target"));
  expectOk(await enc("place", "--combatant", "sniper", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "5,0"));

  const rifle = (await state()).combatants["sniper"].base.weapons.find((w: JsonRecord) => w.loading === true);
  expect(rifle).toBeDefined();
  const key: string = rifle.instanceId ?? rifle.id;
  const loaded = async (): Promise<number | undefined> => (await state()).combatants["sniper"].current.resources?.[`loaded:${key}`];

  // The reload didn't go through: mark the rifle spent by fiat.
  expectOk(await enc("set-loaded", "--combatant", "sniper", "--weapon", key, "--unloaded"));
  expect(await loaded()).toBe(0);

  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "sniper"));

  // The gameplay attacks are refused: a Skirmish can't fire a Superheavy weapon, and the Barrage
  // that can is refused for Loading. Nothing is drawn.
  expectRejected(await enc("attack", "sniper", "target", "--weapon", key), "can only be fired as part of a barrage");
  expectRejected(await enc("barrage", "sniper", "--weapon", key, "--target", "target", "--mounts", key), "is not loaded (Loading)");

  // Forced on the Sniper's own turn: it fires, priced as the Barrage a Superheavy rifle takes (the
  // Full action, the barrage ledger), and the rifle stays spent.
  const onTurn = expectOk(await enc("force", "attack", "sniper", "target", "--weapon", key, "--json")).json!;
  expect(onTurn.forced).toBe(true);
  expect(onTurn.hit).toBe(false);
  const afterOnTurn = await state();
  expect(afterOnTurn.activation.turn.budget.actions).toBe(0);
  expect(afterOnTurn.activation.turn.budget.actionUses.barrage).toBe(1);
  expect(await loaded()).toBe(0);

  // Off its turn: the PC side acts, and the forced shot spends nothing of that turn's budget.
  expectOk(await enc("end-turn", "sniper"));
  expectOk(await enc("activate-unit", "target"));
  const before = (await state()).activation.turn;
  const offTurn = expectOk(await enc("force", "attack", "sniper", "target", "--weapon", key));
  expect(offTurn.stdout).toContain("GM OVERRIDE");
  expect((await state()).activation.turn).toEqual(before);

  // The GM reload setter: loaded again; undo takes it back.
  expectOk(await enc("set-loaded", "--combatant", "sniper", "--weapon", key));
  expect(await loaded()).toBe(1);
  expectOk(await enc("undo"));
  expect(await loaded()).toBe(0);
});

test("gm-override: `force <verb>` forces a move past Speed off-turn and a Hide in the open; it refuses a command, a reaction and a session verb", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--npc", "sniper", "--tier", "1", "--packs", packs, "--name", "Sniper", "--combatant-id", "sniper"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "target"));
  expectOk(await enc("place", "--combatant", "sniper", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "5,0"));
  expectOk(await enc("activate-unit", "target"));
  const turn = (await state()).activation.turn;
  const speed: number = (await state()).combatants["sniper"].base.speed;
  expect(speed).toBeLessThan(6);

  // Off the Sniper's turn the gameplay move is refused; forced, it walks 6 spaces past its Speed and
  // the Everest's turn is untouched.
  expectRejected(await enc("move", "--combatant", "sniper", "--to", "0,6"), "cannot move while it is");
  expectOk(await enc("force", "move", "--combatant", "sniper", "--to", "0,6"));
  expect((await state()).combatants["sniper"].pos).toMatchObject({ x: 0, y: 6 });
  expect((await state()).activation.turn).toEqual(turn);

  // Hide in the open (the Everest has a clear line): refused, then forced.
  expectRejected(await enc("hide", "sniper"), "Hide");
  expectOk(await enc("force", "hide", "sniper"));
  expect((await state()).combatants["sniper"].statuses.some((s: JsonRecord) => s.name === "Hidden")).toBe(true);

  // What the override doesn't force is refused before anything is sent.
  const before = await state();
  expectRejected(await enc("force", "place", "--combatant", "sniper", "--to", "3,3"), "force: place sends a place_token, which the GM override doesn't force");
  expectRejected(await enc("force", "attack", "target", "sniper", "--overwatch"), "force: attack sends a request_attack, which the GM override doesn't force");
  const usage = await enc("force", "autoplay");
  expect(usage.exitCode).toBe(2);
  expect(usage.stderr).toContain("force: autoplay sends no action the GM override forces");
  expect((await state()).combatants["sniper"].pos).toEqual(before.combatants["sniper"].pos);
});
