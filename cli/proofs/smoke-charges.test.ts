/**
 * SMOKE CHARGES as a live AreaEffect (`expiring-cell-effects` D1/D2/D4/D7, `expiry-matcher-collapse`).
 * Ported from `cli/scripts/smoke-charges.sh`.
 *
 * Throwing `ms_pattern_a_smoke_charges:0` at a site mints ONE standing `AreaEffect` record in
 * `state.areaEffects` (id `<thrower>:area:<site>`) and stamps no status on anybody. Cover is a live
 * positional query off that record: `encounter los` reports soft cover while the target's own cell
 * sits inside the disk and drops it the moment the target walks out. Undo removes the record, a
 * fresh throw reproduces it, and the turn-end area expiry disperses it at the thrower's genuinely
 * next turn-end: it survives the end of the turn it was thrown during and every non-source
 * turn-end, then goes one full round later, undoably.
 *
 * The composite `:0` id addresses the thrown clause only (the entry's `:1` is the Smoke Mine).
 * The thrower stands at (5,4), inside the Range-5 reach of the site (5,0) and outside its Blast 2.
 * Everything runs as the GM (host key), as the script did. Smoke draws no dice (`dice: []`).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "smoke";
const ENC2 = "smoke-replay";
/** Deterministic id (D8): carrier "atk", origin (5,0), a 2d-square key is the plain "x,y". */
const AREA_ID = "atk:area:5,0";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function encIn(enc: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", enc);
}

async function stateOf(enc: string): Promise<JsonRecord> {
  return expectOk(await encIn(enc)("show", "--json")).json!.state;
}

async function areaIn(enc: string): Promise<JsonRecord | undefined> {
  return (await stateOf(enc)).areaEffects?.[AREA_ID];
}

async function coverIn(enc: string): Promise<string> {
  const r = expectOk(await encIn(enc)("los", "--from", "atk", "--to", "mark", "--json")).json!;
  expect(r.result.visible).toBe(true);
  return r.result.cover;
}

test("smoke charges: live area mint, walk-in/walk-out cover, undo, replay, first-turn survival, dispersal, undo", async () => {
  // Build the thrower: a roster Everest with the Smoke Charges system equipped.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Sam Vale", "--json")).json!.pilotId;
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Cloudbank", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(
    await gm("roster", "equip-system", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--system", "ms_pattern_a_smoke_charges"),
  );

  async function deployCloud(enc: string): Promise<void> {
    const e = encIn(enc);
    expectOk(await e("add", "--pilot", atk, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk"));
    expectOk(await e("add", "--npc", "assault", "--tier", "1", "--name", "Mark", "--combatant-id", "mark"));
    expectOk(await e("place", "--combatant", "atk", "--to", "5,4"));
    expectOk(await e("place", "--combatant", "mark", "--to", "5,10"));
  }

  // 1. Deploy the thrower (5,4) and a mark (5,10), outside the coming Blast 2 at (5,0).
  await deployCloud(ENC);
  const e1 = encIn(ENC);

  // 2. Throw during atk's own turn: one AreaEffect lands, nobody's statuses change.
  expectOk(await e1("activate-unit", "atk"));
  expectOk(await e1("activate", "atk", "ms_pattern_a_smoke_charges:0", "--site", "5,0"));
  const thrown = await stateOf(ENC);
  const area = thrown.areaEffects?.[AREA_ID];
  expect(area).toBeDefined();
  expect(area.shape).toBe("disk");
  expect(area.size).toBe(2);
  expect(area.grants).toBe("soft_cover");
  const statusNames = (id: string) => (thrown.combatants[id].statuses ?? []).map((s: JsonRecord) => s.name);
  expect(statusNames("mark")).not.toContain("Soft Cover");
  expect(statusNames("atk")).not.toContain("Soft Cover");

  // 3. Cover follows mark into and back out of the same record.
  expect(await coverIn(ENC)).toBe("none");
  expectOk(await e1("place", "--combatant", "mark", "--to", "5,0"));
  expect(await coverIn(ENC)).toBe("soft");
  expectOk(await e1("place", "--combatant", "mark", "--to", "5,10"));
  expect(await coverIn(ENC)).toBe("none");

  // 4. Undo the walk-out, the walk-in, then the throw itself: area_add inverts to area_remove.
  expectOk(await e1("undo"));
  expectOk(await e1("undo"));
  const undone = expectOk(await e1("undo", "--json")).json!;
  expect(undone.state.areaEffects?.[AREA_ID]).toBeUndefined();

  // 5. Replay the throw mid-turn in a fresh room, with a second pc unit (decoy) so round 1 can close.
  await deployCloud(ENC2);
  const e2 = encIn(ENC2);
  const decoy = expectOk(await gm("roster", "create-pilot", "--callsign", "Bystander", "--name", "J. Doe", "--json")).json!.pilotId;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", decoy, "--name", "Sidecar", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", decoy, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await e2("add", "--pilot", decoy, "--mech", "0", "--name", "Decoy", "--combatant-id", "decoy"));
  expectOk(await e2("place", "--combatant", "decoy", "--to", "0,0"));
  expectOk(await e2("activate-unit", "atk"));
  expectOk(await e2("activate", "atk", "ms_pattern_a_smoke_charges:0", "--site", "5,0"));
  expect(await areaIn(ENC2)).toEqual(area);

  // 6a. Mark stands in the still-live cloud, so later LOS checks read the cloud, not mark's position.
  expectOk(await e2("place", "--combatant", "mark", "--to", "5,0"));
  expect(await coverIn(ENC2)).toBe("soft");

  // 6b. atk's own turn ends (the turn it threw during): the cloud survives (the first-turn punt fix).
  expectOk(await e2("end-turn", "atk"));
  expect(await areaIn(ENC2)).toBeDefined();

  // 6c. mark's (non-source, standing in it) turn-end: the cloud survives.
  expectOk(await e2("activate-unit", "mark"));
  expectOk(await e2("end-turn", "mark"));
  expect(await areaIn(ENC2)).toBeDefined();

  // 6d. decoy's (non-source) turn-end: the cloud survives, and round 1 is complete.
  expectOk(await e2("activate-unit", "decoy"));
  expectOk(await e2("end-turn", "decoy"));
  expect(await areaIn(ENC2)).toBeDefined();

  // 6e. Close round 1; round 2 opens npc, so mark goes first.
  expectOk(await e2("end-round"));
  expectOk(await e2("activate-unit", "mark"));
  expectOk(await e2("end-turn", "mark"));

  // 6f. atk's genuinely next turn-end disperses the cloud; mark never moved, the cloud left.
  expectOk(await e2("activate-unit", "atk"));
  expectOk(await e2("end-turn", "atk"));
  expect(await areaIn(ENC2)).toBeUndefined();
  expect(await coverIn(ENC2)).toBe("none");

  // 6g. Undo restores the dispersed cloud (area_remove inverts to area_add).
  const restored = expectOk(await e2("undo", "--json")).json!;
  expect(restored.state.areaEffects?.[AREA_ID]).toEqual(area);
});
