/**
 * The TECH-TARGET LEGALITY wall (`projects/tech-board-targeting.md` Phase 2): every wall a tech
 * option's target must pass before any dice, the set the click-to-target board mirrors client-side
 * via `techTargetReason`. Ported from `cli/scripts/tech-target-legality.sh`.
 *
 *   1. Sensors range: Invade beyond the caster's Sensors (Everest, 10) is rejected.
 *   2. Tech immunity: a Biological NPC (`npcc_human`, the v3 fixture pack) rejects Invade and
 *      Bolster but accepts Scan and Lock On (the except-list).
 *   3. Self-target: Invade on your own combatant is rejected (RAW "Valid Targets").
 *   4. Willing-ally Invade: a same-side Invade is rejected with the named deferral reason rather
 *      than rolled as an attack against an ally's E-Defense.
 *
 * Every reject fires before the d20, so the script scripts no dice and neither does the port; each
 * rejection is followed by a check that the combatants and the activation ledger are unchanged.
 * Everything runs as the GM.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "tech-target-legality";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-tech-target-legality-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** A level-0 Everest fielded as `combatantId` on the default `pc` side. */
async function fieldEverest(combatantId: string, callsign: string, name: string): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", `${callsign} Pilot`, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign} Mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", name, "--combatant-id", combatantId));
}

/** The parts of state a rejected tech action must leave alone. */
async function snapshot(): Promise<JsonRecord> {
  const { state } = expectOk(await enc("show", "--json")).json!;
  return { combatants: state.combatants, activation: state.activation };
}

async function statusNames(id: string): Promise<string[]> {
  const { state } = expectOk(await enc("show", "--json")).json!;
  const statuses: Array<string | { name: string }> = state.combatants[id].statuses ?? [];
  return statuses.map((s) => (typeof s === "string" ? s : s.name));
}

/** Fire a quick-tech option that must be rejected with `reason`, and prove nothing changed. */
async function expectTechRejected(option: string, target: string, reason: string): Promise<void> {
  const before = await snapshot();
  const r = expectRejected(await enc("quick-tech", "atk", option, "--target", target), reason);
  expect(`${r.stdout}\n${r.stderr}`).toMatch(/rejected/i);
  expect(await snapshot()).toEqual(before);
}

test("tech-target legality: Sensors range, tech immunity, self-target and willing-ally Invade all reject before dice", async () => {
  // Deploy the caster, a same-side teammate, and a real Biological NPC.
  await fieldEverest("atk", "Caster", "Caster");
  await fieldEverest("teammate", "Teammate", "Teammate");
  expectOk(await enc("add", "--npc", "human", "--tier", "1", "--packs", packs, "--name", "Bio", "--combatant-id", "bio"));

  // Teammate at distance 12 (out of Sensors 10); bio in range at 4.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "teammate", "--to", "12,0"));
  expectOk(await enc("place", "--combatant", "bio", "--to", "4,0"));

  // Wall 1: Sensors range.
  await expectTechRejected("invade", "teammate", "Sensors range");

  // Wall 2: tech immunity rejects Invade and Bolster on the Biological NPC...
  await expectTechRejected("invade", "bio", "immune");
  await expectTechRejected("bolster", "bio", "immune");

  // ...but Scan and Lock On on the same target land (the except-list).
  const scan = expectOk(await enc("quick-tech", "atk", "scan", "--target", "bio", "--json")).json!;
  expect(scan.state.combatants.bio.disclosure).toBe("full");
  expectOk(await enc("quick-tech", "atk", "lock_on", "--target", "bio"));
  expect(await statusNames("bio")).toContain("Lock On");

  // Wall 3: self-target.
  await expectTechRejected("invade", "atk", "target itself");

  // Pull the teammate into Sensors range (a free cell; bio sits at 4,0): only the willing-ally wall is left.
  expectOk(await enc("place", "--combatant", "teammate", "--to", "3,0"));

  // Wall 4: same-side Invade is the named deferral, not an attack roll.
  await expectTechRejected("invade", "teammate", "willing-ally invade not yet supported");
});
