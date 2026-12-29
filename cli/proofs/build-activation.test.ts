/**
 * The RAW hard-enforced ACTIVATION machine over the `lvtt` command surface (activation-engine-raw,
 * `decisions/0034`). Ported from `cli/scripts/build-activation.sh`.
 *
 *  1. A fresh fight opens on the PC side (R5 default).
 *  2. The two-phase turn: `activate-unit` starts a turn and fires the start-of-turn hooks;
 *     `end-turn` ends it, fires the end-of-turn hooks and flips the side.
 *  3. Those hooks fire on the PLAY path: a `save_ends` status re-saves on `activate-unit`, and a
 *     `target_next_turn_end` status expires on `end-turn`.
 *  4. Strict alternation PC <-> NPC; when one side is exhausted the other goes consecutively
 *     (RAW p.60).
 *  5. R5 cross-round: `end-round` opens the new round on the side that did NOT act last.
 *  6. An off-side `activate-unit` is rejected and changes nothing.
 *  7. `set-activation` (Tier-2 GM override) forces the situation by fiat; undo restores the exact
 *     prior activation state.
 *
 * Three PC mechs from one roster pilot plus one real NPC from the purchased pack fixture, staged
 * in its own packs dir passed via `--packs` as the script did. Everything runs as the GM, as the
 * bash harness did.
 *
 * Dice (`decisions/0163`): the `save_ends` re-save is `d20 + 0 - d6` vs DC 10 (axis-less +0 floor,
 * Impaired's difficulty d6), so it draws d20=20 then d6=1 -> 19, a pass.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "build-activation";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [20, 1, 20, 1, 20, 1] });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-act-packs-"));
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

/** The activation union: active side, round, and the unit mid-turn (null when nobody is acting). */
async function activation(): Promise<{ activeSide: string; round: number; activating: string | null; raw: JsonRecord }> {
  const a = (await state()).activation;
  return { activeSide: a.activeSide, round: a.round, activating: a.turn.phase === "acting" ? a.turn.actor : null, raw: a };
}

/** Every combatant carrying a status with this name. */
async function carriers(status: string): Promise<string[]> {
  const combatants = (await state()).combatants as Record<string, JsonRecord>;
  return Object.entries(combatants)
    .filter(([, c]) => (c.statuses ?? []).some((s: { name: string }) => s.name === status))
    .map(([id]) => id);
}

test("activation: player-first open, live turn hooks, alternation, uneven-side consecutive, R5 cross-round, hard reject, GM override + lossless undo", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy three PC mechs and one hostile NPC.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Vanguard", "--combatant-id", "p1"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Skirmisher", "--combatant-id", "p2"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Rearguard", "--combatant-id", "p3"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Assault Trooper", "--combatant-id", "n1"));

  // 2. Player-first open.
  expect((await activation()).activeSide).toBe("pc");

  // 3. A save_ends Stunned and a target_next_turn_end Impaired on p1.
  expectOk(await enc("status", "add", "--combatant", "p1", "--status", "Stunned", "--expiry", "save_ends"));
  expectOk(await enc("status", "add", "--combatant", "p1", "--status", "Impaired", "--expiry", "target_next_turn_end"));
  expect(await carriers("Stunned")).toEqual(["p1"]);
  expect(await carriers("Impaired")).toEqual(["p1"]);

  // 3a. Turn START re-saves Stunned: 20 + 0 - 1 = 19 >= 10, it clears. Impaired stays for now.
  expectOk(await enc("activate-unit", "p1"));
  expect(await carriers("Stunned")).toEqual([]);
  expect(await carriers("Impaired")).toEqual(["p1"]);

  // 3b. Turn END expires Impaired.
  expectOk(await enc("end-turn", "p1"));
  expect(await carriers("Impaired")).toEqual([]);

  // 4. Strict alternation: p1's turn flipped the side to the NPC.
  expect((await activation()).activeSide).toBe("npc");

  // 5. The NPC acts, and the side flips back to PC.
  expectOk(await enc("activate-unit", "n1"));
  expectOk(await enc("end-turn", "n1"));
  expect((await activation()).activeSide).toBe("pc");

  // 6. Uneven-side consecutive: the NPC side is exhausted, so after p2 the side stays PC.
  expectOk(await enc("activate-unit", "p2"));
  expectOk(await enc("end-turn", "p2"));
  expect((await activation()).activeSide).toBe("pc");

  // 7. p3 takes the last turn of the round: the PC side acts last.
  expectOk(await enc("activate-unit", "p3"));
  expectOk(await enc("end-turn", "p3"));

  // 8. R5 cross-round: round 2 opens on the NPC side, the side that did NOT act last.
  expectOk(await enc("end-round"));
  const r2 = await activation();
  expect(r2.round).toBe(2);
  expect(r2.activeSide).toBe("npc");

  // 9. Hard enforcement: an off-side activate-unit is rejected and the activation state is unchanged.
  expectRejected(await enc("activate-unit", "p1"), "is on the pc side but it is the npc side's turn");
  const rejected = await activation();
  expect(rejected.activeSide).toBe("npc");
  expect(rejected.activating).toBeNull();
  expect(rejected.raw).toEqual(r2.raw);

  // 10. The GM override forces the PC side by fiat; the once-rejected activation is now legal.
  expectOk(await enc("set-activation", "--side", "pc", "--round", "2"));
  expect((await activation()).activeSide).toBe("pc");
  expectOk(await enc("activate-unit", "p1"));
  expect((await activation()).activating).toBe("p1");

  // 11. Lossless undo: first the activation, then the override, back to the exact R5 state.
  expectOk(await enc("undo"));
  expect((await activation()).activating).toBeNull();
  expectOk(await enc("undo"));
  const undone = await activation();
  expect(undone.activeSide).toBe("npc");
  expect(undone.round).toBe(2);
  expect(undone.raw).toEqual(r2.raw);
});
