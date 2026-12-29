/**
 * The terraformer bulldoze, end to end, against the REAL campaign pack (`packs/session-one/`), the
 * real spawn path and a real turn. Ported from `cli/scripts/terraformer.sh`.
 *
 * The rig's marker is a bare string: the pack authors it (`packs/session-one/sidecar/overlay/
 * npcf_terraforming_treads.json` -> `add_status`) and the engine reads it (`TERRAFORMING_STATUS` in
 * `packages/domain/src/encounter/movement.ts`), with `z.string()` between them. When the two
 * disagree nothing else reds: the pack parses, the rig spawns, and it drives into a wall and stops.
 * So this test spawns the real class, asserts the status is ABSENT at spawn, starts a real turn
 * (no `--activating`, which would bypass turn-start), asserts the pack's clause granted
 * "Terraforming" exactly once, then moves and reads the ground back.
 *
 * Geometry: the rig is Size 4, Speed 5. It starts at (0,0) (footprint x,y in [0,3]) and drives to
 * (5,0) (footprint x in [5,8], y in [0,3]), so the swept band is x in [0,8], y in [0,3]. Steps 1-5
 * put victims and obstacles in the strip x = 4 (swept, under neither footprint). Step 6 puts
 * occupants under the destination footprint: the rig may end its move on them, runs them over,
 * and moves each one still under it to the nearest free space.
 *
 * Dice: each sweep rolls 2d6 once, shared across every target. Step 4b's sweep draws (4,5), step
 * 6b's the second pair and step 6g's the third; nothing else draws. The victim's Overwatch offer is
 * declined at the checkpoint, so no reaction dice are drawn.
 *
 * Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "tf";
const CLASS_ID = "npcc_terraforming_rig";
const STAGE_PACK_SH = join(REPO_ROOT, "packs/session-one/scripts/stage-into-world.sh");
const DECLINE_OVERWATCH = "move_checkpoint:overwatch:victim=decline";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    dice: [4, 5, 4, 5, 4, 5],
    // Build packs/session-one from its tracked content and stage both halves (the .lcp and the
    // sidecar) before boot, through the one script that defines "staged".
    seed: (dir) => {
      const staged = Bun.spawnSync(["bash", STAGE_PACK_SH, dir], { stderr: "pipe" });
      if (staged.exitCode !== 0) throw new Error(`stage-into-world failed: ${staged.stderr.toString()}`);
    },
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function snap(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

function markerCount(s: JsonRecord): number {
  return (s.combatants.rig.statuses ?? []).filter((x: { name: string }) => x.name === "Terraforming").length;
}

function statusNames(s: JsonRecord, id: string): string[] {
  return (s.combatants[id].statuses ?? []).map((x: { name: string }) => x.name);
}

/** True when two combatants' square footprints (pos + size, anchored top-left) share a cell. */
function overlaps(s: JsonRecord, idA: string, idB: string): boolean {
  const a = s.combatants[idA];
  const b = s.combatants[idB];
  const sa = Math.max(1, Math.ceil(a.base.size));
  const sb = Math.max(1, Math.ceil(b.base.size));
  return a.pos.x < b.pos.x + sb && b.pos.x < a.pos.x + sa && a.pos.y < b.pos.y + sb && b.pos.y < a.pos.y + sa;
}

/** A level-0 Everest fielded as `combatantId`. */
async function fieldEverest(callsign: string, name: string, combatantId: string): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", callsign, "--combatant-id", combatantId));
}

/** Start the rig's turn with the gameplay verb; a turn-gate refusal must not pass as a start. */
async function activateRig(): Promise<void> {
  const r = expectOk(await enc("activate-unit", "rig"));
  expect(`${r.stdout}\n${r.stderr}`).not.toContain("REJECTED");
}

test("the real session-one rig is granted Terraforming at turn start, bulldozes its swept band, ends on occupants, and undoes as one", async () => {
  // 0. The pack was built into the world before boot.
  expect(existsSync(join(world.dir, "packs/session-one.lcp"))).toBe(true);

  // 1. Terrain (custom and catalogue-tile cells) and an edge wall inside the swept band, plus a control cell and edge outside it.
  expectOk(await enc("terrain", "set", "--cell", "1,1", "--difficult", "2")); // under the rig's own start footprint
  expectOk(await enc("terrain", "set", "--cell", "4,2", "--solid")); // swept, off the travel row
  expectOk(await enc("terrain", "set", "--cell", "12,0", "--difficult", "2")); // control
  // Catalogue tiles, the v20 shape landing-zone is painted in (decisions/0185): one swept, one control.
  expectOk(await enc("terrain", "set", "--cell", "2,3", "--tile", "trees")); // swept
  expectOk(await enc("terrain", "set", "--cell", "13,0", "--tile", "deadfall")); // control
  expectOk(await enc("edge", "set", "--a", "2,1", "--b", "3,1", "--solid")); // swept
  expectOk(await enc("edge", "set", "--a", "14,8", "--b", "15,8", "--solid")); // control

  // 2. Spawn the real rig from <world>/packs (no --packs flag). No status is added by hand.
  expectOk(await enc("add", "--npc", CLASS_ID, "--tier", "1", "--name", "Terraforming Rig", "--combatant-id", "rig"));
  expectOk(await enc("place", "--combatant", "rig", "--to", "0,0"));
  const spawned = await snap();
  expect(spawned.combatants.rig.base.size).toBe(4);
  expect(spawned.combatants.rig.base.speed).toBe(5);
  expect(spawned.combatants.rig.sourceRef).toBe(CLASS_ID);
  // The before/after window: absent at spawn, so step 4a can only be satisfied by the pack's clause.
  expect(statusNames(spawned, "rig")).toEqual([]);

  // 3. A victim mech and a crate in the swept strip x = 4, and a far bystander as a control.
  await fieldEverest("Victim", "Vic Tim", "victim");
  expectOk(await enc("edit-base", "--combatant", "victim", "--max-hp", "20", "--armor", "0"));
  expectOk(await enc("set-hp", "--combatant", "victim", "--hp", "20"));
  expectOk(await enc("place", "--combatant", "victim", "--to", "4,1"));
  expectOk(await enc("add", "--object", "Crate", "--size", "1", "--combatant-id", "crate"));
  expectOk(await enc("set-hp", "--combatant", "crate", "--hp", "5")); // under the 9-damage sweep
  expectOk(await enc("place", "--combatant", "crate", "--to", "4,3"));
  await fieldEverest("Bystander", "By Stander", "bystander");
  expectOk(await enc("place", "--combatant", "bystander", "--to", "14,8"));

  // 4. Start a real turn: set the side with the GM override, start the turn with the gameplay verb.
  expectOk(await enc("set-activation", "--side", "npc"));
  await activateRig();

  // 4a. The status the content granted is the string the engine reads, written out here literally.
  const turn = await snap();
  expect(markerCount(turn)).toBe(1);

  // 4b. Drive (0,0) -> (5,0) with the ordinary gameplay move verb.
  expectOk(await enc("move", "--combatant", "rig", "--to", "5,0", "--choice", DECLINE_OVERWATCH));

  const after = await snap();
  // 5a. Swept terrain and the swept edge wall are gone; the control cell and edge survive.
  expect(after.terrain["1,1"]).toBeUndefined();
  expect(after.terrain["4,2"]).toBeUndefined();
  expect(after.terrain["2,3"]).toBeUndefined();
  expect(after.terrain["12,0"]).toEqual({ tile: "custom", properties: { moveCost: 2 } });
  expect(after.terrain["13,0"]).toEqual({ tile: "deadfall" });
  const edgeKeys = Object.keys(after.edges);
  expect(edgeKeys.length).toBe(1);
  expect(edgeKeys[0]).toContain("14,8");
  expect(edgeKeys[0]).toContain("15,8");

  // 5b. The victim took the shared 9 (armor 0) and was knocked back exactly 2 from (4,1).
  const vpos = after.combatants.victim.pos;
  expect(after.combatants.victim.current.hp).toBe(11);
  expect(vpos.x === 4 && vpos.y === 1).toBe(false);
  expect(Math.max(Math.abs(vpos.x - 4), Math.abs(vpos.y - 1))).toBe(2);

  // 5c. The crate (5 HP) is destroyed by the same hit.
  expect(after.combatants.crate.current.hp).toBe(0);
  expect(statusNames(after, "crate")).toContain("Destroyed");

  // Control: the bystander outside the band is untouched.
  expect(after.combatants.bystander.current.hp).toBe(10);
  expect(after.combatants.bystander.pos).toMatchObject({ x: 14, y: 8 });

  // The rig completed its move.
  expect(after.combatants.rig.pos).toMatchObject({ x: 5, y: 0 });

  // 5d. ONE undo restores the whole bulldoze and the rig's own move together (decisions/0100).
  expectOk(await enc("undo"));
  const undone1 = await snap();
  expect(undone1.terrain["1,1"]).toEqual({ tile: "custom", properties: { moveCost: 2 } });
  expect(undone1.terrain["2,3"]).toEqual({ tile: "trees" });
  expect(Object.keys(undone1.edges).length).toBe(2);
  expect(undone1.combatants.victim.current.hp).toBe(20);
  expect(undone1.combatants.victim.pos).toMatchObject({ x: 4, y: 1 });
  expect(undone1.combatants.crate.current.hp).toBe(5);
  expect(statusNames(undone1, "crate")).not.toContain("Destroyed");
  expect(undone1.combatants.rig.pos).toMatchObject({ x: 0, y: 0 });
  expect(undone1.activation.turn.budget.move).toBe(5);

  // A second undo un-starts the turn, and the marker goes with it: only the turn-start clause put it there.
  expectOk(await enc("undo"));
  const undone2 = await snap();
  expect(undone2.activation.activeSide).toBe("npc");
  expect(undone2.activation.turn.phase).toBe("idle");
  expect(undone2.combatants.rig.pos).toMatchObject({ x: 0, y: 0 });
  expect(markerCount(undone2)).toBe(0);

  // 6. The rig ends its move on occupants: a mech and a blocking object under its destination.
  // 6a. Crate out of the band, victim at (6,1), a blocking barrel at (7,2).
  expectOk(await enc("place", "--combatant", "crate", "--to", "12,6"));
  expectOk(await enc("place", "--combatant", "victim", "--to", "6,1"));
  expectOk(await enc("add", "--object", "Barrel", "--size", "1", "--blocks-movement", "--combatant-id", "barrel"));
  expectOk(await enc("place", "--combatant", "barrel", "--to", "7,2"));
  const setup = await snap();
  expect(setup.combatants.victim.pos).toMatchObject({ x: 6, y: 1 });
  expect(setup.combatants.victim.current.hp).toBe(20);
  expect(setup.combatants.barrel.pos).toMatchObject({ x: 7, y: 2 });
  expect(setup.combatants.barrel.current.hp).toBe(10);
  expect(setup.combatants.barrel.base.objectProfile?.blocksMovement).toBe(true);
  expect(setup.combatants.crate.pos).toMatchObject({ x: 12, y: 6 });

  // Restart the rig's turn and re-check the marker.
  await activateRig();
  expect(markerCount(await snap())).toBe(1);

  // 6b. The same (0,0) -> (5,0) move, ending on both occupants. The script tolerated a refusal
  // here so 6c could name it; the port asserts the move is accepted outright.
  expectOk(await enc("move", "--combatant", "rig", "--to", "5,0", "--choice", DECLINE_OVERWATCH));
  const after6 = await snap();

  // 6c. The move was accepted: the rig sits at (5,0).
  expect(after6.combatants.rig.pos).toMatchObject({ x: 5, y: 0 });

  // 6d. Both occupants took the one shared 9-damage hit (armor 0).
  expect(after6.combatants.victim.current.hp).toBe(11);
  expect(after6.combatants.barrel.current.hp).toBe(1);

  // 6e. No footprint overlaps the rig's final footprint, or each other.
  expect(overlaps(after6, "victim", "rig")).toBe(false);
  expect(overlaps(after6, "barrel", "rig")).toBe(false);
  expect(overlaps(after6, "victim", "barrel")).toBe(false);

  // 6f. One undo restores the rig, both occupants' positions and HP, and the move budget.
  expectOk(await enc("undo"));
  const undo6 = await snap();
  expect(undo6.combatants.rig.pos).toMatchObject({ x: 0, y: 0 });
  expect(undo6.combatants.victim.pos).toMatchObject({ x: 6, y: 1 });
  expect(undo6.combatants.victim.current.hp).toBe(20);
  expect(undo6.combatants.barrel.pos).toMatchObject({ x: 7, y: 2 });
  expect(undo6.combatants.barrel.current.hp).toBe(10);
  expect(undo6.activation.turn.budget.move).toBe(5);

  // 6g. An occupant ON the destination anchor has no knockback direction: the move stands, the
  // occupant is moved clear, and `encounter move` prints the no-op warning. The render is the claim.
  expectOk(await enc("place", "--combatant", "victim", "--to", "5,0"));
  const move6g = expectOk(await enc("move", "--combatant", "rig", "--to", "5,0", "--choice", DECLINE_OVERWATCH));
  const after6g = await snap();
  expect(after6g.combatants.rig.pos).toMatchObject({ x: 5, y: 0 });
  expect(overlaps(after6g, "victim", "rig")).toBe(false);
  expect(`${move6g.stdout}\n${move6g.stderr}`).toMatch(/^ {2}! bulldoze: could not place victim's/m);
});

/**
 * terraformer-clears-assets (developer, 2026-09-29): "the terraformers 1: are allowed to walk over
 * assets like trees, and 2: delete them properly on contact". Same rig and drive as above,
 * (0,0) -> (5,0), band x in [0,8], y in [0,3]. A Size-3 scale tree at anchor (6,1) covers x in
 * [5,7], y in [0,2], under the destination footprint, which on main refused the move. A vertical
 * fallen trunk from (4,2) has sections at y = 2..5, so the band touches the first two. A hauler
 * wreck sits at (8,3). No dice are drawn: nothing in the band is run over.
 */
test("the rig drives onto a tree and removes every map asset its band touches, a trunk only where touched; one undo restores them", async () => {
  expectOk(await enc("add", "--npc", CLASS_ID, "--tier", "1", "--name", "Terraforming Rig", "--combatant-id", "rig"));
  expectOk(await enc("place", "--combatant", "rig", "--to", "0,0"));
  expectOk(await enc("add", "--asset", "scale-tree", "--at", "6,1", "--combatant-id", "tree"));
  expectOk(await enc("add", "--asset", "fallen-trunk", "--at", "4,2", "--sections", "4", "--axis", "v", "--combatant-id", "log"));
  expectOk(await enc("add", "--asset", "hauler-wreck", "--at", "8,3", "--combatant-id", "hulk"));
  expectOk(await enc("set-activation", "--side", "npc"));
  await activateRig();
  const before = await snap();
  const assetIds = ["tree", "log:0", "log:1", "log:2", "log:3", "hulk"];
  for (const id of assetIds) expect(before.combatants[id]).toBeDefined();

  const move = expectOk(await enc("move", "--combatant", "rig", "--to", "5,0"));
  expect(`${move.stdout}\n${move.stderr}`).not.toContain("! ");
  const after = await snap();
  expect(after.combatants.rig.pos).toMatchObject({ x: 5, y: 0 });
  for (const id of ["tree", "log:0", "log:1", "hulk"]) {
    expect(after.combatants[id]).toBeUndefined();
    expect(after.order).not.toContain(id);
  }
  // The sections the band missed stay, untouched.
  expect(after.combatants["log:2"]).toMatchObject({ pos: { x: 4, y: 4 }, current: { hp: 10 } });
  expect(after.combatants["log:3"]).toMatchObject({ pos: { x: 4, y: 5 }, current: { hp: 10 } });
  // No remains: the tree's cells carry no deadfall.
  for (const key of ["5,0", "6,1", "7,2"]) expect(after.terrain[key]).toBeUndefined();

  expectOk(await enc("undo"));
  const undone = await snap();
  expect(undone.combatants.rig.pos).toMatchObject({ x: 0, y: 0 });
  for (const id of assetIds) expect(undone.combatants[id]).toEqual(before.combatants[id]);
  expect(undone.order).toEqual(before.order);
});
