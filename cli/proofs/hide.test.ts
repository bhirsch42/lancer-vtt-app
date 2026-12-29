/**
 * The HIDE stealth Quick action, its GM override, and its two v1 reveal triggers over the `lvtt`
 * command surface (hide-search Phase 2). Ported from `cli/scripts/hide.sh`.
 *
 *   - `hide` in the open: the cover auto-check hard-rejects (a hostile has a clear line, no cover),
 *     and no Hidden status lands.
 *   - `hide` behind soft cover on the sightline: Hidden applies.
 *   - `force hide` in the open: the separate GM override stamps Hidden unconditionally, skipping the
 *     cover check and the budget (decisions/0042; never a flag on `hide`).
 *   - attacking while Hidden: the post-attack reveal trigger (decisions/0044) clears Hidden.
 *   - ending the turn while exposed: the turn-end reveal re-runs the cover check and clears Hidden.
 *
 * The cover check is measured against hostiles, so the watcher is a real NPC (`--npc assault`) from
 * the NPC `.lcp` staged in a throwaway packs folder passed by `--packs`, as in the script. The hider
 * is a PC Everest. The cover check rides `terrainVisibility`, so one `terrain set --cover soft` cell
 * on the (0,0)->(3,0) sightline is the difference between the open and behind cover.
 *
 * Dice: only the attack draws (a fallback 1d6 strike: d20=15, damage 2). The test asserts the Hidden
 * flip, never a die face; the reveal fires on any attack made.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "hide";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 2, 15, 2] });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-hide-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, basename(NPC_PACK_FIXTURE)));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** Whether the hider carries the Hidden status, off `encounter show --json`. */
async function hiderHidden(): Promise<boolean> {
  const hider = expectOk(await enc("show", "--json")).json!.state.combatants.hider;
  return (hider.statuses ?? []).some((s: { name: string }) => s.name === "Hidden");
}

test("hide: cover-gated both ways, force hide overrides it, and both reveal triggers clear Hidden", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. The hider at (0,0) and a hostile NPC watcher at (3,0): a clear sightline, in the open.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Hider", "--combatant-id", "hider"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Watcher", "--combatant-id", "watcher"));
  expectOk(await enc("place", "--combatant", "hider", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "watcher", "--to", "3,0"));

  // 2. Hide in the open: rejected by the cover auto-check, no Hidden status.
  const rejected = expectRejected(await enc("hide", "hider"), "in the open");
  expect(`${rejected.stdout}\n${rejected.stderr}`.toLowerCase()).toContain("rejected");
  expect(await hiderHidden()).toBe(false);

  // 3. Soft cover on the sightline at (1,0), then Hide: Hidden applies.
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--cover", "soft"));
  expectOk(await enc("hide", "hider"));
  expect(await hiderHidden()).toBe(true);

  // 4. Reset: clear Hidden and remove the cover, so force hide is proven in the open.
  expectOk(await enc("status", "remove", "--combatant", "hider", "--status", "Hidden"));
  expectOk(await enc("terrain", "clear", "--cell", "1,0"));
  expect(await hiderHidden()).toBe(false);

  // 5. Force-hide in the open: the GM override stamps Hidden, skipping the cover check.
  expectOk(await enc("force", "hide", "hider"));
  expect(await hiderHidden()).toBe(true);

  // 6. Attack while Hidden (fallback 1d6 strike): the post-attack reveal clears Hidden.
  expectOk(await enc("attack", "hider", "watcher"));
  expect(await hiderHidden()).toBe(false);

  // 7. Re-hide by force (still in the open), activate, end the turn: the turn-end reveal clears it.
  expectOk(await enc("activate-unit", "hider"));
  expectOk(await enc("force", "hide", "hider"));
  expect(await hiderHidden()).toBe(true);
  expectOk(await enc("end-turn", "hider"));
  expect(await hiderHidden()).toBe(false);
});
