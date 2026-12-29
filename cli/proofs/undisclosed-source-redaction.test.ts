/**
 * Undisclosed-source redaction over the `lvtt` command surface (`accuracy-contribution-weapon-redaction`
 * Phase 1, `decisions/0081`). Ported from `cli/scripts/undisclosed-source-redaction.sh`.
 *
 * Since `decisions/0207` a resolution reveals every feature it names before the record is redacted,
 * so a class-disclosure NPC's own Barrage names its cannon (to-hit provenance, DAMAGE row) and its
 * Trait rider exactly as the SAME NPC at `loadout` disclosure does, and only the features it did
 * not use stay locked. (Before 0207 all three rows read the `undisclosed weapon` /
 * `undisclosed feature` sentinel; the sentinel now guards only names the reveal cannot map.) The redaction is viewer-agnostic (the durable feed is one record for every reader), so the
 * GM's receipt is generic too; the GM reads the real loadout where it lives (`encounter show
 * --json`, `attack`'s trailing state listing), which is asserted positively.
 *
 * The render is the claim, so the receipt assertions read stdout lines. The fixture is a REAL
 * `npcc_bombard` out of the NPC pack through the real spawn freeze, firing its Bombard Cannon
 * (Blast 2, flat 5 explosive, innate Difficulty 1) with Cluster Munitions (core-rulebook sidecar)
 * riding on the second caught target.
 *
 * Two rooms, one attack each, differing only in `encounter disclosure --level loadout`. Dice: a
 * d20 then an accuracy d6 per caught target in id order, four draws per room: 17 (+2 −2) hits
 * Evasion 8 for 5 + 2 rider, leaving each target at 3/10, short of structure, which keeps the
 * stream aligned for the second room.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC_MASKED = "undisclosed-class";
const ENC_SHOWN = "undisclosed-loadout";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [17, 2, 17, 2, 17, 2, 17, 2], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** A real Bombard at (0,0) and two PC Everests inside its Blast 2 at (4,0)/(5,0); `level` absent ⇒ the default "class". */
async function deploy(enc: string, pilotId: string, level?: string) {
  const e = (...args: string[]) => gm("encounter", ...args, "--encounter", enc);
  expectOk(await e("add", "--npc", "npcc_bombard", "--name", "Bombard", "--combatant-id", "bomb"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target One", "--combatant-id", "t1"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target Two", "--combatant-id", "t2"));
  expectOk(await e("place", "--combatant", "bomb", "--to", "0,0"));
  expectOk(await e("place", "--combatant", "t1", "--to", "4,0"));
  expectOk(await e("place", "--combatant", "t2", "--to", "5,0"));
  if (level !== undefined) expectOk(await e("disclosure", "--combatant", "bomb", "--level", level));
}

/**
 * Both caught PCs are offered Brace; an unanswered offer halts, so decline both. Printed WITHOUT
 * --json. A Barrage: the Bombard Cannon is a Superheavy Cannon, which fires only as part of a
 * Barrage (Core p.70).
 */
async function blast(enc: string): Promise<string> {
  return expectOk(
    await gm("encounter", "barrage", "bomb", "--weapon", "npc:0", "--mounts", "npc:0", "--cell", "4,0", "--choice", "brace:t1=decline", "--choice", "brace:t2=decline", "--encounter", enc),
  ).stdout;
}

/**
 * The receipt alone: everything before the GM's trailing state listing, which opens with
 * `encounter <id> — ` and legitimately names the real weapon (a surface Settled 1 keeps).
 */
function receiptOf(out: string): string[] {
  const lines = out.split("\n");
  const end = lines.findIndex((l) => l.startsWith("encounter "));
  expect(end).toBeGreaterThan(0);
  return lines.slice(0, end);
}

async function show(enc: string) {
  return expectOk(await gm("encounter", "show", "--encounter", enc, "--json")).json!.state;
}

test("undisclosed-source-redaction: a class-disclosure NPC's receipt names what it used (reveal on use) exactly as the same NPC at 'loadout' does", async () => {
  // 1. The shared roster source: one level-0 Everest template for both targets.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Redact", "--name", "Red Actor", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Target Mech", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 2. The masked attack, at the default ("class") disclosure.
  await deploy(ENC_MASKED, pilot.pilotId);
  const maskedBefore = await show(ENC_MASKED);
  expect(maskedBefore.combatants.bomb.disclosure ?? "class").toBe("class");
  const masked = await blast(ENC_MASKED);
  const maskedReceipt = receiptOf(masked);
  const has = (lines: string[], re: RegExp) => lines.some((l) => re.test(l));

  // Reveal on use (`decisions/0207`): the resolution reveals every feature it names BEFORE the
  // record is redacted, so the class-tier receipt names the cannon and the rider exactly as the
  // loadout-tier one does below, and no sentinel is left on it.
  expect(has(maskedReceipt, /^ +1 Difficulty net: {2}Bombard Cannon −1$/)).toBe(true);
  expect(has(maskedReceipt, /^ {2}DAMAGE +Bombard Cannon +5 explosive += 5$/)).toBe(true);
  expect(has(maskedReceipt, /^ +Cluster Munitions +bonus damage += [0-9]+$/)).toBe(true);
  expect(maskedReceipt.join("\n")).not.toContain("undisclosed");

  // The damage the receipt describes is what landed: 5 + 2 rider on each target, 10 → 3.
  const maskedAfter = await show(ENC_MASKED);
  for (const t of ["t1", "t2"]) {
    expect(maskedAfter.combatants[t].current.hp).toBe(maskedBefore.combatants[t].current.hp - 7);
  }

  // What the shot named is now revealed on the Bombard; what it did not use stays locked.
  const revealed: string[] = maskedAfter.combatants.bomb.revealedFeatureIds ?? [];
  expect(revealed).toContain("npcf_bombard_cannon_bombard");
  expect(revealed).toContain("npcf_cluster_munitions_bombard");
  expect(revealed).not.toContain("npcf_earthshaker_shells_bombard");

  // 3. The GM still reads the real loadout where it lives.
  const weaponNames = (maskedAfter.combatants.bomb.base.weapons ?? []).map((w: { name: string }) => w.name);
  expect(weaponNames).toContain("Bombard Cannon");
  expect(masked).toContain("Bombard Cannon"); // attack's own trailing GM listing

  // 4. The same drive at 'loadout': every name is back.
  await deploy(ENC_SHOWN, pilot.pilotId, "loadout");
  expect((await show(ENC_SHOWN)).combatants.bomb.disclosure).toBe("loadout");
  const shownReceipt = receiptOf(await blast(ENC_SHOWN));
  expect(has(shownReceipt, /^ +1 Difficulty net: {2}Bombard Cannon −1$/)).toBe(true);
  expect(has(shownReceipt, /^ {2}DAMAGE +Bombard Cannon +5 explosive += 5$/)).toBe(true);
  expect(has(shownReceipt, /^ +Cluster Munitions +bonus damage += [0-9]+$/)).toBe(true);
  expect(shownReceipt.join("\n")).not.toContain("undisclosed");
});
