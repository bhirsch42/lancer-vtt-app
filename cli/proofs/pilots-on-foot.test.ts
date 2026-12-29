/**
 * PILOTS ON FOOT over the `lvtt` command surface (`pilots-on-foot-combat` Phases 1-5, Lancer Core
 * pp.73-76). Ported from `cli/scripts/pilots-on-foot.sh`.
 *
 *  - Direct deploy: `encounter add --pilot <ref> --on-foot` spawns a `kind: "pilot"` combatant off
 *    `ComputedPilot.combat` (GRIT-derived save target, Biological, no heat track). `--mech` with
 *    `--on-foot` is a usage error.
 *  - Fight: GHOST's Light A/C carries Sidearm, so Fight is a Quick action that fires twice a turn
 *    (`decisions/0052`); a third is over budget.
 *  - Biological: a natural Invade is rejected as immune; the GM's `force attack` lands 2 Heat, which
 *    becomes 2 Energy HP damage because the pilot has no heat track.
 *  - A pilot at 0 HP goes down, not destroyed. Search contests a Hidden pilot's GRIT (its agility).
 *  - Dismount/Mount round-trips; Eject persists through `commit` to the next deploy until
 *    `roster full-repair` clears it (D9.5).
 *  - Killing a piloted mech ejects the pilot next to the wreck, un-acted and targetable; its first
 *    0-HP hit is Down and Out, the next (against the Stunned-capped Evasion 5) kills it.
 *  - A meltdown vaporizes the mech with no ejection, and its blast downs an on-foot bystander.
 *  - Jockey: attach, ride a multi-hex move, Distract, get shaken off.
 *  - Reload: a Loading pilot weapon fires, is rejected unloaded, reloads to true absence, fires again.
 *
 * The script ran every scene in its own encounter room inside one world, on one shared dice
 * stream, so a scene that skipped a draw shifted every later die and turned a later assert red.
 * The scripted stream only fails when it runs out, never when dice are left over, so this file
 * keeps that property by running the scenes in two worlds, each a `describe` whose tests share
 * one world and one contiguous run of the script's `LVTT_DICE`, in the script's order:
 *  - 0, A, B, C, D on `15,15,15,15,6,15,5`, plus a sentinel pair `1,20` that D consumes with a
 *    second search. A skipped draw anywhere in A-D leaves the searcher a different die, and D's
 *    first search (must reveal) or its second (must not) goes red.
 *  - E, F, G, H, I, J on the rest of the stream. E and F must draw nothing: a draw there takes
 *    G's first to-hit (15) and G's Structure check goes red. A draw skipped in G, H or I shifts
 *    the next scene's dice (I's jockey contest and J's HP 12 check are the tripwires). J's last
 *    to-hit is the stream's tail and has no later check, as in the script.
 * A test in a `describe` depends on the ones before it (shared world, shared stream), so a red
 * early in a block usually reds the rest of it; read the first failure. For the same reason a
 * `-t` filter that skips earlier tests in a block misaligns the dice and is not a valid run.
 * Everything runs as the GM (host key), as the script did.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT } from "../src/report";
import {
  NPC_PACK_FIXTURE,
  PROOF_TIMEOUT_MS,
  ProofWorld,
  expectExit,
  expectOk,
  expectRejected,
  type JsonRecord,
  type Lvtt,
  type WorldOptions,
} from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld | undefined;
let gm: Lvtt;
/** The NPC pack in a side folder passed by `--packs`, as the script staged it (the server never loads it). */
let packs: string;

beforeAll(async () => {
  packs = await mkdtemp(join(tmpdir(), "lvtt-pof-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterAll(async () => {
  await rm(packs, { recursive: true, force: true });
});

/** One world for a `describe` block, on one contiguous slice of the script's dice stream. */
function sharedWorld(opts: WorldOptions): void {
  beforeAll(async () => {
    world = await ProofWorld.up(opts);
    gm = world.gm;
  });
  afterAll(async () => {
    await world?.down();
    world = undefined;
  });
}

/** `lvtt encounter <args> --encounter <room>`. */
function room(name: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", name);
}

async function state(enc: ReturnType<typeof room>): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

function statusNames(c: JsonRecord): string[] {
  return (c.statuses ?? []).map((s: { name: string }) => s.name);
}

async function onFootPilot(callsign: string, level: number, gear?: string): Promise<string> {
  const id = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", `On-Foot ${callsign}`, "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", id, "--level", String(level)));
  if (gear !== undefined) expectOk(await gm("roster", "add-gear", "--pilot", id, "--gear", gear));
  return id;
}

/** The script's `mk_mech_pilot`: a pilot at `level` with one Everest. */
async function mechPilot(callsign: string, level: number): Promise<string> {
  const p = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", `${callsign} Pilot`, "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", p, "--level", String(level)));
  const m = expectOk(await gm("roster", "create-mech", "--pilot", p, "--name", `${callsign} Mech`, "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", p, "--mech", m, "--frame", "mf_standard_pattern_i_everest"));
  return p;
}

describe("0, A, B, C, D (one world, one dice stream)", () => {
  // Dice, in order: A Fight 1 and 2 to-hit; B force attack to-hit; C to-hit and 1d6; D searcher
  // and target d20s; then D's sentinel pair (searcher 1, target 20).
  sharedWorld({ dice: [15, 15, 15, 15, 6, 15, 5, 1, 20] });

  test("0 + A: --on-foot rejects --mech; direct deploy is a Biological pilot; Sidearm Fight fires twice, a third is over budget", async () => {
    // Dice: Fight 1 to-hit, Fight 2 to-hit.
    const ghost = await onFootPilot("Ghost", 2, "pg_light_a_c"); // grit 1: HP 7, saveTarget 11
    const rook = await mechPilot("Rook", 0);

    // 0. --on-foot + --mech is one spawn shape too many: a usage error, and nothing spawns.
    const usage = room("usage");
    const both = await usage("add", "--pilot", ghost, "--on-foot", "--mech", "0");
    expectExit(both, EXIT.usage);
    expect(`${both.stdout}\n${both.stderr}`).toMatch(/--mech is meaningless for a direct on-foot pilot deploy/);
    expect(Object.keys((await state(usage)).combatants ?? {})).toEqual([]);

    const enc = room("foot-fight");
    expectOk(await enc("add", "--pilot", ghost, "--on-foot", "--name", "Ghost (foot)", "--combatant-id", "foot"));
    expectOk(await enc("add", "--pilot", rook, "--mech", "0", "--name", "Rook (mech)", "--combatant-id", "mech1"));
    expectOk(await enc("place", "--combatant", "foot", "--to", "0,0"));
    expectOk(await enc("place", "--combatant", "mech1", "--to", "1,0"));

    // 1. kind pilot, no heat track (maxHeat absent, not null), save target 10 + grit(1).
    const foot = (await state(enc)).combatants.foot;
    expect(foot.kind).toBe("pilot");
    expect(foot.base).not.toHaveProperty("maxHeat");
    expect(foot.base.saveTarget).toBe(11);

    expectOk(await enc("activate-unit", "foot"));

    // 3-4. Two Sidearm Fights this turn, each d20=15+1 vs evasion 8 for a flat 1 kinetic.
    expectOk(await enc("attack", "foot", "mech1", "--choice", "brace:mech1=decline"));
    expect((await state(enc)).combatants.mech1.current.hp).toBe(9);
    expectOk(await enc("attack", "foot", "mech1", "--choice", "brace:mech1=decline"));
    const afterTwo = await state(enc);
    expect(afterTwo.combatants.mech1.current.hp).toBe(8);

    // 5. A third Fight: 0 of 2 points left.
    const third = expectRejected(await enc("attack", "foot", "mech1"), "over budget");
    expect(`${third.stdout}\n${third.stderr}`.toLowerCase()).toContain("quick (fight");
    const afterThird = await state(enc);
    expect(afterThird.combatants.mech1.current.hp).toBe(8);
    expect(afterThird.activation).toEqual(afterTwo.activation);
  });

  test("B: a natural Invade on an on-foot pilot is immune; force attack's 2 Heat becomes 2 Energy HP damage", async () => {
    // Dice: the force attack Invade to-hit.
    const ghost = await onFootPilot("Ghost", 2, "pg_light_a_c");
    const spook = await mechPilot("Spook", 3);
    const enc = room("foot-heat");
    expectOk(await enc("add", "--pilot", ghost, "--on-foot", "--name", "Ghost (foot)", "--combatant-id", "foot2"));
    expectOk(await enc("add", "--pilot", spook, "--mech", "0", "--name", "Spook (mech)", "--combatant-id", "mech2"));
    expectOk(await enc("place", "--combatant", "foot2", "--to", "0,0"));
    expectOk(await enc("place", "--combatant", "mech2", "--to", "3,0"));
    const before = (await state(enc)).combatants.foot2;
    expect(before.current.hp).toBe(7); // 6 + grit(1)

    // 2. Natural Invade: rejected by Biological immunity, nothing lands.
    const invade = ["mech2", "foot2", "--tech", "--weapon", "act_invade", "--choice", "invade_option=fragment_signal"];
    const natural = expectRejected(await enc("attack", ...invade), "immune");
    expect(`${natural.stdout}\n${natural.stderr}`).toMatch(/REJECTED/i);
    expect((await state(enc)).combatants.foot2).toEqual(before);

    // 3. force attack: d20=15 + Tech Attack 0 vs E-DEF 10 hits. (The script said +2 from grit 2, but
    // a tech attack adds the mech's Tech Attack instead of GRIT (Core p.34, "TECH ATTACK"), and an
    // unskilled Everest's is 0. The hit holds either way.) 2 Heat converts to Energy HP damage, and
    // current.heat stays absent (the absence is the no-track signal, not a 0).
    expectOk(await enc("force", "attack", ...invade));
    const after = (await state(enc)).combatants.foot2;
    expect(after.current.hp).toBe(before.current.hp - 2);
    expect(after.current).not.toHaveProperty("heat");
  });

  test("C: an on-foot pilot hit to 0 HP goes down, not destroyed", async () => {
    // Dice: finishing-blow to-hit, then 1d6 damage.
    const fallen = await onFootPilot("Fallen", 0); // HP 6, evasion 10, gearless
    const brute = await mechPilot("Brute", 0);
    const enc = room("foot-down");
    expectOk(await enc("add", "--pilot", fallen, "--on-foot", "--name", "Fallen (foot)", "--combatant-id", "foot3"));
    expectOk(await enc("add", "--pilot", brute, "--mech", "0", "--name", "Brute (mech)", "--combatant-id", "mech3"));
    expectOk(await enc("edit-base", "--combatant", "mech3", "--weapon", "mw_assault_rifle"));
    expectOk(await enc("place", "--combatant", "foot3", "--to", "0,0"));
    expectOk(await enc("place", "--combatant", "mech3", "--to", "3,0"));
    expectOk(await enc("set-hp", "--combatant", "foot3", "--hp", "3"));

    // d20=15 vs evasion 10 hits; 6 kinetic clamps 3 HP to 0. No structure track, so no destroy.
    expectOk(await enc("attack", "mech3", "foot3"));
    const foot3 = (await state(enc)).combatants.foot3;
    expect(foot3).toBeDefined();
    expect(foot3.current.hp).toBe(0);
    expect(statusNames(foot3)).not.toContain("Destroyed");
  });

  test("D: Search against a Hidden on-foot pilot contests its GRIT-derived agility and reveals it", async () => {
    // Dice: searcher d20, then the target's contested d20 (the script's 15,5); then a sentinel pair
    // for the second search below (searcher 1, target 20).
    const scout = await mechPilot("Scout", 0);
    const ghost2 = await onFootPilot("Ghost2", 0);
    const enc = room("foot-search");
    expectOk(await enc("add", "--pilot", scout, "--mech", "0", "--name", "Scout (mech)", "--combatant-id", "searcher"));
    expectOk(await enc("add", "--pilot", ghost2, "--on-foot", "--name", "Ghost2 (foot)", "--combatant-id", "target"));
    expectOk(await enc("place", "--combatant", "searcher", "--to", "0,0"));
    expectOk(await enc("place", "--combatant", "target", "--to", "3,0"));
    expectOk(await enc("status", "add", "--combatant", "target", "--status", "Hidden"));
    const hidden = (await state(enc)).combatants.target;
    expect(hidden.base.agility).toBe(0); // = grit at level 0
    expect(statusNames(hidden)).toContain("Hidden");

    expectOk(await enc("search", "searcher", "target"));
    const target = (await state(enc)).combatants.target;
    expect(target).toBeDefined();
    expect(statusNames(target)).not.toContain("Hidden");

    // Alignment sentinel: re-hide and search again on the pair 1 vs 20, which fails, so the target
    // stays Hidden. If the first search had skipped the target's contested d20, this search would
    // draw 5 vs 1 instead and reveal it.
    expectOk(await enc("status", "add", "--combatant", "target", "--status", "Hidden"));
    expectOk(await enc("search", "searcher", "target"));
    expect(statusNames((await state(enc)).combatants.target)).toContain("Hidden");
  });
});

describe("E, F, G, H, I, J (one world, one dice stream)", () => {
  // Dice, in order: E and F none; G's eleven; H's save and 4d6; I's jockey and shake-off
  // contests; J's two to-hits. Each scene's own comment names its share.
  sharedWorld({ dice: [15, 4, 6, 15, 4, 1, 1, 15, 6, 7, 3, 10, 3, 3, 3, 3, 20, 1, 20, 1, 1, 10, 10] });

  test("E: Dismount spawns the pilot and ends the mech's turn; Mount reverses it; a second Dismount is clean", async () => {
    const rook = await mechPilot("Rook", 0);
    const enc = room("foot-bridge");
    expectOk(await enc("add", "--pilot", rook, "--mech", "0", "--name", "Rook (mech)", "--combatant-id", "bmech"));
    expectOk(await enc("place", "--combatant", "bmech", "--to", "0,0"));
    expectOk(await enc("activate-unit", "bmech"));

    // 2. Dismount (Full action): pilot on foot, bmech Unpiloted, turn over.
    expectOk(await enc("dismount", "bmech", "--to", "1,0"));
    const s1 = await state(enc);
    expect(s1.combatants["bmech:pilot"].kind).toBe("pilot");
    expect(statusNames(s1.combatants.bmech)).toContain("Unpiloted");
    expect(s1.activation.turn.phase).toBe("idle");

    // 3. Mount straight back on the idle-inert budget: pilot removed, Unpiloted cleared.
    expectOk(await enc("mount", "bmech:pilot", "--mech", "bmech"));
    const s2 = await state(enc);
    expect(s2.combatants).not.toHaveProperty("bmech:pilot");
    expect(statusNames(s2.combatants.bmech)).not.toContain("Unpiloted");

    // 4. Dismount again to the same cell: no residue.
    expectOk(await enc("dismount", "bmech", "--to", "1,0"));
    expect((await state(enc)).combatants["bmech:pilot"].kind).toBe("pilot");
  });

  test("F: Eject persists through commit to a fresh deploy until roster full-repair clears it", async () => {
    const brute = await mechPilot("Brute", 0);

    // 1. Eject (Quick): Unpiloted + Impaired + the lockout.
    const f1 = room("foot-eject-1");
    expectOk(await f1("add", "--pilot", brute, "--mech", "0", "--name", "Brute (mech)", "--combatant-id", "ejmech"));
    expectOk(await f1("place", "--combatant", "ejmech", "--to", "0,0"));
    expectOk(await f1("activate-unit", "ejmech"));
    expectOk(await f1("eject", "ejmech", "--to", "4,0"));
    const ejmech = (await state(f1)).combatants.ejmech;
    expect(statusNames(ejmech)).toEqual(expect.arrayContaining(["Unpiloted", "Impaired"]));
    expect(ejmech.current.resources.eject_lockout).toBe(1);
    const bruteMech: string = ejmech.sourcePrintedMechId;

    // 2. commit writes ejectSpent back to the roster.
    expectOk(await f1("commit", "--mech", "ejmech"));

    // 3. A fresh deploy of the same mech re-seeds Impaired + the lockout.
    const f2 = room("foot-eject-2");
    expectOk(await f2("add", "--pilot", brute, "--mech", "0", "--name", "Brute (mech)", "--combatant-id", "ejmech2"));
    const ejmech2 = (await state(f2)).combatants.ejmech2;
    expect(statusNames(ejmech2)).toContain("Impaired");
    expect(ejmech2.current.resources.eject_lockout).toBe(1);

    // 4. A second Eject is locked out, and nothing ejects.
    expectOk(await f2("activate-unit", "ejmech2"));
    const before = await state(f2);
    expectRejected(await f2("eject", "ejmech2", "--to", "1,0"), "locked out");
    const after = await state(f2);
    expect(after.combatants).not.toHaveProperty("ejmech2:pilot");
    expect(statusNames(after.combatants.ejmech2)).not.toContain("Unpiloted");
    expect(after.combatants.ejmech2).toEqual(before.combatants.ejmech2);

    // 5-6. Full Repair deletes the sparse record; the next deploy is pristine.
    expectOk(await gm("roster", "full-repair", "--pilot", brute, "--mech", bruteMech));
    const f3 = room("foot-eject-3");
    expectOk(await f3("add", "--pilot", brute, "--mech", "0", "--name", "Brute (mech)", "--combatant-id", "ejmech3"));
    const ejmech3 = (await state(f3)).combatants.ejmech3;
    expect(ejmech3.statuses).toEqual([]);
    expect(ejmech3.current.resources ?? {}).not.toHaveProperty("eject_lockout");
  });

  test("G: a killed mech ejects its pilot beside the wreck, un-acted; Down and Out at 0 HP, then Dead under the capped Evasion", async () => {
    // Dice: mech-kill hit 1 (d20, 1d6, structure 1d6 -> Glancing Blow); hit 2 (d20, 1d6, structure
    // 1d6,1d6 -> Crushing Hit); pilot hit 1 (d20 vs 10, 1d6); pilot hit 2 (d20=7 vs capped 5, 1d6).
    const attacker = await mechPilot("AttackerG", 0);
    const victim = await mechPilot("VictimG", 0);
    const enc = room("foot-eject");
    expectOk(await enc("add", "--pilot", attacker, "--mech", "0", "--name", "AttackerG (mech)", "--combatant-id", "atkG"));
    expectOk(await enc("add", "--pilot", victim, "--mech", "0", "--name", "VictimG (mech)", "--combatant-id", "victimG"));
    expectOk(await enc("place", "--combatant", "atkG", "--to", "0,0"));
    expectOk(await enc("place", "--combatant", "victimG", "--to", "1,0"));

    // 2. Hit 1: Glancing Blow, Structure 4 -> 3.
    expectOk(await enc("set-hp", "--combatant", "victimG", "--hp", "1"));
    expectOk(await enc("attack", "atkG", "victimG"));
    expect((await state(enc)).combatants.victimG.current.structure).toBe(3);

    // 3. Hit 2: Crushing Hit destroys and unplaces it.
    expectOk(await enc("set-hp", "--combatant", "victimG", "--hp", "1"));
    expectOk(await enc("attack", "atkG", "victimG"));
    const s3 = await state(enc);
    expect(statusNames(s3.combatants.victimG)).toContain("Destroyed");
    expect(s3.combatants.victimG.pos).toBeNull();

    // 4. The pilot ejects next to the wreck, never on its cell.
    const wreckPos = s3.combatants["victimG:wreck"].pos;
    const pilot = s3.combatants["victimG:pilot"];
    expect(wreckPos).toBeTruthy();
    expect(pilot.kind).toBe("pilot");
    expect(pilot.pos).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
    expect(pilot.pos).not.toEqual(wreckPos);

    // 5. Destroyed as a defender, so its pilot is not pre-stamped acted (D4).
    expect(Array.isArray(s3.activation.activated)).toBe(true);
    expect(s3.activation.activated).not.toContain("victimG:pilot");

    // 6. Targetable: 3 HP, a 6 clamps to 0 -> Down and Out, not Destroyed.
    expectOk(await enc("place", "--combatant", "victimG:pilot", "--to", "1,1"));
    expectOk(await enc("set-hp", "--combatant", "victimG:pilot", "--hp", "3"));
    expectOk(await enc("attack", "atkG", "victimG:pilot"));
    const downed = (await state(enc)).combatants["victimG:pilot"];
    expect(downed.current.hp).toBe(0);
    expect(statusNames(downed)).toContain("Down and Out");
    expect(statusNames(downed)).not.toContain("Destroyed");

    // 7. d20=7 misses natural Evasion 10 but hits the Stunned-capped 5; the damage kills.
    expectOk(await enc("attack", "atkG", "victimG:pilot"));
    const dead = statusNames((await state(enc)).combatants["victimG:pilot"]);
    expect(dead).toEqual(expect.arrayContaining(["Destroyed", "Dead"]));
  });

  test("H: a meltdown vaporizes the mech with no ejection and downs an on-foot bystander", async () => {
    // H: meltdown. Dice: the bystander's AGILITY save (d20=10 + grit 0 meets DC 10), then 4d6 explosive.
    const melter = await mechPilot("Melter", 0);
    const bystand = await onFootPilot("Bystand", 0);
    const melt = room("foot-melt");
    expectOk(await melt("add", "--pilot", melter, "--mech", "0", "--name", "Melter (mech)", "--combatant-id", "melterH"));
    expectOk(await melt("add", "--pilot", bystand, "--on-foot", "--name", "Bystand (foot)", "--combatant-id", "bystandH"));
    expectOk(await melt("place", "--combatant", "melterH", "--to", "0,0"));
    expectOk(await melt("place", "--combatant", "bystandH", "--to", "2,0"));
    expectOk(await melt("set-hp", "--combatant", "bystandH", "--hp", "3"));

    // A present meltdown countdown of 0 (+1/-1 writes the key), then end-turn detonates it.
    expectOk(await melt("resource", "delta", "--combatant", "melterH", "--key", "meltdown_countdown", "--delta", "1"));
    expectOk(await melt("resource", "delta", "--combatant", "melterH", "--key", "meltdown_countdown", "--delta", "-1"));
    expectOk(await melt("activate-unit", "melterH"));
    expectOk(await melt("end-turn", "melterH"));

    const sH = await state(melt);
    expect(statusNames(sH.combatants.melterH)).toContain("Vaporized");
    expect(sH.combatants).not.toHaveProperty("melterH:pilot");
    expect(sH.combatants).not.toHaveProperty("melterH:wreck");

    // The narration is a save pass (half of 12 is 6), but no assert here can tell it from a failed
    // save: 6 or 12 both clamp 3 HP to 0, and neither end-turn output reports the save or the
    // damage. What IS witnessed is that the save die was drawn: skip it and I's jockey contest gets
    // rider 3 vs foe 20, so I's "Jockeying" assert goes red.
    expect(sH.combatants.bystandH.current.hp).toBe(0);
    expect(statusNames(sH.combatants.bystandH)).toContain("Down and Out");
  });

  test("I: Jockey attaches, rides a multi-hex move, Distracts, and is shaken off", async () => {
    // I: Jockey. Dice: jockey contest (rider 20, foe 1); shake-off (foe 20, the Impaired 1d6
    // difficulty 1, rider 1). Foe 20 vs rider 1 wins either way; the Impaired difficulty draw is
    // witnessed by J: skip it and the leftover 1 becomes J's first to-hit, which misses, so J's
    // HP 12 check goes red.
    const rider = await onFootPilot("Rider", 2);
    const jock = room("foot-jockey");
    expectOk(await jock("add", "--pilot", rider, "--on-foot", "--name", "Rider (foot)", "--combatant-id", "rider"));
    expectOk(await jock("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Foe", "--combatant-id", "foe"));
    expectOk(await jock("place", "--combatant", "rider", "--to", "0,0"));
    expectOk(await jock("place", "--combatant", "foe", "--to", "1,0"));

    // 2. Jockey: paired markers, rider assigned onto foe's cell.
    expectOk(await jock("activate-unit", "rider"));
    expectOk(await jock("jockey", "rider", "foe"));
    const s1 = await state(jock);
    expect(statusNames(s1.combatants.rider)).toContain("Jockeying");
    expect(statusNames(s1.combatants.foe)).toContain("Jockeyed");
    expect(s1.combatants.foe.pos).toMatchObject({ x: 1, y: 0 });
    expect(s1.combatants.rider.pos).toEqual(s1.combatants.foe.pos);
    expectOk(await jock("end-turn", "rider"));

    // 4. Foe moves three hexes (Overwatch declined); the rider tracks it.
    expectOk(await jock("activate-unit", "foe"));
    expectOk(await jock("move", "--combatant", "foe", "--to", "4,0", "--choice", "move_checkpoint:overwatch:rider=decline"));
    const s2 = await state(jock);
    expect(s2.combatants.foe.pos).toMatchObject({ x: 4, y: 0 });
    expect(s2.combatants.rider.pos).toEqual(s2.combatants.foe.pos);
    expectOk(await jock("end-turn", "foe"));
    expectOk(await jock("end-round"));

    // 5. Distract: Impaired + Slowed on the carrier.
    expectOk(await jock("activate-unit", "rider"));
    expectOk(await jock("jockey-menu", "rider", "--choice", "distract"));
    expect(statusNames((await state(jock)).combatants.foe)).toEqual(expect.arrayContaining(["Impaired", "Slowed"]));
    expectOk(await jock("end-turn", "rider"));

    // 6. The carrier's shake-off wins: both markers clear.
    expectOk(await jock("activate-unit", "foe"));
    expectOk(await jock("shake-off", "foe"));
    const s4 = await state(jock);
    expect(statusNames(s4.combatants.rider)).not.toContain("Jockeying");
    expect(statusNames(s4.combatants.foe)).not.toContain("Jockeyed");
  });

  test("J: a Loading pilot weapon fires, is rejected unloaded, reloads to absence, and fires again", async () => {
    // J: Reload. Dice: fire 1 to-hit, fire 2 to-hit (pg_heavy_signature's damage is a flat 4, no dice).
    const reloader = await onFootPilot("Reloader", 2, "pg_heavy_signature");
    const reload = room("foot-reload");
    expectOk(await reload("add", "--pilot", reloader, "--on-foot", "--name", "Reloader (foot)", "--combatant-id", "reloader"));
    expectOk(await reload("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Target", "--combatant-id", "target"));
    expectOk(await reload("place", "--combatant", "reloader", "--to", "0,0"));
    expectOk(await reload("place", "--combatant", "target", "--to", "5,0"));
    const cycleTarget = async () => {
      expectOk(await reload("end-turn", "reloader"));
      expectOk(await reload("activate-unit", "target"));
      expectOk(await reload("end-turn", "target"));
      expectOk(await reload("end-round"));
    };
    const fire = ["attack", "reloader", "target", "--choice", "damage_type:pg_heavy_signature=kinetic"];
    const LOADED = "loaded:pilotgear:0";

    // 2. Round 1: d20=10+1 vs evasion 8 hits; flat 4 - armor 1 = 3.
    expectOk(await reload("activate-unit", "reloader"));
    expectOk(await reload(...fire));
    expect((await state(reload)).combatants.target.current.hp).toBe(12);
    await cycleTarget();

    // 3. Round 2: the unloaded weapon is rejected before any dice; nothing changes.
    expectOk(await reload("activate-unit", "reloader"));
    const before = await state(reload);
    expectRejected(await reload("attack", "reloader", "target"), "not loaded");
    const after = await state(reload);
    expect(after.combatants.target.current.hp).toBe(12);
    expect(after.combatants.reloader).toEqual(before.combatants.reloader);
    expect(after.activation).toEqual(before.activation);

    // 4. Reload clears the loaded key to true absence (witnessed present first).
    expect(after.combatants.reloader.current.resources).toHaveProperty([LOADED]);
    expectOk(await reload("reload", "reloader"));
    expect((await state(reload)).combatants.reloader.current.resources ?? {}).not.toHaveProperty([LOADED]);
    await cycleTarget();

    // 5. Round 3: fires again, 12 -> 9.
    expectOk(await reload("activate-unit", "reloader"));
    expectOk(await reload(...fire));
    expect((await state(reload)).combatants.target.current.hp).toBe(9);
  });
});
