/**
 * A contributed invade option over the `lvtt` command surface (`ll1-invade-options` 2.1–3.2):
 * `attack --tech --weapon act_invade --choice invade_option=<entityId>#<key>` takes an option the
 * attacker's talent authors, and a pre-answered option the attacker doesn't carry is refused before
 * the dice.
 *
 * The option is SAFE_CRACKER's Hack/Slash (`t_hacker:2`), off the shipped core-rulebook sidecar. The
 * carrier is real: a rank-2 Hacker pilot through `roster set-talent`, so the id reaches
 * `base.pilotEffectIds` through the spawn. The Hack/Slashed defender's own tech is refused by the
 * room's gate ladder, and its reboot is its own `activate "Hack/Slash#Reboot core computer"`, a SYSTEMS check.
 *
 * Dice: a d20 of 10 for the Invade (10 + Tech Attack 1 = 11 beats E-Def 8, a HIT), then the
 * reboots: 8 + Systems 1 = 9 fails, 9 + 1 = 10 passes. A refused intent draws none.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "invade-options";
const HACK_SLASH = "t_hacker:2#hack_slash";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 8, 9], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** A level-3 Everest pilot (Tech Attack 1), with Hacker at `hackerRank` when given. */
async function pilot(callsign: string, hackerRank?: number): Promise<string> {
  const id = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", id, "--level", "3"));
  expectOk(await gm("roster", "set-skill", "--pilot", id, "--skill", "sys", "--value", "1"));
  if (hackerRank !== undefined) expectOk(await gm("roster", "set-talent", "--pilot", id, "--talent", "t_hacker", "--rank", String(hackerRank)));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", id, "--name", callsign, "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", id, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  return id;
}

/** Deploy the attacker and a hostile defender 5 apart. */
async function deploy(atk: string, def: string): Promise<void> {
  expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", ENC));
  expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", ENC));
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC));
  expectOk(await gm("encounter", "place", "--combatant", "def", "--to", "5,0", "--encounter", ENC));
  expectOk(await gm("encounter", "set-controller", "def", "--gm", "--side", "npc", "--encounter", ENC));
}

async function defender(): Promise<{ heat: number; statuses: string[] }> {
  const def = expectOk(await gm("encounter", "show", "--json", "--encounter", ENC)).json!.state.combatants.def;
  return { heat: def.current.heat, statuses: (def.statuses ?? []).map((s: { name: string }) => s.name) };
}

const INVADE = ["encounter", "attack", "atk", "def", "--tech", "--weapon", "act_invade", "--choice", `invade_option=${HACK_SLASH}`, "--encounter", ENC];

test("invade-options: a SAFE_CRACKER carrier's Hack/Slash walls off the defender's tech until it reboots", async () => {
  await deploy(await pilot("Whiz", 2), await pilot("Ronin"));
  const before = await defender();
  expectOk(await gm(...INVADE));
  const after = await defender();
  expect(after.statuses).toContain("Hack/Slash");
  expect(after.heat).toBe(before.heat + 2);

  expectRejected(await gm("encounter", "attack", "def", "atk", "--tech", "--weapon", "act_invade", "--encounter", ENC), "Hack/Slashed");
  expectOk(await gm("encounter", "activate", "def", "Hack/Slash#Reboot core computer", "--encounter", ENC));
  expect((await defender()).statuses).toContain("Hack/Slash");
  expectOk(await gm("encounter", "activate", "def", "Hack/Slash#Reboot core computer", "--encounter", ENC));
  expect((await defender()).statuses).not.toContain("Hack/Slash");
});

test("invade-options: a pre-answered option the attacker doesn't carry is refused before the dice", async () => {
  await deploy(await pilot("Plain"), await pilot("Ronin"));
  const before = await defender();
  expectRejected(await gm(...INVADE), `has no invade option "${HACK_SLASH}"`);
  expect(await defender()).toEqual(before);
});
