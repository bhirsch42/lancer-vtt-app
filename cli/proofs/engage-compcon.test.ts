/**
 * Engage COMP/CON over the `lvtt` command surface (`ai-cascade-subsystem` P3, Lancer Core p.71).
 * Ported from `cli/scripts/engage-compcon.sh`.
 *
 * Engage COMP/CON is reachable only for a mech carrying a cascade-immune AI system (`tg_ai` +
 * `tg_no_cascade`). The real `ms_comp_con_class_assistant_unit` ships that tag pair in
 * `@massif/lancer-data`, so no synthetic pack is needed. A plain mech is rejected ("no
 * COMP/CON-class system"); the carrier lands the marker-only `COMP/CON Engaged` status as a free
 * protocol (nothing charged); a re-fire is rejected ("already Engaged": the persistent marker is
 * the once-constraint).
 *
 * The GM drives the first test on nobody's turn, as the script did. The second walks turns: under
 * COMP/CON the pilot's talent action (Leader's Issue Order) is gone (Core p.106), and taking control
 * back is refused on the Engage's own turn and once a later turn has spent anything, then works at
 * the start of a later turn and brings the talent back. No dice are drawn.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "engage-compcon";
const EVEREST = "mf_standard_pattern_i_everest";
const COMPCON_SYSTEM = "ms_comp_con_class_assistant_unit";
const ENGAGED = "COMP/CON Engaged";

let world: ProofWorld | undefined;
let gm: Lvtt;

async function up(opts: Parameters<typeof ProofWorld.up>[0] = {}): Promise<void> {
  world = await ProofWorld.up(opts);
  gm = world.gm;
}

afterEach(async () => {
  await world?.down();
  world = undefined;
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

const statusNames = (s: JsonRecord, id: string): string[] =>
  (s.combatants[id].statuses ?? []).map((st: { name: string }) => st.name);

/** Build an Everest pilot/mech; returns the ids `equip-system` needs. */
async function buildEverest(callsign: string, name: string, mechName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", EVEREST));
  return { pilotId: pilot.pilotId as string, mechId: mech.mechId as string, loadoutId: mech.loadoutId as string };
}

test("engage-compcon: rejects a plain mech, lands the free marker on a COMP/CON carrier, rejects a re-fire", async () => {
  await up();
  // 1-2. A plain Everest, and one carrying the real COMP/CON-class system.
  const plain = await buildEverest("Plain", "Plain Pilot", "Plain Rig");
  const cc = await buildEverest("Compcon", "COMP/CON Pilot", "COMP/CON Rig");
  expectOk(
    await gm("roster", "equip-system", "--pilot", cc.pilotId, "--mech", cc.mechId, "--loadout", cc.loadoutId, "--system", COMPCON_SYSTEM),
  );

  // 3. Deploy both.
  expectOk(await enc("add", "--pilot", plain.pilotId, "--mech", "0", "--name", "Plain", "--combatant-id", "plain"));
  expectOk(await enc("add", "--pilot", cc.pilotId, "--mech", "0", "--name", "CompCon", "--combatant-id", "cc"));
  const deployed = await state();
  expect(deployed.combatants.plain.base.equippedSystems ?? []).toEqual([]);
  const ccTags = deployed.combatants.cc.base.equippedSystems.find((s: JsonRecord) => s.id === COMPCON_SYSTEM).tags.map((t: JsonRecord) => t.id);
  expect(ccTags).toEqual(expect.arrayContaining(["tg_ai", "tg_no_cascade"]));
  expect(statusNames(deployed, "plain")).toEqual([]);
  expect(statusNames(deployed, "cc")).toEqual([]);

  // 4. The plain mech has nothing to engage: rejected, nothing lands.
  const r4 = expectRejected(await enc("engage-compcon", "plain", "--json"), "no COMP/CON-class system");
  expect(r4.error?.rejected).toBe(true);
  const after4 = await state();
  expect(statusNames(after4, "plain")).toEqual([]);
  expect(after4.activation).toEqual(deployed.activation);

  // 5. The carrier lands the marker-only status, charging nothing (the activation ledger is untouched).
  const r5 = expectOk(await enc("engage-compcon", "cc", "--json")).json!;
  expect(r5.applied).toBe(true);
  expect(statusNames(r5.state, "cc")).toEqual([ENGAGED]);
  const after5 = await state();
  expect(statusNames(after5, "cc")).toEqual([ENGAGED]);
  expect(statusNames(after5, "plain")).toEqual([]);
  expect(after5.activation).toEqual(deployed.activation);

  // 6. A re-fire is rejected: the persistent marker is the once-constraint. Still exactly one marker.
  const r6 = expectRejected(await enc("engage-compcon", "cc", "--json"), "already Engaged");
  expect(r6.error?.rejected).toBe(true);
  const after6 = await state();
  expect(statusNames(after6, "cc")).toEqual([ENGAGED]);
  expect(after6.activation).toEqual(deployed.activation);
});

test("take-back-compcon: talents are off under COMP/CON; control comes back only at the start of a later turn", async () => {
  await up({ coreRulebookSidecar: true });
  const cc = await buildEverest("Compcon", "COMP/CON Pilot", "COMP/CON Rig");
  expectOk(await gm("roster", "set-talent", "--pilot", cc.pilotId, "--talent", "t_leader", "--rank", "1"));
  expectOk(await gm("roster", "equip-system", "--pilot", cc.pilotId, "--mech", cc.mechId, "--loadout", cc.loadoutId, "--system", COMPCON_SYSTEM));
  const ally = await buildEverest("Ally", "Ally Pilot", "Ally Rig");
  expectOk(await enc("add", "--pilot", cc.pilotId, "--mech", "0", "--name", "CompCon", "--combatant-id", "cc"));
  expectOk(await enc("add", "--pilot", ally.pilotId, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  // An NPC-side unit, so each new round has a side to alternate to.
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("place", "--combatant", "cc", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "10,10"));

  /** End cc's turn, let the others take theirs, open the next round, and walk to cc's turn. */
  const nextRound = async () => {
    expectOk(await enc("end-turn", "cc"));
    const others = async () => {
      for (const id of ["foe", "ally", "foe"]) if ((await enc("activate-unit", id)).exitCode === 0) expectOk(await enc("end-turn", id));
    };
    await others();
    expectOk(await enc("end-round"));
    if ((await enc("activate-unit", "cc")).exitCode !== 0) {
      await others();
      expectOk(await enc("activate-unit", "cc"));
    }
  };

  // 1. Round 1: engage. Issue Order (a talent's action) is no longer the mech's to take, and
  //    control can't come back on the Engage's own turn.
  expectOk(await enc("activate-unit", "cc"));
  expectOk(await enc("engage-compcon", "cc"));
  expectRejected(await enc("activate", "cc", "t_leader:1", "--target", "ally", "--json"), "t_leader:1");
  expectRejected(await enc("take-back-compcon", "cc", "--json"), "Engaged its COMP/CON this turn");
  expect(statusNames(await state(), "cc")).toContain(ENGAGED);

  // 2. Round 2: a Boost first, so the turn's start has passed: refused.
  await nextRound();
  expectOk(await enc("boost", "cc"));
  expectRejected(await enc("take-back-compcon", "cc", "--json"), "only at the start of CompCon's own turn");

  // 3. Round 3, first thing: control comes back, and Issue Order with it.
  await nextRound();
  const back = expectOk(await enc("take-back-compcon", "cc", "--json")).json!;
  expect(back.applied).toBe(true);
  expect(statusNames(back.state, "cc")).not.toContain(ENGAGED);
  expectOk(await enc("activate", "cc", "t_leader:1", "--target", "ally"));
});
