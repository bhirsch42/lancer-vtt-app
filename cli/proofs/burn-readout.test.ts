/**
 * Marked burn on the `combatantSummary` scanner line (`cli/src/encounter-view.ts`,
 * combat-sheet-completeness Phase 1.1). Ported from `cli/scripts/burn-readout.sh`.
 *
 * Burn renders only when it is non-zero, and as its OWN segment beside the heat track, never
 * merged into it. Four states in one encounter:
 *  1. Zero is absent: a freshly deployed mech's line has no `burn` segment (the Overshield-pips
 *     precedent, tracker D7).
 *  2. A real burn-typed attack marks it: Pyro (tier 2) fires Napalm Bomb, a Burn primary plus a
 *     Heat rider, and the target's line grows `4 burn` beside `4/6 heat`.
 *  3. The mark persists on a failed end-of-turn ENGINEERING check (d20=1): 4 damage, mark stays.
 *  4. A passed check (d20=19) clears it and the segment vanishes; heat is untouched.
 *
 * Two traps the script avoided, kept here: a burn hazard cell never emits `burn_set`
 * (`resolve/dangerousTerrain.ts`), so the mark comes from a weapon attack (`resolve/damage.ts`
 * is the sole `burn_set` emitter on the damage path); and there is no `edit-base --save`
 * override, because the check rolls the mech's real ENGINEERING axis, 0 for this stock pilot
 * (`decisions/0163`). Do not put the override back.
 *
 * The scanner line is the claim, so the human render is asserted as text; the numbers under it
 * are asserted on `encounter show --json` state.
 *
 * Dice, verbatim: 15 is Pyro's to-hit (+2 = 17 vs evasion 8, not a crit; both damage instances
 * are flat, so no damage dice), 1 is the round-1 burn check (fail), 19 is the round-2 check
 * (pass). HP is padded to 30 so nothing reaches 0, and 4 heat stays under the Everest's cap 6.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "burn-readout";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 1, 19], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The target's line off the human `encounter show` scanner: `combatantSummary`'s output. */
async function tgtLine(): Promise<string> {
  const show = expectOk(await enc("show")).stdout;
  const line = show.split("\n").find((l) => /(^|\s)tgt\s/.test(l));
  expect(line).toBeDefined();
  return line!;
}

/** The target's live numbers and the round. */
async function tgt(): Promise<{ hp: number; burn: number; heat: number; round: number }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const c = state.combatants.tgt;
  return { hp: c.current.hp, burn: c.current.burn ?? 0, heat: c.current.heat ?? 0, round: state.activation.round };
}

test("burn readout: absent at 0, marked by a burn attack beside heat, persists on a failed check, clears on a pass", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Cinder", "--name", "Burn Target", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Kindling", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // Napalm Bomb is an optional class feature, so it is armed explicitly with --feature.
  const pyro = expectOk(
    await enc("add", "--npc", "pyro", "--tier", "2", "--feature", "npcf_napalm_bomb_pyro", "--name", "Pyro", "--combatant-id", "pyro", "--json"),
  ).json!;
  // `selectWeapon` falls back to the first weapon silently on a key miss, so read the real key.
  const napalm = (pyro.added.base.weapons ?? []).find((w: { id: string }) => w.id === "npcf_napalm_bomb_pyro");
  expect(napalm).toBeDefined();
  const burnTyped = [napalm.damage, ...(napalm.riders ?? [])].some((d: { type?: string } | undefined) => d?.type === "burn");
  expect(burnTyped).toBe(true);
  const napalmKey: string = napalm.instanceId ?? napalm.id;

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "tgt"));
  // Distance 3: inside Range 5 and non-adjacent, so no engagement difficulty die.
  expectOk(await enc("place", "--combatant", "pyro", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "3,0"));
  expectOk(await enc("edit-base", "--combatant", "tgt", "--max-hp", "30"));
  expectOk(await enc("set-hp", "--combatant", "tgt", "--hp", "30"));

  // 1. Zero is absent.
  expect(await tgtLine()).not.toContain("burn");

  // 2. A real burn-typed attack marks burn, rendered beside the heat track.
  const atk = expectOk(await enc("attack", "pyro", "tgt", "--weapon", napalmKey, "--json")).json!;
  expect(atk.hit).toBe(true);
  const s1 = await tgt();
  expect(s1.burn).toBe(4);
  expect(s1.heat).toBe(4);
  const line1 = await tgtLine();
  expect(line1).toContain("4 burn");
  expect(line1).toContain("4/6 heat");

  // 3. A failed end-of-turn check (1 + ENGINEERING 0 < 10) deals the burn and keeps the mark.
  expectOk(await enc("activate-unit", "tgt"));
  const r1 = (await tgt()).round;
  expectOk(await enc("end-turn", "tgt"));
  const s2 = await tgt();
  expect(s1.hp - s2.hp).toBe(4);
  expect(s2.burn).toBe(4);
  expect(await tgtLine()).toContain("4 burn");

  // 4. Bump to the next round (GM set-activation override) and end the turn again:
  //    19 + 0 >= 10 passes, all marked burn clears, no damage.
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "tgt", "--round", String(r1 + 1)));
  expectOk(await enc("end-turn", "tgt"));
  const s3 = await tgt();
  expect(s3.burn).toBe(0);
  expect(s3.hp).toBe(s2.hp);
  const line3 = await tgtLine();
  expect(line3).not.toContain("burn");
  expect(line3).toContain("4/6 heat");
});
