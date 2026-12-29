/**
 * Thermite Charge, a remote-only mine deployed from pilot gear (`thermite-charge-deploy-path`
 * Phases 2 and 3.1). Ported from `cli/scripts/thermite-mine.sh`.
 *
 * An on-foot pilot carrying `pg_thermite_charge` (no mech at all) activates it at an adjacent cell;
 * `deploy_mine` mints a real mine Combatant, unarmed and concealed, which arms at the deployer's own
 * turn end. Then:
 *  - an enemy moving newly adjacent does NOT set it off: the mine's `trigger: "remote"` makes
 *    `mineAdmitsTrigger` refuse every mover (Core p.106's "unless otherwise specified");
 *  - a non-deployer's `detonate-mine` is rejected by `checkMineDetonateLegality`'s ownership gate;
 *  - the deployer's own `detonate-mine` spends the mine and the Burst 1 lands on both itself (adjacent
 *    to its own mine) and the enemy.
 *
 * The numbers stay pinned at the rules/room tiers; this proves the CLI reach. The HP checks are
 * "took some damage", not an exact delta, because the save DC and bonus derive from stats this test
 * doesn't control (a pass halves 3 to 2, a fail deals 3; both are nonzero).
 *
 * Dice: the two Engineering saves of the detonation, drawn in sorted combatant-id order
 * (`deployer` < `enemy`).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "thermite-mine";
const MINE = "deployer:thermite_charge";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The sidecar carries Thermite Charge's overlay clause; it also stages the NPC pack the enemy's
  // `--npc assault` class resolves from (`<world>/packs`, the `--packs` default).
  world = await ProofWorld.up({ dice: [1, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<Record<string, any>> {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("thermite mine: deploys unarmed+concealed, arms at turn end, ignores an adjacent enemy, rejects a non-deployer detonate, and the deployer's detonate lands the burst", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Warbler", "--name", "Warbler", "--json")).json!;
  expectOk(await gm("roster", "add-gear", "--pilot", pilot.pilotId, "--gear", "pg_thermite_charge"));

  // Deployer on foot at (0,0); enemy at (5,0), not yet adjacent to where the mine will land.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--on-foot", "--name", "Warbler", "--combatant-id", "deployer"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", `${world.dir}/packs`, "--name", "Hostile", "--combatant-id", "enemy"));
  expectOk(await enc("place", "--combatant", "deployer", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "enemy", "--to", "5,0"));

  const start = await state();
  const hpDep = start.combatants.deployer.current.hp;
  const hpEnemy = start.combatants.enemy.current.hp;

  // 1. Deploy at (1,0), adjacent to the deployer.
  expectOk(await enc("activate-unit", "deployer"));
  const deploy = expectOk(await enc("activate", "deployer", "pg_thermite_charge:0", "--site", "1,0", "--json")).json!;
  const mine = deploy.state.combatants[MINE];
  expect(mine.concealed).toBe(true);
  expect(mine.mineProfile.armed).toBe(false);
  expect(mine.mineProfile.damage).toBe(3);
  expect(mine.mineProfile.objectDamage).toBe(10);
  expect(mine.mineProfile.trigger).toBe("remote");
  expect(mine.mineProfile.burstRadius).toBe(1);
  expect(mine.mineProfile.saveAxis).toBe("engineering");

  // 2. The deployer's own turn end arms it.
  expectOk(await enc("end-turn", "deployer"));
  expect((await state()).combatants[MINE]?.mineProfile.armed).toBe(true);

  // 3. The enemy moves newly adjacent to the mine. First establish that the move applied, so the
  // no-detonation checks after it aren't vacuous.
  expectOk(await enc("activate-unit", "enemy"));
  const move = expectOk(await enc("move", "--combatant", "enemy", "--to", "2,0", "--json")).json!;
  expect(move.state.combatants.enemy.pos).toEqual({ grid: "square", x: 2, y: 0 });
  const afterMove = await state();
  expect(afterMove.combatants[MINE]?.mineProfile.armed).toBe(true);
  expect(afterMove.combatants[MINE]?.concealed).toBe(true);
  expect(afterMove.combatants.enemy.current.hp).toBe(hpEnemy);
  expect(afterMove.combatants.deployer.current.hp).toBe(hpDep);

  // 4. The enemy (still acting) tries to detonate the deployer's mine: rejected, illegal.
  const reject = expectRejected(
    await enc("detonate-mine", "enemy", MINE, "--json"),
    "Hostile did not deploy Thermite Charge — only the deployer can remotely detonate it",
  );
  const rejectRecord = reject.json ?? reject.error;
  expect(rejectRecord?.ok).toBe(false);
  expect(rejectRecord?.category).toBe("illegal");
  const afterReject = await state();
  expect(afterReject.combatants[MINE]?.mineProfile.armed).toBe(true);
  expect(afterReject.combatants.enemy.current.hp).toBe(hpEnemy);
  expect(afterReject.combatants.deployer.current.hp).toBe(hpDep);

  // Both have acted; advance to round 2 explicitly.
  expectOk(await enc("end-turn", "enemy"));
  expectOk(await enc("end-round"));

  // 5. The deployer detonates its own mine: spent, and both combatants in Burst 1 take damage.
  expectOk(await enc("activate-unit", "deployer"));
  const detonate = expectOk(await enc("detonate-mine", "deployer", MINE, "--json")).json!;
  expect(detonate.ok).toBe(true);
  expect(detonate.hits).toHaveLength(2);
  expect(detonate.mineRemoved).toBe(true);
  const end = await state();
  expect(end.combatants[MINE]).toBeUndefined();
  expect(end.combatants.enemy.current.hp).toBeLessThan(hpEnemy);
  expect(end.combatants.deployer.current.hp).toBeLessThan(hpDep);
});
