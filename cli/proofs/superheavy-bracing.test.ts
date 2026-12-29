/**
 * The Superheavy-bracing loadout invariant over the `lvtt roster` surface (RAW core p.32:
 * "Superheavy weapons ... [rules text omitted] any size", the second
 * left EMPTY as bracing). Ported from `cli/scripts/superheavy-bracing.sh`.
 *
 * The reducer enforces it as a tenant of `checkLoadoutInvariants`
 * (`packages/domain/src/loadoutInvariants.ts`, the post-apply seam `equip_weapon` calls): a loadout
 * with N Superheavy weapons needs N OTHER fully-empty mounts. The rule composes both ways:
 *   1. A Superheavy in the Heavy mount with other mounts empty is accepted.
 *   2. Filling the LAST free mount while a Superheavy is mounted is rejected.
 *   3. On a fresh mech with every other mount already full, the Superheavy itself is rejected.
 *
 * The Everest is GMS (license-free) with Main(0) / Flex(1) / Heavy(2) mounts, and the Cyclone Pulse
 * Rifle is a GMS Superheavy, so the license gate never interferes. Everything runs as the GM (host
 * key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const EVEREST = "mf_standard_pattern_i_everest"; // GMS frame: Main(0), Flex(1), Heavy(2)
const W_SUPER = "mw_cyclone_pulse_rifle"; // GMS, size Superheavy: fits the Heavy mount only
const W_MAIN = "mw_assault_rifle"; // GMS, size Main: fills the Main mount (0)
const W_AUX = "mw_missile_rack"; // GMS, size Auxiliary: fills the Flex mount (1)
const BRACE_REASON = "needs another mount left empty for bracing";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("superheavy bracing: accepted with a free mount, the last free mount is reserved, no brace rejects the Superheavy", async () => {
  // 1. A pilot + mech on the GMS Everest.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada Vex", "--json")).json!.pilotId as string;

  async function newEverest(name: string) {
    const created = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", name, "--json")).json!;
    const mech = created.mechId as string;
    const loadout = created.loadoutId as string;
    expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", EVEREST));
    const equip = async (mount: number, weapon: string) =>
      gm("roster", "equip", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", String(mount), "--slot", "0", "--weapon", weapon);
    return { mech, equip };
  }

  /** The weapon ids in slot 0 of each mount of `mech`, mount order. */
  async function mountWeapons(mech: string): Promise<unknown[]> {
    const mechs = expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.mechs as JsonRecord[];
    const m = mechs.find((x) => x.id === mech)!;
    expect(m).toBeDefined();
    expect(m.frameId).toBe(EVEREST);
    return m.mounts.map((mt: JsonRecord) => mt.slots[0].weaponId);
  }

  const a = await newEverest("Workhorse");
  expect(await mountWeapons(a.mech)).toEqual([null, null, null]);

  // 2. The Superheavy in the Heavy mount, Main(0) + Flex(1) empty to brace: accepted.
  expectOk(await a.equip(2, W_SUPER));
  expect(await mountWeapons(a.mech)).toEqual([null, null, W_SUPER]);

  // 3. Fill Main(0); Flex(1) is still free as the brace. Filling Flex(1) too is rejected.
  expectOk(await a.equip(0, W_MAIN));
  expect(await mountWeapons(a.mech)).toEqual([W_MAIN, null, W_SUPER]);
  expectRejected(await a.equip(1, W_AUX), BRACE_REASON);
  expect(await mountWeapons(a.mech)).toEqual([W_MAIN, null, W_SUPER]);

  // 4. A fresh mech with Main(0) + Flex(1) full first: the Superheavy itself is rejected.
  const b = await newEverest("Overloaded");
  expectOk(await b.equip(0, W_MAIN));
  expectOk(await b.equip(1, W_AUX));
  expect(await mountWeapons(b.mech)).toEqual([W_MAIN, W_AUX, null]);
  expectRejected(await b.equip(2, W_SUPER), BRACE_REASON);
  expect(await mountWeapons(b.mech)).toEqual([W_MAIN, W_AUX, null]);
  // The first mech is untouched by the second's rejection.
  expect(await mountWeapons(a.mech)).toEqual([W_MAIN, null, W_SUPER]);
});
