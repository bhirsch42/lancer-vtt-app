/**
 * LINE OF SIGHT on the quick tech actions (`projects/tech-los-lock-on-invade.md` Phase 1).
 * Ported from `cli/scripts/tech-los.sh`.
 *
 * Lock On and Invade (SRD L480/L488, "within SENSORS and line of sight") are rejected through a
 * sight-blocking wall with an honest per-verb reason. Scan (already Sensors + LoS gated) still
 * rejects through the same wall and resolves once it is cleared, so the `checkTechLoS`
 * generalization preserved it. Bolster (SRD L464) is Sensors-only, so the same wall does not
 * block it: the asymmetry is RAW.
 *
 * No dice are drawn: Lock On, Bolster and Scan don't roll, and the one Invade is rejected before
 * any roll. Caster and target are same-side on purpose: a resolving Invade would hit the unrelated
 * willing-ally-Invade wall, and Invade's clear-LoS path is pinned by unit coverage. Everything
 * runs as the GM.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "tech-los";

let world: ProofWorld;
let gm: Lvtt;
beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});
afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function combatants(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

function statusNames(c: JsonRecord): string[] {
  const statuses: Array<string | { name: string }> = c.statuses ?? [];
  return statuses.map((s) => (typeof s === "string" ? s : s.name));
}

test("tech LoS: a wall rejects Lock On, Invade and Scan but not Bolster; clearing it lets Scan resolve", async () => {
  // A roster pilot + Everest mech is the spawn source for both caster and target.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Jane Doe", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Caster at 0,0 and target at 5,0: distance 5, within Sensors 10, clear LoS.
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Caster", "--combatant-id", "caster"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Target", "--combatant-id", "target"));
  expectOk(await enc("place", "--combatant", "caster", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "5,0"));

  // 2. With a clear sightline Lock On lands.
  const locked = expectOk(await enc("quick-tech", "caster", "lock_on", "--target", "target", "--json")).json!;
  expect(statusNames(locked.state.combatants.target)).toContain("Lock On");

  // 3. A sight-blocking wall between them.
  expectOk(await enc("terrain", "set", "--cell", "2,0", "--blocks-sight"));
  const walled = await combatants();
  expect(walled.target.disclosure).toBeUndefined();

  // 4-6. Lock On, Invade and Scan through the wall are each rejected with their own prefix,
  // and none of them changes the state.
  for (const [option, prefix] of [
    ["lock_on", "lock on:"],
    ["invade", "invade:"],
    ["scan", "scan:"],
  ] as const) {
    const r = expectRejected(await enc("quick-tech", "caster", option, "--target", "target"), `${prefix} Caster has no line of sight to Target`);
    expect(r.stderr).toContain("REJECTED");
    expect(await combatants()).toEqual(walled);
  }

  // 7. Bolster is Sensors-only: the same wall doesn't block it.
  const bolstered = expectOk(await enc("quick-tech", "caster", "bolster", "--target", "target", "--json")).json!;
  expect(statusNames(bolstered.state.combatants.target)).toContain("Bolster");

  // 8. With the wall cleared, Scan resolves: the wall was the cause.
  expectOk(await enc("terrain", "clear", "--cell", "2,0"));
  const scanned = expectOk(await enc("quick-tech", "caster", "scan", "--target", "target", "--json")).json!;
  expect(scanned.state.combatants.target.disclosure).toBe("full");
});
