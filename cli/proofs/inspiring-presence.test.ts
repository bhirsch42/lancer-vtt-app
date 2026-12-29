/**
 * INSPIRING PRESENCE over the `lvtt` command surface (core `t_leader`, the
 * `reduce_pending_damage` transform). Ported from `cli/scripts/inspiring-presence.sh`.
 *
 * The leader's Issue Order (`t_leader:1`) gives an ally a Leadership Die: the `leadership_die`
 * resource plus the "Leadership Die" marker status. When an enemy's hit lands on that ally, the
 * Leadership Die offer fires; accepting it expends the die and rolls 1d6 off the same recorded
 * dice stream, subtracted from the post-mitigation damage. Undo reverses the whole batch: HP,
 * the resource and the marker.
 *
 * `t_leader` is content, so the world boots with the core-rulebook sidecar staged.
 *
 * Dice: to-hit d20=8 (hits Everest evasion 8 exactly, not a crit), damage d6=5 (assault rifle,
 * no AP/armor), then the Leadership Die's reduce d6=3, so 5 - 3 = 2 lands.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "ip";
const EVEREST = "mf_standard_pattern_i_everest";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [8, 5, 3], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The ally's HP, Leadership Die count, and whether it carries the marker status. */
async function ally(): Promise<{ hp: number; dice: number | undefined; marker: boolean }> {
  const a = expectOk(await enc("show", "--json")).json!.state.combatants.ally;
  return {
    hp: a.current.hp,
    dice: a.current.resources?.leadership_die,
    marker: (a.statuses ?? []).some((s: { name: string }) => s.name === "Leadership Die"),
  };
}

async function everest(callsign: string, name: string, mechName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", EVEREST));
  return { pilotId: pilot.pilotId as string, mechId: mech.mechId as string, loadoutId: mech.loadoutId as string };
}

test("inspiring presence: Issue Order grants a Leadership Die; expending it reduces the hit by 1d6; undo restores all", async () => {
  // The leader must genuinely hold t_leader rank 1 for Issue Order.
  const leader = await everest("Cmd", "Leader", "Vanguard");
  expectOk(await gm("roster", "set-talent", "--pilot", leader.pilotId, "--talent", "t_leader", "--rank", "1"));
  const allyPilot = await everest("Ally", "Ally", "Steadfast");
  const enemy = await everest("Foe", "Enemy", "Raider");
  expectOk(
    await gm("roster", "equip", "--pilot", enemy.pilotId, "--mech", enemy.mechId, "--loadout", enemy.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"),
  );

  // 1. Deploy all three.
  expectOk(await enc("add", "--pilot", leader.pilotId, "--mech", "0", "--name", "Leader", "--combatant-id", "leader"));
  expectOk(await enc("add", "--pilot", allyPilot.pilotId, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("add", "--pilot", enemy.pilotId, "--mech", "0", "--name", "Enemy", "--combatant-id", "enemy"));
  expectOk(await enc("move", "--combatant", "enemy", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "ally", "--to", "2,0"));
  const before = await ally();
  expect(before.marker).toBe(false);
  expect(before.dice ?? 0).toBe(0);

  // 2. Issue Order: the ally holds one Leadership Die and the marker.
  expectOk(await enc("activate", "leader", "t_leader:1", "--target", "ally"));
  const granted = await ally();
  expect(granted.dice).toBe(1);
  expect(granted.marker).toBe(true);
  expect(granted.hp).toBe(before.hp);

  // 3. The enemy attacks; Brace declined, the Leadership Die used: 5 - 3 = 2 lands.
  expectOk(await enc("activate-unit", "enemy"));
  expectOk(await enc("attack", "enemy", "ally", "--weapon", "mw_assault_rifle", "--choice", "brace:ally=decline", "--choice", "ally#0:ally=use"));
  const hit = await ally();
  expect(hit.hp).toBe(before.hp - 2);
  expect(hit.dice).toBe(0);
  expect(hit.marker).toBe(false);

  // 4. Undo reverses the whole batch.
  expectOk(await enc("undo"));
  const undone = await ally();
  expect(undone.hp).toBe(before.hp);
  expect(undone.dice).toBe(1);
  expect(undone.marker).toBe(true);
});
