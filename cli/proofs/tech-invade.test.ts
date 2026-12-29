/**
 * INVADE, the tech attack vs E-DEFENSE, over the `lvtt` command surface (combat-engine-v2 A6, and
 * the live tech-attack narration fixture from `resolution-narration` 2.3). Ported from
 * `cli/scripts/tech-invade.sh`.
 *
 * `attack --tech --weapon act_invade` rolls d20 + Tech Attack against the target's E-DEFENSE (not
 * Evasion) and rolls no weapon damage. On a hit the INVADE overlay fires: 2 Heat on the target plus
 * the FRAGMENT SIGNAL option, which makes the target Impaired and Slowed. Undo reverses it; a fresh
 * room reproduces it.
 *
 * The attacker is level 3 (Grit 2) with SYSTEMS 1 in an Everest (frame tech_attack +0), so Tech
 * Attack is 1 and differs from Grit: the TO HIT row tells them apart. The defender is a level-0
 * Everest (E-DEFENSE 8), set to the NPC side because a PC-vs-PC Invade hits the willing-ally wall
 * (`tech-target-legality`). Placement is within the Everest's Sensors 10.
 *
 * The narrated output is the claim for the story line and receipt rows, so those are matched against
 * stdout. The narrator pins two 2.3 fixes: the story line names no weapon (a tech attack's action id
 * used to resolve to "Unarmed strike"), and a declared accuracy bonus is itemized by source.
 *
 * Dice, in draw order: step 2's attack d20 (10); step 2c's `--accuracy 1` re-run, its d20 (10)
 * then its Accuracy d6 (4); the canonical re-fire's d20 (10); the replay room's d20 (10), plus one
 * spare 10. Every d20 is 10 + Tech Attack 1 = 11 beats E-Def 8, a HIT; the Accuracy die only raises
 * 2c's hit to 15.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "invade";
const ENC2 = "invade-replay";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 10, 4, 10, 10, 10] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const INVADE = ["attack", "atk", "def", "--tech", "--weapon", "act_invade", "--choice", "invade_option=fragment_signal"];

/** The defender's heat and status names in room `enc`. */
async function defender(enc: string): Promise<{ heat: number; statuses: string[] }> {
  const def = expectOk(await gm("encounter", "show", "--json", "--encounter", enc)).json!.state.combatants.def;
  return { heat: def.current.heat, statuses: (def.statuses ?? []).map((s: { name: string }) => s.name) };
}

/** Deploy both combatants 5 apart and make the defender hostile. */
async function deploy(enc: string, atk: string, def: string) {
  expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", enc));
  expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", enc));
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", enc));
  expectOk(await gm("encounter", "place", "--combatant", "def", "--to", "5,0", "--encounter", enc));
  expectOk(await gm("encounter", "set-controller", "def", "--gm", "--side", "npc", "--encounter", enc));
}

test("tech-invade: INVADE hits vs E-DEFENSE, narrates, lands FRAGMENT SIGNAL; undo reverses; replay reproduces", async () => {
  // Attacker: level 3 (Grit 2), SYSTEMS 1, Everest → Tech Attack 1.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Spook", "--name", "Tess Cattak", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "3"));
  expectOk(await gm("roster", "set-skill", "--pilot", atk, "--skill", "sys", "--value", "1"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Intruder", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech, "--frame", "mf_standard_pattern_i_everest"));

  // Defender: level 0, Everest → E-DEFENSE 8.
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "Tar Get", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", def, "--level", "0"));
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Target", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  await deploy(ENC, atk, def);
  const before = await defender(ENC);
  expect(typeof before.heat).toBe("number");
  expect(before.statuses).not.toContain("Impaired");
  expect(before.statuses).not.toContain("Slowed");

  // Step 2: the INVADE. GM bypass, as in the script.
  const out = expectOk(await gm("encounter", ...INVADE, "--encounter", ENC)).stdout;
  const lines = out.split("\n");

  // 2b: the narrated tech attack.
  expect(out).toContain("Attacker makes a tech attack on Defender — HIT.");
  expect(out).not.toContain("Unarmed strike");
  expect(lines.some((l) => /^  TO HIT +d20 10 +\+ 1 attack bonus += 11 +beats E-Def 8$/.test(l))).toBe(true);
  expect(out).toContain("  HEAT      Defender heat +2");
  expect(out).toContain("  STATUS    Defender gains Impaired (until the end of its next turn)");
  expect(out).toContain("  STATUS    Defender gains Slowed (until the end of its next turn)");
  expect(lines.some((l) => /^  DAMAGE |HIT — 0 damage/.test(l))).toBe(false);

  // 2c: undo, then re-run with a declared +1 Accuracy; the row names its source.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  const accOut = expectOk(await gm("encounter", ...INVADE, "--accuracy", "1", "--encounter", ENC)).stdout;
  expect(accOut.split("\n").some((l) => /^ +1 Accuracy net: +declared \+1$/.test(l))).toBe(true);
  // Re-fire the canonical attack so steps 3-5 read the state the script always asserted.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expectOk(await gm("encounter", ...INVADE, "--encounter", ENC));

  // 3: the authoritative state: Impaired + Slowed, and 2 Heat.
  const hit = await defender(ENC);
  expect(hit.statuses).toContain("Impaired");
  expect(hit.statuses).toContain("Slowed");
  expect(hit.heat).toBe(before.heat + 2);

  // 4: undo reverses the statuses and the heat.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  const undone = await defender(ENC);
  expect(undone.statuses).not.toContain("Impaired");
  expect(undone.statuses).not.toContain("Slowed");
  expect(undone.heat).toBe(before.heat);

  // 5: a fresh room reproduces the invasion.
  await deploy(ENC2, atk, def);
  expectOk(await gm("encounter", ...INVADE, "--encounter", ENC2));
  const replay = await defender(ENC2);
  expect(replay.statuses).toContain("Impaired");
  expect(replay.statuses).toContain("Slowed");
  expect(replay.heat).toBe(before.heat + 2);
});
