/**
 * ATTACK ENCOUNTER, the Phase 4 v1 acceptance session for the combat engine. Ported from
 * `cli/scripts/attack-encounter.sh`.
 *
 * A GM resolves an attack between two mechs entirely from the CLI, server-authoritative:
 * the CLI sends a `request_attack` intent, the backend's authority rolls its own dice and
 * broadcasts the resolved outcome, the defender's HP drops, undo restores it, and re-resolving
 * the same recorded attack in a fresh room reproduces the identical outcome.
 *
 * Both combatants are a stock Everest (no equipped weapons, so the resolver uses its fallback
 * 1d6 kinetic strike): Evasion 8, attackBonus +1, armor 0, maxHp 15.
 *
 * Dice, verbatim from the script: each of the two attacks draws d20=15 (15+1=16 hits evasion 8,
 * not a crit) then 1d6=4, so the defender goes 15 -> 11. The scripted stream is shared across
 * rooms, so the replay room's attack consumes the second 15,4.
 *
 * Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "atk";
const ENC2 = "replay";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 15, 4] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function hpOf(encounter: string, combatantId: string): Promise<{ hp: number; maxHp: number }> {
  const state = expectOk(await gm("encounter", "show", "--encounter", encounter, "--json")).json!.state;
  const c = state.combatants[combatantId];
  return { hp: c.current.hp, maxHp: c.base.maxHp };
}

async function deploy(encounter: string, pilot: string): Promise<void> {
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", encounter));
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", encounter));
}

test("attack encounter: intent -> authority resolve -> HP drop; undo restores; re-resolve reproduces the outcome", async () => {
  // Build the roster pilot + Everest mech both rooms spawn from.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  expectOk(await gm("roster", "set-skill", "--pilot", pilot, "--skill", "hull", "--value", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Big Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy two combatants at full HP.
  await deploy(ENC, pilot);
  expect(await hpOf(ENC, "def")).toEqual({ hp: 15, maxHp: 15 });
  expect((await hpOf(ENC, "atk")).hp).toBe(15);

  // 2. The attack: d20=15 hits, 1d6=4 damage.
  expectOk(await gm("encounter", "attack", "atk", "def", "--encounter", ENC));

  // 3. A fresh connection reads the authoritative post-attack state.
  expect((await hpOf(ENC, "def")).hp).toBe(11);
  expect((await hpOf(ENC, "atk")).hp).toBe(15);

  // 4-5. Undo rewinds the resolved batch: the defender is back to full.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expect((await hpOf(ENC, "def")).hp).toBe(15);

  // 6. Re-resolving the same attack in a fresh room reproduces the identical outcome.
  await deploy(ENC2, pilot);
  expect((await hpOf(ENC2, "def")).hp).toBe(15);
  const replayed = expectOk(await gm("encounter", "attack", "atk", "def", "--encounter", ENC2, "--json")).json!;
  expect((await hpOf(ENC2, "def")).hp).toBe(11);
  // The single-target `--json` field set, pinned whole (`narration-ledger-retirement` 5.2 moved it
  // off the retired ledger segmenter onto `attackTargets` and must not have changed it).
  expect(Object.keys(replayed).sort()).toEqual(["afterHp", "attacker", "beforeHp", "damage", "destroyed", "events", "hit", "ok", "state", "target", "targets", "undoState"]);
  expect({ target: replayed.target, targets: replayed.targets, beforeHp: replayed.beforeHp, afterHp: replayed.afterHp, damage: replayed.damage, hit: replayed.hit, destroyed: replayed.destroyed }).toEqual({
    target: "def",
    targets: [{ target: "def", outcome: "hit", damage: 4 }],
    beforeHp: 15,
    afterHp: 11,
    damage: 4,
    hit: true,
    destroyed: false,
  });
  // The first room is untouched by the second room's attack.
  expect((await hpOf(ENC, "def")).hp).toBe(15);
});
