/**
 * `save_ends` durations over the `lvtt` command surface (combat-engine-v2 A6, `decisions/0163`).
 * Ported from `cli/scripts/save-ends.sh`.
 *
 *  1. A status added with `--expiry save_ends` is re-rolled as a save at its carrier's turn START
 *     (`activate-unit`). A pass clears it, and the re-save is a recorded, undoable resolution.
 *  2. `--stat <axis>` mints a save_ends that names its HASE axis (D4/D5); `--stat` without
 *     `--expiry save_ends` is a usage error, never a silent no-op.
 *  3. Stunned's HULL/AGILITY auto-fail is scoped per instance (D6): one carrier with a Stunned
 *     (hull) and a Tagged (systems) save_ends activates once; the hull save auto-fails and
 *     persists, the systems save rolls normally and clears.
 *
 * Dice: every face is 15. def's Stunned is a bare `save_ends` (no axis), so its re-save is a
 * bare d20 vs DC 10 with the RAW +0 floor (core book `:1090`): 15 passes. The old flat +10 made
 * every face pass; do not restore a bonus. The stream is over-provisioned; unused faces are
 * harmless.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "save-ends";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 15, 15, 15, 15, 15, 15, 15] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

type Status = { name: string; expiry: { kind: string; stat?: string } };

/** Every combatant's statuses, keyed by combatant id. */
async function statuses(): Promise<Record<string, Status[]>> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const out: Record<string, Status[]> = {};
  for (const [id, c] of Object.entries<any>(state.combatants)) out[id] = c.statuses ?? [];
  return out;
}

function named(list: Status[], name: string): Status | undefined {
  return list.find((s) => s.name === name);
}

/** Build a level-0 Everest pilot and deploy it as `id`. */
async function deploy(who: string, id: string, displayName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", `${who}-cs`, "--name", `${who} pilot`, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${who}-mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", displayName, "--combatant-id", id));
}

test("save-ends: re-save at turn start clears on a pass and is undoable; --stat axis; Stunned's hull auto-fail is scoped per instance", async () => {
  await deploy("atk", "atk", "Attacker");
  await deploy("def", "def", "Defender");

  // Step 2: a bare save_ends Stunned on def.
  expectOk(await enc("status", "add", "--combatant", "def", "--status", "Stunned", "--expiry", "save_ends"));
  const s0 = await statuses();
  expect(named(s0.def!, "Stunned")?.expiry).toEqual({ kind: "save_ends" });

  // Step 3: def's turn starts; d20 15 + 0 >= DC 10 passes and Stunned ends.
  expectOk(await enc("activate-unit", "def"));
  const s1 = await statuses();
  expect(Object.values(s1).flat().some((s) => s.name === "Stunned")).toBe(false);

  // Step 4: the re-save is a recorded resolution; undo restores Stunned.
  expectOk(await enc("undo"));
  const s2 = await statuses();
  expect(named(s2.def!, "Stunned")?.expiry).toEqual({ kind: "save_ends" });

  // Step 5: --stat mints a save_ends carrying its axis, and `encounter show` renders it.
  expectOk(await enc("status", "add", "--combatant", "atk", "--status", "Marked", "--expiry", "save_ends", "--stat", "hull"));
  const s3 = await statuses();
  expect(named(s3.atk!, "Marked")?.expiry).toEqual({ kind: "save_ends", stat: "hull" });
  expect(expectOk(await enc("show")).stdout).toContain("Marked (save_ends:hull)");

  // Step 6: --stat without --expiry save_ends is a usage error, and nothing is added.
  const bogus = expectExit(await enc("status", "add", "--combatant", "atk", "--status", "Bogus", "--stat", "hull"), EXIT.usage);
  expect(bogus.stderr).toContain("--stat only applies with --expiry save_ends");
  const s3b = await statuses();
  expect(named(s3b.atk!, "Bogus")).toBeUndefined();
  expect(s3b).toEqual(s3);

  // Step 7: a third combatant carries a hull Stunned and a systems Tagged save_ends at once.
  await deploy("stun", "stun", "Stun");
  expectOk(await enc("status", "add", "--combatant", "stun", "--status", "Stunned", "--expiry", "save_ends", "--stat", "hull"));
  expectOk(await enc("status", "add", "--combatant", "stun", "--status", "Tagged", "--expiry", "save_ends", "--stat", "systems"));
  const s4 = await statuses();
  expect(named(s4.stun!, "Stunned")?.expiry).toEqual({ kind: "save_ends", stat: "hull" });
  expect(named(s4.stun!, "Tagged")?.expiry).toEqual({ kind: "save_ends", stat: "systems" });

  // Step 8: one activation fires both re-saves. The hull save auto-fails (Stunned persists);
  // the systems save rolls 15 + 0 >= 10 and Tagged clears.
  expectOk(await enc("activate-unit", "stun"));
  const s5 = await statuses();
  expect(named(s5.stun!, "Stunned")?.expiry).toEqual({ kind: "save_ends", stat: "hull" });
  expect(Object.values(s5).flat().some((s) => s.name === "Tagged")).toBe(false);
});
