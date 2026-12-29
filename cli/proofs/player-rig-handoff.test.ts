/**
 * The REAL campaign rig can be handed to a PLAYER, and it still bulldozes once it is theirs
 * (Phase 4.1 of the terraformer work). Ported from `cli/scripts/player-rig-handoff.sh`.
 *
 * `encounter set-controller` moves the Terraforming Rig, spawned from `packs/session-one` through
 * the production load path, out of the GM's hands into player slot `alice` and onto the PC side in
 * one command. The terraformer chain (turn-start "Terraforming" marker, swept terrain and edge
 * walls, run-over) then works identically from the PC side, on the PC side's turn.
 *
 * What only this test covers: `set-controller.test.ts` proves the verb against a hand-built mech,
 * and the terraformer proof drives the real rig GM-owned and npc-side. Neither drives the real rig
 * from the PC side, which is how the encounter is run.
 *
 * The trap it pins (step 3): every NPC spawn is stamped `allegiance: "npc"`, so `--slot alice`
 * alone is REJECTED by the CLI guard (control with no turn to use it), and the refusal names
 * `--side pc` as the fix.
 *
 * Step 8b pins developer ruling 4.6 (2026-08-09): the rig runs over EVERYONE, allies included, on
 * purpose. It makes driving the rig a positioning problem for the party. If a future ruling spares
 * allies, flip 8b and change `bulldoze.ts`'s target filter; don't weaken it for any other reason.
 * Keep 8c (the hostile) paired with it: the pair discriminates "side-blind" from "broken". Before
 * 8b the side axis was held only by a coincidence of default allegiances in the terraformer proof
 * (a same-side-sparing filter leaves `bulldoze.test.ts` green).
 *
 * Everything runs as the GM (host key), as the script did: a GM-side read of authoritative state
 * proves the handoff. The player-socket ownership gate is proven in
 * `backend/src/ownershipGate.integration.test.ts`.
 *
 * Geometry (mirrors the terraformer proof): rig Size 4, Speed 5, anchored (0,0), footprint
 * x∈[0,3] y∈[0,3], driven to (5,0) so it ends at x∈[5,8]. The swept band is x∈[0,8], y∈[0,3].
 * Victims sit at x=4, swept but outside both footprints (the rig may not stop on an occupant).
 * Row y=0 carries no difficult terrain, so the 5-step path costs exactly Speed 5.
 *
 * Dice: `4,5` is the one 2d6 the sweep rolls (9), rolled once and shared across every target.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectExit, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "rig-handoff";
const CLASS_ID = "npcc_terraforming_rig";
const STAGE_PACK_SH = join(REPO_ROOT, "packs/session-one/scripts/stage-into-world.sh");

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    dice: [4, 5],
    playerSlots: ["alice"],
    worldName: "Session One",
    // Build packs/session-one and stage both halves (the .lcp and the sidecar) pre-boot, through
    // the one staging definition the dev setup and the other session-one proofs share.
    seed: async (dir) => {
      const proc = Bun.spawn(["bash", STAGE_PACK_SH, dir], { stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      if (code !== 0) throw new Error(`stage-into-world.sh exited ${code}\n${stdout}\n${stderr}`);
    },
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function snap(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

function markerCount(s: JsonRecord): number {
  return (s.combatants.rig.statuses ?? []).filter((x: { name: string }) => x.name === "Terraforming").length;
}

/** Chebyshev distance of a combatant from where it was placed. */
function knockback(s: JsonRecord, id: string, from: { x: number; y: number }): number {
  const p = s.combatants[id].pos;
  return Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y));
}

/** A 20-HP, 0-armor Everest (edit-base + set-hp), added under `id`. */
async function addMech({ callsign, name, mechName, id, hp20 }: { callsign: string; name: string; mechName: string; id: string; hp20: boolean }): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", callsign, "--combatant-id", id));
  if (hp20) {
    expectOk(await enc("edit-base", "--combatant", id, "--max-hp", "20", "--armor", "0"));
    expectOk(await enc("set-hp", "--combatant", id, "--hp", "20"));
  }
}

test("player-rig-handoff: the real session-one rig is handed to alice on the PC side and still bulldozes, allies included", async () => {
  // 0. The pack built and was staged into the world.
  expect(existsSync(join(world.dir, "packs/session-one.lcp"))).toBe(true);

  // 1. Spawn the real rig through the production load path (no --packs), and lay the lane.
  expectOk(await enc("add", "--npc", CLASS_ID, "--tier", "1", "--name", "Terraforming Rig", "--combatant-id", "rig"));
  expectOk(await enc("place", "--combatant", "rig", "--to", "0,0"));
  expectOk(await enc("terrain", "set", "--cell", "1,1", "--difficult", "2")); // under the rig's own start footprint
  expectOk(await enc("terrain", "set", "--cell", "4,2", "--solid")); // swept, off the travel row
  expectOk(await enc("terrain", "set", "--cell", "12,0", "--difficult", "2")); // CONTROL, outside the band
  expectOk(await enc("edge", "set", "--a", "2,1", "--b", "3,1", "--solid")); // swept
  expectOk(await enc("edge", "set", "--a", "14,8", "--b", "15,8", "--solid")); // CONTROL, outside the band

  // 2. The starting state: the REAL class, GM-owned and hostile-side. Both must change.
  const spawn = (await snap()).combatants.rig;
  expect({
    size: spawn.base.size,
    speed: spawn.base.speed,
    sourceRef: spawn.sourceRef,
    controllerSlotId: spawn.controllerSlotId ?? null,
    allegiance: spawn.base.allegiance,
  }).toEqual({ size: 4, speed: 5, sourceRef: CLASS_ID, controllerSlotId: null, allegiance: "npc" });

  // 3. The trap: `--slot alice` alone is refused by the CLI usage guard (exit 2, before anything
  // reaches the wire), the refusal names `--side pc` as the fix, and state is unchanged.
  const trap = expectExit(await enc("set-controller", "rig", "--slot", "alice"), EXIT.usage);
  expect(`${trap.stdout}\n${trap.stderr}`.toLowerCase()).toContain("--side pc");
  const guarded = (await snap()).combatants.rig;
  expect(guarded.controllerSlotId ?? null).toBeNull();
  expect(guarded.base.allegiance).toBe("npc");

  // 4. Hand it over: control AND side in one command.
  expectOk(await enc("set-controller", "rig", "--slot", "alice", "--side", "pc"));
  const handed = (await snap()).combatants.rig;
  expect(handed.controllerSlotId ?? null).toBe("alice");
  expect(handed.base.allegiance).toBe("pc");

  // 5. An ALLY and a HOSTILE in the swept band at x=4, and a far bystander as the control.
  await addMech({ callsign: "Ally", name: "Al Lie", mechName: "Allymech", id: "ally", hp20: true });
  expectOk(await enc("place", "--combatant", "ally", "--to", "4,1"));
  await addMech({ callsign: "Hostile", name: "Hos Tile", mechName: "Hosmech", id: "hostile", hp20: true });
  // Flip it hostile with the verb under test, the inverse direction.
  expectOk(await enc("set-controller", "hostile", "--gm", "--side", "npc"));
  expectOk(await enc("place", "--combatant", "hostile", "--to", "4,3"));
  await addMech({ callsign: "Bystander", name: "By Stander", mechName: "Bymech", id: "bystander", hp20: false });
  expectOk(await enc("place", "--combatant", "bystander", "--to", "14,8"));

  // The window for step 6: nothing has granted "Terraforming" yet (Engaged from the adjacent
  // hostile is legitimate and unrelated, so this is scoped to the marker).
  expect(markerCount(await snap())).toBe(0);

  // 6. Start the rig's turn on the PC side. No --activating: that would bypass the lifecycle path
  // that raises turn-start, and the pack's clause would never fire.
  expectOk(await enc("set-activation", "--side", "pc"));
  const activated = expectOk(await enc("activate-unit", "rig"));
  expect(`${activated.stdout}\n${activated.stderr}`).not.toContain("REJECTED");
  const turn = await snap();
  expect(turn.activation.activeSide).toBe("pc");
  expect(markerCount(turn)).toBe(1);

  // 7. Drive it (0,0) -> (5,0) with the ordinary move verb, as a PC-side unit.
  expectOk(await enc("move", "--combatant", "rig", "--to", "5,0", "--choice", "move_checkpoint:overwatch:hostile=decline"));

  // 8. The whole bulldoze still works from the PC side.
  const after = await snap();

  // 8a. Swept terrain and the swept edge wall are gone; the controls survive.
  expect(after.terrain["1,1"]).toBeUndefined();
  expect(after.terrain["4,2"]).toBeUndefined();
  expect(after.terrain["12,0"]).toEqual({ tile: "custom", properties: { moveCost: 2 } });
  const edges = Object.keys(after.edges);
  expect(edges).toHaveLength(1);
  expect(edges[0]).toContain("14,8");
  expect(edges[0]).toContain("15,8");

  // 8b. FRIENDLY FIRE, developer ruling 4.6: DELIBERATE, see the header. The pc-side ally took the
  // full 9 (20 -> 11) and was knocked back exactly 2 by its own side's rig.
  expect(after.combatants.ally.base.allegiance).toBe("pc");
  expect(after.combatants.ally.current.hp).toBe(11);
  expect(knockback(after, "ally", { x: 4, y: 1 })).toBe(2);

  // 8c. The hostile in the same band took the SAME shared roll: one 2d6, not one each.
  expect(after.combatants.hostile.current.hp).toBe(11);
  expect(knockback(after, "hostile", { x: 4, y: 3 })).toBe(2);

  // Control: the bystander is untouched, the rig finished at (5,0), and it is still alice's.
  expect(after.combatants.bystander.current.hp).toBe(10);
  expect(after.combatants.bystander.pos).toMatchObject({ x: 14, y: 8 });
  expect(after.combatants.rig.pos).toMatchObject({ x: 5, y: 0 });
  expect(after.combatants.rig.controllerSlotId ?? null).toBe("alice");
});
