/**
 * Stormbringer's opt-in Prone rider (`optional-effect-prompts` Phase 1b, `decisions/0127`). Ported
 * from `cli/scripts/stormbringer-opt-in.sh`.
 *
 * `t_stormbringer:1`'s RAW "may" ("1/round, when you successfully attack with a Launcher and
 * consume Lock On, you may also knock your target Prone") is a pre-declared player checkbox, not
 * an automatic apply, and declining costs nothing: the 1/round cap is spent only when the rider
 * fires. The opt-in gate sits above the `consumeResourceOnApply` cap check in `fireTrigger`; the
 * affirmative encoding is the literal `"true"` under `optIn:stormbringer_prone`, and anything else
 * (including no answer) declines, fail-closed (D5).
 *
 * Three Launcher attacks (Shatterhead Colony Missiles: no on-hit rider of its own) by the same
 * attacker on the same Locked-On target in one round, Lock On re-applied between attacks:
 *   1. no opt-in: Lock On consumes, no Prone, cap untouched;
 *   2. opt in: Prone lands, cap reads 1 (attack 1's decline did not pre-spend it);
 *   3. opt in again: cap still 1, no further spend.
 *
 * `t_stormbringer:1` is pack content, so the world stages the core-rulebook sidecar.
 *
 * Dice: a uniform buffer of 90 "2"s, since the accuracy-die count shifts once Prone lands.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "storm";
const WEAPON = "mw_shatterhead_colony_missiles";
const CAP_KEY = "consume_cap:t_stormbringer:1";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: Array(90).fill(2), coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The target's HP and statuses, and the attacker's Stormbringer 1/round counter. */
async function scene(): Promise<{ tgtHp: number; lockOn: boolean; prone: boolean; cap: unknown }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const tgt = state.combatants.tgt;
  const names = (tgt.statuses ?? []).map((s: { name: string }) => s.name);
  return {
    tgtHp: tgt.current.hp,
    lockOn: names.includes("Lock On"),
    prone: names.includes("Prone"),
    cap: state.combatants.atk.current.resources?.[CAP_KEY],
  };
}

async function reapplyLockOn() {
  expectOk(await enc("status", "add", "--combatant", "tgt", "--status", "Lock On"));
}

async function attack(optIn: boolean) {
  const choices = ["--choice", "consume:Lock On=consume"];
  if (optIn) choices.push("--choice", "optIn:stormbringer_prone=true");
  expectOk(await enc("attack", "atk", "tgt", "--weapon", WEAPON, ...choices));
}

test("stormbringer: declining the Prone rider is free; accepting spends the 1/round cap once", async () => {
  // Attacker: level 12, t_stormbringer rank 1, Saladin 1 for the Launcher on the Main mount.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", atk.pilotId, "--level", "12"));
  expectOk(await gm("roster", "set-talent", "--pilot", atk.pilotId, "--talent", "t_stormbringer", "--rank", "1"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk.pilotId, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk.pilotId, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", atk.pilotId, "--license", "saladin", "--rank", "1"));
  expectOk(await gm("roster", "equip", "--pilot", atk.pilotId, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", WEAPON));

  // Target: a plain Everest.
  const tgt = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!;
  const tmech = expectOk(await gm("roster", "create-mech", "--pilot", tgt.pilotId, "--name", "Sandbag", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", tgt.pilotId, "--mech", tmech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", atk.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", tgt.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "tgt"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "3,0"));

  // 1. Decline (no opt-in answer at all).
  await reapplyLockOn();
  const start = await scene();
  expect(start.lockOn).toBe(true);
  expect(start.prone).toBe(false);
  await attack(false);
  const declined = await scene();
  expect(declined.tgtHp).toBeLessThan(start.tgtHp); // the attack hit
  expect(declined.lockOn).toBe(false);
  expect(declined.prone).toBe(false);
  expect(declined.cap ?? 0).toBe(0);

  // 2. Same round, opt in: Prone lands and the cap is spent once.
  await reapplyLockOn();
  await attack(true);
  const accepted = await scene();
  expect(accepted.tgtHp).toBeLessThan(declined.tgtHp);
  expect(accepted.lockOn).toBe(false);
  expect(accepted.prone).toBe(true);
  expect(accepted.cap).toBe(1);

  // 3. Same round, opt in again: the budget is exhausted, so no second spend.
  await reapplyLockOn();
  await attack(true);
  const exhausted = await scene();
  expect(exhausted.tgtHp).toBeLessThan(accepted.tgtHp);
  expect(exhausted.lockOn).toBe(false);
  expect(exhausted.cap).toBe(1);
});
