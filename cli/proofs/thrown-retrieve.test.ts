/**
 * Thrown weapon landing over the `lvtt` command surface (`ll1-readiness` 3.1, Core p.105 Thrown: "a
 * thrown weapon comes to rest in an adjacent space to its target and must be retrieved as a free
 * action while adjacent to that weapon before it can be used again").
 *
 * An Everest with the Tactical Knife (Thrown 3) on its Flex mount throws it at a mech 3 spaces off.
 * The knife lands as an object on the space beside the target the throw arrives at; a second throw
 * is refused; Retrieve from 2 spaces away is refused; placed beside the knife, Retrieve clears it,
 * and the knife throws again.
 *
 * Dice: each throw's to-hit d20 1 (a miss, so no damage is rolled).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "thrown";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [1, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

async function combatants(): Promise<Record<string, { pos?: { x: number; y: number } }>> {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

test("thrown-retrieve: the knife lands beside the target, can't be thrown again until its owner retrieves it from beside it", async () => {
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Knife", "--name", "Jane Doe", "--json")).json!.pilotId as string;
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Edge", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "1", "--slot", "0", "--weapon", "mw_tactical_knife"));

  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId as string;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Target", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Atk", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Def", "--combatant-id", "def"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));

  expectOk(await enc("attack", "atk", "def", "--weapon", "mw_tactical_knife"));
  const knifeId = Object.keys(await combatants()).find((id) => id.startsWith("atk:thrown:"))!;
  expect(knifeId).toBeDefined();
  expect((await combatants())[knifeId]!.pos).toMatchObject({ x: 2, y: 0 });

  expectRejected(await enc("attack", "atk", "def", "--weapon", "mw_tactical_knife"), "lies downrange");
  expectRejected(await enc("activate", "atk", "tg_thrown#Retrieve", "--target", knifeId), "does not carry");

  expectOk(await enc("place", "--combatant", "atk", "--to", "1,0"));
  expectOk(await enc("activate", "atk", "tg_thrown#Retrieve", "--target", knifeId));
  expect((await combatants())[knifeId]).toBeUndefined();
  expectOk(await enc("attack", "atk", "def", "--weapon", "mw_tactical_knife"));
});
