/**
 * Each Protocol can only be taken once per turn (RAW Core p.62), over the `lvtt` command surface
 * (`projects/protocol-ledger-raw-gaps.md` Phase 1). No shipped Protocol freezes a frequency cap, so
 * before the fix every Protocol could be pressed again and again in one turn.
 *
 * The real `ms_active_camouflage` on a real Everest over the shipped core-rulebook sidecar: the
 * first press lands Invisible, a second press the same turn is refused by name with the ledger
 * unchanged, and the actor's genuinely-next turn accepts it again (the pair, `protocol-ledger-raw-gaps`
 * D5: a refusal alone passes against a wall hardcoded to reject).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "protocol-once";
const CAMO = "ms_active_camouflage";
const NPC_FIXTURE = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-protocol-once-packs-"));
  await cp(NPC_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

const invisible = (s: JsonRecord) => (s.combatants.atk.statuses as JsonRecord[]).some((st) => st.name === "Invisible");

test("Active Camouflage: once this turn, refused on a second press, accepted again next turn", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Sam Vale", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Wraith", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "metalmark", "--rank", "3"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", CAMO));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Ghost", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Mark", "--combatant-id", "mark"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "mark", "--to", "2,0"));

  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("activate", "atk", CAMO));
  const first = await state();
  expect(invisible(first)).toBe(true);
  const slots = first.activation.turn.budget.protocolUses as Record<string, number>;
  expect(Object.values(slots)).toEqual([1]);
  expect(first.activation.turn.budget.actionUses ?? {}).toEqual({});

  expectRejected(await enc("activate", "atk", CAMO), "has already used this Protocol this turn (once per turn)");
  expect((await state()).activation.turn.budget.protocolUses).toEqual(slots);

  // The actor's genuinely-next turn: the Mark takes its turn, the round ends, and round 2 opens on
  // the pc side (the side that did not act last).
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "mark"));
  expectOk(await enc("end-turn", "mark"));
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "atk"));
  expect((await state()).activation.turn.budget.protocolUses ?? {}).toEqual({});
  expectOk(await enc("activate", "atk", CAMO));
  expect(Object.values((await state()).activation.turn.budget.protocolUses as Record<string, number>)).toEqual([1]);
});
