/**
 * `attack --tech invade` / `attack --tech <id>` name the tech attack by the flag's VALUE, the shape
 * `forecast-attack` documents (`rv-attack-tech-flag`). The arg parser stores a following word as
 * the option's value, so `--tech invade` used to leave no `tech` flag behind: the verb sent a plain
 * `request_attack`, and an attacker holding one weapon fired it as a kinetic attack vs Evasion.
 *
 * Each attacker holds exactly one loadout weapon (an Assault Rifle) so the old behaviour is
 * observable: the server's weapon auto-select would fire it. The dice suit both paths: the first
 * draw is the attack d20, and the rest are valid d6 faces for the rifle's damage should it fire.
 *
 * Everything runs as the GM (host key).
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "tech-value";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

async function up(): Promise<(...args: string[]) => ReturnType<ProofWorld["gm"]>> {
  world = await ProofWorld.up({ dice: [10, 3, 3, 3, 3], coreRulebookSidecar: true, packs: [NPC_PACK_FIXTURE] });
  const gm = world.gm;
  return (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);
}

/** A level-1 Swallowtail-licensed Everest pilot carrying Markerlight and one Assault Rifle. */
async function buildAttacker(): Promise<string> {
  const gm = world!.gm;
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Spotter", "--name", "Spotter Pilot", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Loupe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "1"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot, "--license", "swallowtail", "--rank", "1"));
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_markerlight"));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));
  return pilot;
}

async function deploy(enc: (...args: string[]) => ReturnType<ProofWorld["gm"]>): Promise<void> {
  const pilot = await buildAttacker();
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Spotter", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "hornet", "--tier", "1", "--name", "Hornet", "--combatant-id", "target"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "5,0"));
  expectOk(await enc("activate-unit", "atk"));
}

function target(state: JsonRecord): { hp: number; heat: number; statuses: string[] } {
  const t = state.combatants.target;
  return { hp: t.current.hp, heat: t.current.heat ?? 0, statuses: (t.statuses ?? []).map((s: { name: string }) => s.name) };
}

test("attack --tech invade fires INVADE vs E-Def, not the attacker's one loadout weapon", async () => {
  const enc = await up();
  await deploy(enc);
  const before = target(expectOk(await enc("show", "--json")).json!.state);

  const out = expectOk(await enc("attack", "atk", "target", "--tech", "invade", "--choice", "invade_option=fragment_signal")).stdout;
  expect(out).toContain("Spotter makes a tech attack on Hornet");
  expect(out).toContain("beats E-Def");
  expect(out).not.toContain("fires the Assault Rifle");
  const after = target(expectOk(await enc("show", "--json")).json!.state);
  expect(after.hp).toBe(before.hp);
  expect(after.statuses).toContain("Impaired");
});

test("attack --tech <id> fires the named system tech attack, and a conflicting --weapon is a usage error", async () => {
  const enc = await up();
  await deploy(enc);
  const before = target(expectOk(await enc("show", "--json")).json!.state);

  const conflict = await enc("attack", "atk", "target", "--tech", "ms_markerlight:0", "--weapon", "mw_assault_rifle");
  expect(conflict.exitCode).toBe(EXIT.usage);
  expect(conflict.stderr).toContain("name different actions");

  expectOk(await enc("attack", "atk", "target", "--tech", "ms_markerlight:0"));
  const after = target(expectOk(await enc("show", "--json")).json!.state);
  expect(after.hp).toBe(before.hp);
  expect(after.heat).toBe(before.heat + 2);
  expect(after.statuses).toContain("Lock On");
});
