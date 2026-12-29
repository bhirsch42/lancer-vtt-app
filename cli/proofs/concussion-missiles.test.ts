/**
 * Concussion Missiles: the effects-engine v1 acceptance session. Ported from
 * `cli/scripts/concussion-missiles.sh`.
 *
 * A content effect resolves entirely through the DATA path (an authored effect-atom overlay the
 * reducer interprets), not a hand-written reducer case: attack → the authority rolls → the on-hit
 * trigger bus fires the weapon's `force_save` atom → the defender FAILS the Hull save → the
 * `add_status` atom lands Impaired (`target_next_turn_end`) → the Impaired modifier bites the
 * defender's next attack (−1 accuracy, a Difficulty d6) → undo reverses the whole resolution →
 * replay in a fresh room reproduces it.
 *
 * The rider is pack content (`packs/core-rulebook`'s sidecar since `sidecar-runtime-loading` 2.3),
 * so the world seeds the core-rulebook sidecar; without it the attack still hits and only the
 * authored effect goes missing.
 *
 * Save-DC model (decisions/0004): the DC is the ATTACKER's frozen `saveTarget` (10 + Grit). A
 * level-12 attacker has saveTarget 16; a level-0 defender rolls d20 + hull 0. The recorded save
 * reads `d20 1 = 1 short of DC 16 — FAIL`.
 *
 * The narrated render is the claim for the first shot (every step, knockback included, is inside
 * `NARRATED_OPS`), so its receipt rows are matched against stdout; the state claims read
 * `encounter show --json`.
 *
 * Dice, one stream in draw order (verbatim from the script):
 *   Attack 1 (atk→def): to-hit d20=10 (+6 = 16, hit, not a crit), damage d3=2, save d20=1 → FAIL.
 *   Attack 2 (def→atk): to-hit d20=15, Impaired's difficulty d6=1 (= 14, hit), fallback strike d6=2.
 *   Replay  (atk→def): 10, 2, 1 again.
 * Keep the attacker's to-hit < 20: a crit adds a damage draw and desyncs the stream.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "cm";
const ENC2 = "cm-replay";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 2, 1, 15, 1, 2, 10, 2, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

type Status = { name: string; expiry?: { kind: string; edge: string; who: string } };

async function combatant(room: string, id: string) {
  const c = expectOk(await gm("encounter", "show", "--encounter", room, "--json")).json!.state.combatants[id];
  return {
    hp: c.current.hp as number,
    pos: c.pos ? { x: c.pos.x as number, y: c.pos.y as number } : null,
    statuses: (c.statuses ?? []) as Status[],
  };
}

const impaired = (statuses: Status[]) => statuses.filter((s) => s.name === "Impaired");

/** Deploy both combatants into `room`, 3 apart (inside Range 5, not adjacent: no engagement die). */
async function deploy(room: string, atkPilot: string, defPilot: string) {
  expectOk(await gm("encounter", "add", "--pilot", atkPilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", room));
  expectOk(await gm("encounter", "add", "--pilot", defPilot, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", room));
  // `place` is the EDIT-mode force-apply authoring command: no budget or turn side effects.
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", room));
  expectOk(await gm("encounter", "place", "--combatant", "def", "--to", "3,0", "--encounter", room));
}

test("concussion-missiles: on-hit forced save lands Impaired through the data path, bites the next attack, undoes, and replays", async () => {
  // The attacker: level 12 (Grit 6 → saveTarget 16), Concussion Missiles (Drake 2) on the Everest's Main mount.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", atk.pilotId, "--level", "12"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk.pilotId, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk.pilotId, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", atk.pilotId, "--license", "drake", "--rank", "2"));
  expectOk(await gm("roster", "equip", "--pilot", atk.pilotId, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_concussion_missiles"));

  // The defender: level 0 (hull 0 → save bonus 0).
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", def.pilotId, "--level", "0"));
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def.pilotId, "--name", "Sunderheart", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", def.pilotId, "--mech", dmech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy.
  await deploy(ENC, atk.pilotId, def.pilotId);
  const before = await combatant(ENC, "def");
  expect(before.pos).toEqual({ x: 3, y: 0 });
  expect(impaired(before.statuses)).toHaveLength(0);

  // 2. The attack (GM bypass, as in the script): hit, 2 damage, failed Hull save, Impaired, knockback 2.
  const shot = expectOk(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--encounter", ENC)).stdout;
  const lines = shot.split("\n");
  const row = (label: string) => lines.some((l) => l.startsWith(`  ${label} `));
  // 2b. Every step narrates: one receipt row each.
  for (const label of ["TO HIT", "DAMAGE", "RESULT", "SAVE", "STATUS", "DISPLACED"]) {
    expect({ label, present: row(label) }).toEqual({ label, present: true });
  }
  expect(shot).toContain("Attacker fires the Concussion Missiles at Defender — HIT");
  // The save row's own numbers: the defender's d20 + hull 0 against the attacker's saveTarget.
  expect(lines.some((l) => /^  SAVE +Defender Hull save +d20 1 += 1 +short of DC 16 — FAIL$/.test(l))).toBe(true);
  // The knockback row names the distance and both recorded cells: pushed 2 away from 0,0.
  expect(shot).toContain("Defender is moved 2 spaces, (3, 0) → (5, 0).");
  // A displacement is a receipt row, never a story clause.
  expect(shot).not.toContain("HIT, 2 damage. Defender is moved");
  // The old ledger's roll line does not print beside the narrated rows.
  expect(lines.some((l) => l.startsWith("  roll: d20 "))).toBe(false);

  // 3. The authoritative state (a fresh connection): Impaired landed with its closed-enum expiry.
  const hit = await combatant(ENC, "def");
  expect(impaired(hit.statuses)).toEqual([expect.objectContaining({ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } })]);
  expect(hit.hp).toBe(before.hp - 2);
  expect(hit.pos).toEqual({ x: 5, y: 0 });

  // 4. def (Impaired) counter-attacks atk: the modifier's −1 is a recorded Difficulty die (15 − 1 = 14, hit).
  const atkBefore = await combatant(ENC, "atk");
  const counter = expectOk(await gm("encounter", "attack", "def", "atk", "--encounter", ENC)).stdout;
  expect(counter).toMatch(/^  TO HIT +d20 15 +− 1 Difficulty die += 14 +beats Evasion 8$/m);
  expect(counter).toMatch(/Difficulty net: +Impaired −1/);
  expect((await combatant(ENC, "atk")).hp).toBe(atkBefore.hp - 2);

  // 5–6. Undo the counter-attack, then the Concussion strike: HP, position and Impaired all restored.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  const rewound = await combatant(ENC, "def");
  expect(impaired(rewound.statuses)).toHaveLength(0);
  expect(rewound.hp).toBe(before.hp);
  expect(rewound.pos).toEqual({ x: 3, y: 0 });
  expect((await combatant(ENC, "atk")).hp).toBe(atkBefore.hp);

  // 7. Replay in a fresh room with the same scripted dice: the identical outcome.
  await deploy(ENC2, atk.pilotId, def.pilotId);
  const replayShot = expectOk(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--encounter", ENC2)).stdout;
  const replayed = await combatant(ENC2, "def");
  expect(impaired(replayed.statuses)).toEqual(impaired(hit.statuses));
  expect(replayed.hp).toBe(hit.hp);
  expect(replayed.pos).toEqual(hit.pos);
  // The narrated receipt matches the first shot line for line (the room id is not in it).
  const receipt = (out: string) => out.split("\n").filter((l) => /^(Attacker fires|  [A-Z])/.test(l));
  expect(receipt(shot)).toHaveLength(8);
  expect(receipt(replayShot)).toEqual(receipt(shot));
});
