/**
 * The Jammed status-keyed action-legality wall (status-catalog-completion Phase 3,
 * `decisions/0062`, RAW Core p.78). Ported from `cli/scripts/jammed-gate.sh`.
 *
 * A JAMMED character can't take tech actions, and its attacks are limited to Improvised Attack,
 * Grapple, or Ram; it also can't BENEFIT from tech actions, even an ally's. Over the real ws:
 *   - Ram (`act_ram`), a carved-out legal attack, resolves (def knocked Prone);
 *   - a standard weaponless attack is rejected before any dice;
 *   - Invade (a tech attack) is rejected;
 *   - an ally's Bolster targeting the Jammed unit is rejected.
 *
 * No unit is activated, so the encounter stays in setup (turn idle): the action economy and the
 * reaction-offer window are inert, and only the Jammed wall (and Ram's range/size gates) can
 * reject. The GM drives every call, as the bash harness did.
 *
 * Dice: Ram is the only step that draws, one d20 (18, a hit vs Evasion 8). The rest is buffer.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "jammed-gate";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 18, 18] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

type Status = { name: string };

async function combatants() {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

const names = (statuses: Status[] | undefined) => (statuses ?? []).map((s) => s.name);

test("jammed gate: Ram resolves; a standard attack, Invade and an ally's Bolster are rejected before dice", async () => {
  // Three level-0 Everests: atk (will be Jammed), def (the target), ally (the Bolster caster).
  const pilots: Record<string, string> = {};
  for (const who of ["atk", "def", "ally"]) {
    const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", `${who}-cs`, "--name", `${who} pilot`, "--json")).json!;
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${who}-mech`, "--json")).json!;
    expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
    pilots[who] = pilot.pilotId;
  }

  // 1. Deploy all three, mutually adjacent.
  expectOk(await enc("add", "--pilot", pilots.atk!, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilots.def!, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("add", "--pilot", pilots.ally!, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "1,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "0,0"));

  // 2. Jam atk.
  expectOk(await enc("status", "add", "--combatant", "atk", "--status", "Jammed"));
  const jammed = await combatants();
  expect(names(jammed.atk.statuses)).toContain("Jammed");
  expect(names(jammed.def.statuses)).not.toContain("Prone");

  // A. Ram is in Jammed's legal attack set: it resolves and knocks def Prone.
  const ram = expectOk(await enc("attack", "atk", "def", "--weapon", "act_ram", "--json"));
  expect(names(ram.json!.state.combatants.def.statuses)).toContain("Prone");

  // B. A standard (weaponless fallback) attack is outside the legal set: rejected, nothing lands.
  const beforeB = await combatants();
  const b = expectRejected(await enc("attack", "atk", "def"), "Jammed");
  expect(`${b.stdout}\n${b.stderr}`.toLowerCase()).toContain("improvised attack, grapple, or ram");
  const afterB = await combatants();
  expect(afterB.def.current.hp).toBe(beforeB.def.current.hp);
  expect(afterB.def.current).toEqual(beforeB.def.current);
  expect(afterB.def.statuses).toEqual(beforeB.def.statuses);

  // C. Invade is a tech action: Jammed forbids all tech, attack or not.
  const c = expectRejected(await enc("attack", "atk", "def", "--tech", "--weapon", "act_invade"), "Jammed");
  expect(`${c.stdout}\n${c.stderr}`.toLowerCase()).toContain("can't take tech actions");
  const afterC = await combatants();
  expect(afterC.def.current).toEqual(beforeB.def.current);
  expect(afterC.def.statuses).toEqual(beforeB.def.statuses);
  expect(afterC.atk.current).toEqual(beforeB.atk.current);

  // D. An ally's Bolster on the Jammed atk: a Jammed unit can't benefit from tech, even an ally's.
  const d = expectRejected(await enc("activate", "ally", "act_bolster", "--target", "atk"), "Jammed");
  expect(`${d.stdout}\n${d.stderr}`.toLowerCase()).toContain("benefit from tech actions");
  const afterD = await combatants();
  expect(names(afterD.atk.statuses)).not.toContain("Bolster");
  expect(afterD.atk.statuses).toEqual(afterC.atk.statuses);
});
