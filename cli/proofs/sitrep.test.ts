/**
 * Sitreps over the `lvtt encounter sitrep set|show|status|clear|spawn-objective` surface
 * (`projects/sitrep-engine.md`, Phases 2.4–4.2). Ported from `cli/scripts/sitrep.sh`.
 *
 *  - Authoring: an absent sitrep reads as deathmatch; each of the six seeded types sets and reads
 *    back with its RAW round limit and zone count; Recon hides exactly one True CZ; `--round-limit`
 *    overrides the seed; `status` reads active + rounds remaining + Control's seeded scores; `clear`
 *    returns to deathmatch; undo/redo of a `set` round-trips.
 *  - Control scoring is path-dependent: `end-round` embeds a `controlScoreDelta` computed over the
 *    pre-close state, the reducer accumulates it (asymmetric splits, a contested round scoring
 *    nothing), and undoing the last `end-round` rolls exactly one round's score back.
 *  - Extraction: `spawn-objective` refuses without an escort/extraction sitrep, spawns the RAW
 *    Objective (Evasion 10 / E-Def 10 / 0 Armor / 10 HP) linked via `sitrep.objectiveId` in one
 *    command; reaching the EZ adjacent to a PC flips status to a PC win, and destroying the
 *    Objective flips it to a draw.
 *
 * Every call is the GM (host key), as in the script. The script sets no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function encIn(encounter: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", encounter);
}

/** `sitrep show --json`: the authoritative sitrep (null when unset). */
async function shownSitrep(enc: ReturnType<typeof encIn>): Promise<JsonRecord | null> {
  return expectOk(await enc("sitrep", "show", "--json")).json!.sitrep;
}

/** `sitrep status --json`: phase, winner, scores, roundsRemaining. */
async function status(enc: ReturnType<typeof encIn>): Promise<JsonRecord> {
  return expectOk(await enc("sitrep", "status", "--json")).json!;
}

async function everestPilot(callsign: string, mechName: string): Promise<string> {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId;
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", mechName, "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mechId, "--frame", "mf_standard_pattern_i_everest"));
  return pilotId;
}

test("sitrep authoring: deathmatch default, six seeded types, Recon's hidden CZ, overrides, status, clear, undo/redo", async () => {
  const enc = encIn("sr");

  // 1. An absent sitrep reads as deathmatch.
  expect(await shownSitrep(enc)).toBeNull();
  expect(expectOk(await enc("sitrep", "show")).stdout).toContain("no sitrep (deathmatch)");

  // 2. Each seeded type sets with its RAW round limit and zone count, and `show` reads it back.
  const expected: Record<string, { rounds: number; zones: number }> = {
    control: { rounds: 6, zones: 4 },
    recon: { rounds: 6, zones: 4 },
    holdout: { rounds: 6, zones: 1 },
    gauntlet: { rounds: 8, zones: 1 },
    escort: { rounds: 8, zones: 2 },
    extraction: { rounds: 10, zones: 2 },
  };
  for (const [type, want] of Object.entries(expected)) {
    const set = expectOk(await enc("sitrep", "set", type, "--json")).json!.state.sitrep;
    expect(set.type).toBe(type);
    expect(set.roundLimit).toBe(want.rounds);
    expect(set.zones).toHaveLength(want.zones);
    expect((await shownSitrep(enc))!.type).toBe(type);
  }

  // 2b. Recon's seeded True CZ: exactly one hidden zone.
  const recon = expectOk(await enc("sitrep", "set", "recon", "--json")).json!.state.sitrep;
  expect(recon.zones.filter((z: { hidden?: boolean }) => z.hidden === true)).toHaveLength(1);

  // 3. --round-limit overrides Control's RAW default of 6.
  const overridden = expectOk(await enc("sitrep", "set", "control", "--round-limit", "3", "--map-w", "12", "--map-h", "8", "--json")).json!;
  expect(overridden.state.sitrep.roundLimit).toBe(3);

  // 3b. Round 1 of a 3-round Control sitrep: active, 2 rounds remaining, seeded zero scores.
  const active = await status(enc);
  expect(active.phase).toBe("active");
  expect(active.roundsRemaining).toBe(2);
  expect(active.scores).toEqual({ pc: 0, npc: 0 });

  // 4. Clear returns to deathmatch.
  expectOk(await enc("sitrep", "clear"));
  expect(await shownSitrep(enc)).toBeNull();

  // 5. Undo/redo of a `sitrep set` round-trips.
  expectOk(await enc("sitrep", "set", "holdout"));
  expectOk(await enc("undo"));
  expect(await shownSitrep(enc)).toBeNull();
  expectOk(await enc("redo"));
  expect((await shownSitrep(enc))!.type).toBe("holdout");
});

test("control scoring accumulates per round, path-dependently, and undo rolls back one round", async () => {
  const enc = encIn("sr-ctrl");
  const pilot = await everestPilot("Warden", "Sentinel");

  // Default 20x20 seed: 4 quadrant CZs, round limit 6.
  expectOk(await enc("sitrep", "set", "control"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Sentinel", "--combatant-id", "p1"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Raider", "--combatant-id", "n1"));

  // The NW quadrant CZ spans cells [4,7)x[4,7); (10,10) is the dead center, outside all four.
  expectOk(await enc("place", "--combatant", "p1", "--to", "5,5"));
  expectOk(await enc("place", "--combatant", "n1", "--to", "10,10"));

  async function playRound() {
    for (const id of ["p1", "n1"]) {
      expectOk(await enc("activate-unit", id));
      expectOk(await enc("end-turn", id));
    }
    expectOk(await enc("end-round"));
  }

  // Round 1: p1 alone in the NW CZ -> +1 pc.
  await playRound();
  expect((await status(enc)).scores).toEqual({ pc: 1, npc: 0 });

  // Round 2: n1 joins the NW CZ -> contested -> no score.
  expectOk(await enc("place", "--combatant", "n1", "--to", "4,4"));
  await playRound();
  expect((await status(enc)).scores).toEqual({ pc: 1, npc: 0 });

  // Round 3: p1 leaves, n1 alone controls it -> +1 npc.
  expectOk(await enc("place", "--combatant", "p1", "--to", "10,10"));
  await playRound();
  expect((await status(enc)).scores).toEqual({ pc: 1, npc: 1 });

  // Undo the last end-round: the score and the round counter both roll back one round.
  expectOk(await enc("undo"));
  expect((await status(enc)).scores).toEqual({ pc: 1, npc: 0 });
  expect(expectOk(await enc("show", "--json")).json!.state.activation.round).toBe(3);

  // Redo re-applies round 3's end-round.
  expectOk(await enc("redo"));
  expect((await status(enc)).scores).toEqual({ pc: 1, npc: 1 });
});

test("extraction: spawn-objective gates on the sitrep type, links the RAW Objective, EZ + adjacent PC wins, destroyed Objective draws", async () => {
  // 7. The seed's EZ assumes a 20x20 map; resize the real grid to match (it defaults to 17x17).
  const enc = encIn("sr-extract");
  expectOk(await enc("resize-grid", "--width", "20", "--height", "20"));

  // With no sitrep set, spawn-objective refuses and spawns nothing.
  const refused = await enc("sitrep", "spawn-objective", "--combatant-id", "obj-bad");
  expectRejected(refused, "needs an escort or extraction sitrep set first");
  const afterRefusal = expectOk(await enc("show", "--json")).json!.state;
  expect(afterRefusal.combatants["obj-bad"]).toBeUndefined();
  expect(afterRefusal.sitrep ?? null).toBeNull();

  expectOk(await enc("sitrep", "set", "extraction"));

  const spawned = expectOk(await enc("sitrep", "spawn-objective", "--combatant-id", "obj", "--json")).json!;
  expect(spawned.combatantId).toBe("obj");
  const obj = spawned.state.combatants.obj.base;
  expect({ evasion: obj.evasion, edef: obj.edef, armor: obj.armor, maxHp: obj.maxHp, linked: spawned.state.sitrep.objectiveId }).toEqual({
    evasion: 10,
    edef: 10,
    armor: 0,
    maxHp: 10,
    linked: "obj",
  });

  const pilot = await everestPilot("Courier", "Runner");
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Runner", "--combatant-id", "p2"));

  // The seeded EZ is cells [17,19)x[9,12). Adjacent to a PC but outside it: still active.
  expectOk(await enc("place", "--combatant", "obj", "--to", "5,10"));
  expectOk(await enc("place", "--combatant", "p2", "--to", "5,11"));
  expect((await status(enc)).phase).toBe("active");

  // In the EZ, adjacent to a PC, uncontested: PC win.
  expectOk(await enc("place", "--combatant", "obj", "--to", "17,10"));
  expectOk(await enc("place", "--combatant", "p2", "--to", "18,10"));
  const won = await status(enc);
  expect({ phase: won.phase, winner: won.winner }).toEqual({ phase: "decided", winner: "pc" });

  // 8. The Objective destroyed outside the EZ, before the round cap: draw.
  const draw = encIn("sr-extract-draw");
  expectOk(await draw("sitrep", "set", "extraction"));
  expectOk(await draw("sitrep", "spawn-objective", "--combatant-id", "obj2"));
  expectOk(await draw("place", "--combatant", "obj2", "--to", "5,10"));
  expectOk(await draw("set-hp", "--combatant", "obj2", "--hp", "0"));
  const drawn = await status(draw);
  expect({ phase: drawn.phase, winner: drawn.winner }).toEqual({ phase: "decided", winner: "draw" });
});
