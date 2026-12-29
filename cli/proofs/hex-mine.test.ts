/**
 * The HEX Explosive Mine end to end through the `deploy_mine` DSL atom (`deployable-mine-affordances`
 * Phase 1). Ported from `cli/scripts/hex-mine.sh`.
 *
 * `activate <deployer> ms_pattern_b_hex_charges:1 --site <cell>` is the OFFSET deploy id (`:0` is
 * the thrown Frag Grenade, `:1` the Explosive Mine, decisions/0117/0123). The atom mints a real mine
 * Combatant via spawnMine, unarmed and concealed (the deployer is mid-turn). The deployer's own
 * turn-end arms it, and an enemy moving newly adjacent detonates it for the entry's authored 2d6
 * explosive (not lancer-data's suspected-typo 3d6), AGILITY save, half on a pass.
 *
 * Row separation: firing the grenade row (:0) never deploys a mine, and the mine row (:1) never
 * resolves the grenade's Blast 1.
 *
 * Dice: damage rolls once for the whole burst, before the per-target saves (`resolveMineDetonation`):
 * 3+4 = 7. Then a d20 save for every character in range, deployer included (no same-side exemption):
 * the Sapper at (0,0) is adjacent to the mine at (1,0), so its save (15) comes first, then the
 * mover's (15). The mover rolls its own AGILITY (0 on a level-0 Everest) against the deployer's DC
 * 10 (decisions/0163): 15 passes, so it takes half of 7, rounded up: 4.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "hex-mine";
const MINE = "deployer:hex_mine";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // HEX Charges' overlay body (both clauses) is content in `packs/core-rulebook`, not an engine
  // intrinsic, so the pack's sidecar is staged before boot.
  world = await ProofWorld.up({ dice: [3, 4, 15, 15], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** A level-0 unweaponed Everest; returns its pilot, mech and loadout ids. */
async function mkmech(callsign: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return { pilotId: pilot.pilotId as string, mechId: mech.mechId as string, loadoutId: mech.loadoutId as string };
}

test("hex mine: deploys unarmed+concealed at :1, arms on the deployer's turn-end, detonates for half of 2d6 on a newly-adjacent mover; the grenade row never crosses", async () => {
  const dep = await mkmech("Sapper");
  const mov = await mkmech("Mover");
  // HEX Charges must be genuinely equipped (granted-action-carrier-ownership).
  expectOk(await gm("roster", "equip-system", "--pilot", dep.pilotId, "--mech", dep.mechId, "--loadout", dep.loadoutId, "--system", "ms_pattern_b_hex_charges"));

  // Deployer at (0,0); mover at (6,0), within move budget of (2,0) but not already adjacent to (1,0).
  expectOk(await enc("add", "--pilot", dep.pilotId, "--mech", "0", "--name", "Sapper", "--combatant-id", "deployer"));
  expectOk(await enc("add", "--pilot", mov.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("place", "--combatant", "deployer", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "mover", "--to", "6,0"));

  // 0. Control: firing the grenade row (:0) at a far-off site deploys no mine.
  expectOk(await enc("activate", "deployer", "ms_pattern_b_hex_charges:0", "--site", "5,5"));
  expect((await state()).combatants[MINE]).toBeUndefined();

  // 1. The mine row (:1) at an adjacent free site mints a real mine: concealed, unarmed, 2d6 unrolled.
  const before = (await state()).combatants;
  const deploy = expectOk(await enc("activate", "deployer", "ms_pattern_b_hex_charges:1", "--site", "1,0", "--json")).json!;
  const mine = deploy.state.combatants[MINE];
  expect(mine).toBeDefined();
  expect(mine.concealed).toBe(true);
  expect(mine.mineProfile.armed).toBe(false);
  expect(mine.mineProfile.damage).toEqual({ count: 2, sides: 6 });

  // Row separation: the :1 activation produced no save step (the grenade's Blast 1 never ran).
  // The script grepped the record's `events` for a save op; those events are change notices that
  // never carry steps, so the typed claim is added: nobody's HP moved and exactly one combatant
  // (the mine) appeared.
  expect(Array.isArray(deploy.events)).toBe(true);
  expect(JSON.stringify(deploy.events)).not.toContain('"op":"save"');
  expect(deploy.state.combatants.deployer.current.hp).toBe(before.deployer.current.hp);
  expect(deploy.state.combatants.mover.current.hp).toBe(before.mover.current.hp);
  expect(Object.keys(deploy.state.combatants).sort()).toEqual([...Object.keys(before), MINE].sort());

  // 2. The deployer's own turn ending arms the mine.
  expectOk(await enc("activate-unit", "deployer"));
  expectOk(await enc("end-turn", "deployer"));
  expect((await state()).combatants[MINE].mineProfile.armed).toBe(true);

  // 3. The mover enters (2,0), newly adjacent to the mine: it detonates and is removed, and the
  //    mover takes half of the drawn 7, rounded up.
  const hpStart: number = (await state()).combatants.mover.current.hp;
  expectOk(await enc("activate-unit", "mover"));
  const detonate = expectOk(await enc("move", "--combatant", "mover", "--to", "2,0", "--json")).json!;
  expect(detonate.state.combatants[MINE]).toBeUndefined();
  expect(detonate.state.combatants.mover.current.hp).toBe(hpStart - 4);
});
