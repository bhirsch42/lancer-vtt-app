/**
 * A pilot wearing a Stealth Hardsuit who FAILS a burn check stops being Invisible
 * (`decisions/0175`, damage outside the reaction window, Phase 1). Ported from
 * `cli/scripts/stealth-hardsuit-burn.sh`.
 *
 * RAW, Core p.106: "They cease to be Invisible if they take ANY damage." The hardsuit's
 * `on:"damage"` clause must fire from the end-of-turn burn tick (`resolveDamageTrigger`), not only
 * from the attack interception window.
 *
 * The sequencing trap, kept: Napalm Bomb deals HP damage as well as marking burn, so if the pilot
 * were already Invisible the ATTACK path would disperse it and the test would pass for the wrong
 * reason. Order: mark burn, then activate the hardsuit (Invisible), then end turn and fail the
 * tick. Step 1 asserts NOT Invisible after the attack and step 2 asserts Invisible before the
 * tick, so the drop in step 3 can only come from the tick.
 *
 * The target is a DISMOUNTED pilot (`--on-foot`), because the hardsuit's clause rides the
 * pilot-gear vector `spawnPilot` freezes (`decisions/0166`). A burn hazard cell never emits
 * `burn_set` and `spawnMine` rejects burn, so only a burn-typed weapon attack marks it.
 *
 * Dice, verbatim: 15 is Pyro's to-hit (+2 = 17 vs evasion 8, not a crit; both damage instances
 * are flat, so no damage dice); 1 is the end-of-turn ENGINEERING check (GRIT 0, 1 < DC 10, fail).
 * HP is padded to 30 so nothing reaches 0.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "stealth-hardsuit-burn";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The pilot "tgt"'s live facts off `encounter show --json`. */
async function tgt(): Promise<{ hp: number; burn: number; invisible: boolean; kind: string }> {
  const c = expectOk(await enc("show", "--json")).json!.state.combatants.tgt;
  return {
    hp: c.current.hp,
    burn: c.current.burn ?? 0,
    invisible: c.statuses.some((s: { name: string }) => s.name === "Invisible"),
    kind: c.kind,
  };
}

test("stealth hardsuit: a failed burn tick disperses the pilot's Invisibility", async () => {
  // A roster pilot wearing a Stealth Hardsuit.
  const pilotId: string = expectOk(await gm("roster", "create-pilot", "--callsign", "Wisp", "--name", "Hardsuit Pilot", "--json")).json!.pilotId;
  expectOk(await gm("roster", "add-gear", "--pilot", pilotId, "--gear", "pg_stealth_hardsuit"));

  // Pyro (tier 2, Napalm Bomb armed) and the pilot on foot.
  const pyro = expectOk(
    await enc("add", "--npc", "pyro", "--tier", "2", "--feature", "npcf_napalm_bomb_pyro", "--name", "Pyro", "--combatant-id", "pyro", "--json"),
  ).json!;
  const napalm = (pyro.added.base.weapons ?? []).find((w: { id: string }) => w.id === "npcf_napalm_bomb_pyro");
  expect(napalm).toBeDefined();
  const napalmKey: string = napalm.instanceId ?? napalm.id;

  expectOk(await enc("add", "--pilot", pilotId, "--on-foot", "--name", "Wisp", "--combatant-id", "tgt"));
  expect((await tgt()).kind).toBe("pilot");
  expectOk(await enc("place", "--combatant", "pyro", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "3,0"));
  expectOk(await enc("edit-base", "--combatant", "tgt", "--max-hp", "30"));
  expectOk(await enc("set-hp", "--combatant", "tgt", "--hp", "30"));

  // 1. Mark burn FIRST: Pyro fires Napalm Bomb at the still-visible pilot.
  const atk = expectOk(await enc("attack", "pyro", "tgt", "--weapon", napalmKey, "--json")).json!;
  expect(atk.hit).toBe(true);
  const s1 = await tgt();
  expect(s1.burn).toBeGreaterThan(0);
  expect(s1.invisible).toBe(false);

  // 2. The pilot's turn: activate the Stealth Hardsuit (Quick action) and go Invisible.
  expectOk(await enc("activate-unit", "tgt"));
  expectOk(await enc("activate", "tgt", "pg_stealth_hardsuit:0"));
  const s2 = await tgt();
  expect(s2.invisible).toBe(true);

  // 3. End the turn: the check fails, the burn is dealt, and the hardsuit's dispersal fires from the tick.
  expectOk(await enc("end-turn", "tgt"));
  const s3 = await tgt();
  expect(s2.hp - s3.hp).toBe(s1.burn);
  expect(s3.burn).toBe(s1.burn);
  expect(s3.invisible).toBe(false);
});
