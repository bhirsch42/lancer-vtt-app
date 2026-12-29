/**
 * The Immunity facet's TECH-LEGALITY GATE for a manually-applied Shut Down (`decisions/0060`,
 * Lancer Core p.71: "IMMUNITY to all tech actions and attacks, including any from allied
 * characters"). Ported from `cli/scripts/tech-immunity-gate.sh`.
 *
 * With `Shut Down` added to the target by `status add`, every Quick Tech option is rejected before
 * any dice, with no except-list (unlike Biological's Scan/Lock On exceptions): Invade, Lock On,
 * Bolster and Scan each reject, and a Full Tech bundle (lock_on + scan) rejects as a whole, so Full
 * Tech can't route around the gate. The GM's separate `force attack` override skips the gate: the
 * same Invade resolves and FRAGMENT SIGNAL lands Impaired + Slowed.
 *
 * Neither combatant is activated, so the encounter stays in setup (turn idle) and the action
 * economy is inert: the immunity gate is the only thing that can reject here. Everything runs as
 * the GM, as the script did.
 *
 * Dice: every reject draws nothing. Only the closing force attack draws, one to-hit d20 = 15 vs
 * E-Defense 8, a hit. The script's five-15 sequence is kept verbatim.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "tech-immunity-gate";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 15, 15, 15, 15] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** A level-0 Everest fielded as `combatantId`. */
async function fieldEverest(o: { combatantId: string; callsign: string; mechName: string; name: string }): Promise<void> {
  const { combatantId, callsign, mechName, name } = o;
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", `${callsign} Pilot`, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", name, "--combatant-id", combatantId));
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** The parts of state a rejected tech action must leave alone. */
async function snapshot(): Promise<JsonRecord> {
  const s = await state();
  return { combatants: s.combatants, activation: s.activation };
}

async function statusNames(id: string): Promise<string[]> {
  const statuses: Array<string | { name: string }> = (await state()).combatants[id].statuses ?? [];
  return statuses.map((s) => (typeof s === "string" ? s : s.name));
}

/** Run a tech call that the immunity gate must reject, and prove nothing changed. */
async function expectImmuneReject(args: string[]): Promise<void> {
  const before = await snapshot();
  const r = expectRejected(await enc(...args), "immune");
  expect(`${r.stdout}\n${r.stderr}`).toMatch(/rejected/i);
  expect(await snapshot()).toEqual(before);
}

test("tech-immunity gate: Shut Down rejects every Quick Tech option and a Full Tech bundle; force attack punches through", async () => {
  await fieldEverest({ combatantId: "atk", callsign: "Caster", mechName: "Attacker", name: "Caster" });
  await fieldEverest({ combatantId: "def", callsign: "Carrier", mechName: "Defender", name: "Defender" });
  // Within the caster's Sensors range (Everest, 10).
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));
  const hp0 = (await state()).combatants.def.current.hp;

  expectOk(await enc("status", "add", "--combatant", "def", "--status", "Shut Down"));
  expect(await statusNames("def")).toContain("Shut Down");

  // Invade: rejected, HP unchanged.
  await expectImmuneReject(["quick-tech", "atk", "invade", "--target", "def"]);
  expect((await state()).combatants.def.current.hp).toBe(hp0);

  // Lock On: rejected even though it is beneficial-shaped for the attacker; no Lock On lands.
  await expectImmuneReject(["quick-tech", "atk", "lock_on", "--target", "def"]);
  expect(await statusNames("def")).not.toContain("Lock On");

  // Bolster: rejected ("including any from allied characters"); no Bolster lands.
  await expectImmuneReject(["quick-tech", "atk", "bolster", "--target", "def"]);
  expect(await statusNames("def")).not.toContain("Bolster");

  // Scan: rejected too. Shut Down has no except-list.
  await expectImmuneReject(["quick-tech", "atk", "scan", "--target", "def"]);

  // Full Tech (lock_on + scan): the whole bundle rejects.
  await expectImmuneReject(["full-tech", "atk", "--tech", "lock_on:def", "--tech", "scan:def"]);
  const afterBundle = await statusNames("def");
  expect(afterBundle).not.toContain("Lock On");

  // The GM override skips the gate: the same Invade resolves and FRAGMENT SIGNAL lands.
  expectOk(await enc("force", "attack", "atk", "def", "--tech", "--weapon", "act_invade", "--choice", "invade_option=fragment_signal"));
  const landed = await statusNames("def");
  expect(landed).toContain("Impaired");
  expect(landed).toContain("Slowed");
});
