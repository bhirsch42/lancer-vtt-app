/**
 * Synthetic Muscle Netting over the `lvtt` command surface (`ll1-readiness` 2.6): "When you Grapple
 * or Ram opponents of the same Size or smaller, you count as at least one Size larger."
 *
 * A level-1 Everest with Blackbeard 1 equips the Netting and grapples a same-Size Everest: the carrier
 * holds a `Grapple Size Edge` claim on the defender, the defender is Immobilized, and on the
 * defender's own turn its same-Size contest is refused because it no longer counts as the same Size.
 *
 * Dice: the grapple's to-hit d20 18, and nothing else (a contest that wrongly ran would draw two).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "netting";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

type Status = { name: string; partner?: string };

async function statuses(id: string): Promise<Status[]> {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id].statuses ?? [];
}

test("synthetic-muscle-netting: the carrier's grapple of a same-Size mech holds it, and the defender can't contest", async () => {
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Grip", "--name", "Jane Doe", "--json")).json!.pilotId as string;
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Anchor", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "1"));
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "blackbeard", "--rank", "1"));
  expectOk(await gm("roster", "equip-system", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--system", "ms_synthetic_muscle_netting"));

  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Slip", "--name", "John Roe", "--json")).json!.pilotId as string;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Wriggler", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Atk", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Def", "--combatant-id", "def"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "1,0"));

  expectOk(await enc("attack", "atk", "def", "--weapon", "act_grapple"));
  expect(await statuses("atk")).toContainEqual(expect.objectContaining({ name: "Grapple Size Edge", partner: "def" }));
  expect(await statuses("def")).toContainEqual(expect.objectContaining({ name: "Immobilized", partner: "atk" }));

  expectOk(await enc("activate-unit", "def"));
  expectRejected(await enc("grapple-contest", "def"), "not the same Size");
  expect(await statuses("atk")).toContainEqual(expect.objectContaining({ name: "Grapple Size Edge", partner: "def" }));
});
