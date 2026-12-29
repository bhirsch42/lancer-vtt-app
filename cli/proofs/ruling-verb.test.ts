/**
 * A GM ruling's `--verb` is the closed attack-verb space (`ATTACK_VERBS`), on both surfaces that
 * take it: `lvtt encounter ruling` and `lvtt game save-ruling`.
 *
 * `barrage` is the case worth proving: it reads like a verb a GM would scope a ruling to, but a
 * Barrage shot presents as `skirmish`, so a ruling scoped to it would mint cleanly and never
 * apply. Each rejection is a usage error naming the legal verbs, and leaves no status or
 * library entry behind. `--verb ram` on the same surfaces still lands, so the rejection is the
 * verb check and not some other gate.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "ruling-verb";
const LEGAL = "ram, grapple, improvised_attack, quick_tech, full_tech, fight, skirmish";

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

async function statusNames(): Promise<string[]> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return (state.combatants.atk.statuses ?? []).map((s: { name: string }) => s.name);
}

test("encounter ruling --verb: an unemittable verb or a typo is a usage error; ram still mints", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));

  for (const verb of ["barrage", "skirmisch"]) {
    const r = expectExit(
      await enc("ruling", "--combatant", "atk", "--status", `GM Ruling: ${verb}`, "--reason", "r", "--accuracy", "1", "--verb", verb),
      EXIT.usage,
    );
    expect(r.stderr).toContain(`--verb must be one of ${LEGAL} (got "${verb}")`);
  }
  expect(await statusNames()).toEqual([]);

  expectOk(await enc("ruling", "--combatant", "atk", "--status", "GM Ruling: Ram Bonus", "--reason", "downhill", "--accuracy", "1", "--verb", "ram"));
  expect(await statusNames()).toEqual(["GM Ruling: Ram Bonus"]);
});

test("game save-ruling --verb: barrage is a usage error and the library is untouched; ram saves", async () => {
  const saved = async () => (expectOk(await gm("game", "list-rulings", "--json")).json!.savedRulings as JsonRecord[]).map((r) => r.id);
  const save = (id: string, verb: string) =>
    gm("game", "save-ruling", "--id", id, "--label", id, "--status", `GM Ruling: ${id}`, "--reason", "r", "--accuracy", "1", "--verb", verb);

  const r = expectExit(await save("volley", "barrage"), EXIT.usage);
  expect(r.stderr).toContain(`--verb must be one of ${LEGAL} (got "barrage")`);
  expect(await saved()).toEqual([]);

  expectOk(await save("ram", "ram"));
  expect(await saved()).toEqual(["ram"]);
});
