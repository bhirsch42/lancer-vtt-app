/**
 * Stay of Execution (`ms_stay_of_execution`, HORUS Lich LL3, Long Rim) over the `lvtt` command
 * surface: the end-to-end proof of `decisions/0060` point 3's two reserved read-sites (the
 * damage-scope mitigate no-op and the status-application block) and `decisions/0055` seam 1a
 * (`on_status_lost`), through the real ws, resolver, reducer, duration bus and undo. Ported from
 * `cli/scripts/stay-of-execution.sh`.
 *
 * The GM applies Stay of Execution (target_next_turn_end) to the Defender with `status add` (the
 * tracker's sanctioned minimum slice; the Quick Tech delivery is its own checkbox). A Concussion
 * Missiles hit then changes no HP at all (damage-scope Immunity suppresses `hp_delta` entirely,
 * never a mitigated zero), and the failed on-hit Hull save's Impaired add is blocked at emission
 * (status-scope Immunity). When the Defender's turn ends, the duration bus expires Stay of
 * Execution and its `on_status_lost` handler lands Stunned against the post-removal state. The
 * Defender's following turn end expires Stunned too, and undo walks the tail back to Stay of
 * Execution.
 *
 * Save DC (`decisions/0004`): the attacker is level 12 (save target 16), the defender level 0
 * (save bonus 10), so a d20=1 save is 11 < 16, a guaranteed fail the status block has to intercept.
 *
 * Round alternation (`decisions/0034` R5): a hostile NPC bystander takes its own no-op turns so the
 * round can cycle back to the PC side between the Defender's two turns.
 *
 * Dice: to-hit d20=10 (+grit 6 = 16 vs evasion 8, a non-crit hit), damage d3=2 (suppressed), Hull
 * save d20=1 (fail). Nothing else draws.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "soe";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The Concussion Missiles on-hit rider lives in the core-rulebook sidecar; the NPC pack is the
  // round-alternation bystander's source.
  world = await ProofWorld.up({ dice: [10, 2, 1], coreRulebookSidecar: true, packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The Defender's HP and status names. */
async function defender(): Promise<{ hp: number; statuses: string[] }> {
  const def = expectOk(await enc("show", "--json")).json!.state.combatants.def;
  return { hp: def.current.hp, statuses: (def.statuses ?? []).map((s: { name: string }) => s.name) };
}

async function takeTurn(id: string) {
  expectOk(await enc("activate-unit", id));
  expectOk(await enc("end-turn", id));
}

test("stay of execution: blocks damage and Impaired, lands Stunned on expiry, Stunned expires a turn later, undo restores", async () => {
  // Attacker: level 12 (forced-save DC 16) with Concussion Missiles. Defender: level 0.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "12"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "drake", "--rank", "2"));
  expectOk(
    await gm("roster", "equip", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_concussion_missiles"),
  );

  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", def, "--level", "0"));
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Sunderheart", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy the Attacker, the Defender and a hostile NPC bystander, placed.
  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Bystander", "--combatant-id", "foe"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "def", "--to", "1,0"));
  expectOk(await enc("move", "--combatant", "foe", "--to", "5,5"));
  const start = await defender();

  // 2. The GM applies Stay of Execution to the Defender.
  expectOk(await enc("status", "add", "--combatant", "def", "--status", "Stay of Execution", "--expiry", "target_next_turn_end"));

  // 3. The attack hits and the save fails, but HP is unchanged and Impaired never lands.
  const attack = expectOk(await enc("attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--json")).json!;
  // The hit and the failed save are real, so the checks below can't pass on a miss or a passed save:
  // the Impaired add was attempted and blocked.
  expect(attack.hit).toBe(true);
  expect(attack.afterHp).toBe(attack.beforeHp);
  expect(attack.warnings).toContain("Defender: IMMUNE to Impaired — status not applied (RAW p.68).");
  const hit = await defender();
  expect(hit.hp).toBe(start.hp);
  expect(hit.statuses).not.toContain("Impaired");
  expect(hit.statuses).toContain("Stay of Execution");

  // 4. The Defender's turn ends: Stay of Execution expires and its on_status_lost handler lands Stunned.
  await takeTurn("def");
  const expired = await defender();
  expect(expired.statuses).toContain("Stunned");
  expect(expired.statuses).not.toContain("Stay of Execution");

  // 5. The bystander and the Attacker take no-op turns so the round can end.
  await takeTurn("foe");
  await takeTurn("atk");
  expectOk(await enc("end-round"));

  // 6. Round 2 opens on the NPC side; the Defender's following turn end expires Stunned.
  await takeTurn("foe");
  await takeTurn("def");
  expect((await defender()).statuses).toEqual([]);

  // 7. Undo walks the tail back until Stay of Execution is restored and Stunned is gone. Looped,
  // capped at 20: each end-turn hook chain pushes its own undo entry only when it emits steps, so
  // the exact count is not a stable constant.
  let restored = await defender();
  for (let i = 0; i < 20; i++) {
    expectOk(await enc("undo"));
    restored = await defender();
    if (restored.statuses.includes("Stay of Execution") && !restored.statuses.includes("Stunned")) break;
  }
  expect(restored.statuses).toContain("Stay of Execution");
  expect(restored.statuses).not.toContain("Stunned");
});
