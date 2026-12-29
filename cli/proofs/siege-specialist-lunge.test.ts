/**
 * Declared-phase `move_self_toward_target {toward:"chosen"}` on the ATTACKER, driven by
 * `--react-toward` (granted-movement-allowances Phase 1.4). Ported from
 * `cli/scripts/siege-specialist-lunge.sh`.
 *
 * The subject is the real shipped Siege Specialist rank 2 (Impact) clause from the core-rulebook
 * sidecar, on a Heavy Machine Gun (Impact's Cannon loadout gate):
 *   - an unanswered attack halts BEFORE the to-hit roll with a spatial needs-decision for the
 *     attacker's own direction (`move_toward:atk`, who `atk`), and moves nothing;
 *   - `--react-toward 1,0` lands the 1-space lunge on exactly that cell, then the attack rolls
 *     through (2d20 inaccurate, both 1: a miss, so no damage roll);
 *   - one undo reverses the whole batch, lunge included.
 *
 * The target sits 5 spaces away, outside Impact's 1-space save radius, so its `for_each` draws
 * nothing. Dice: the answered attack's two to-hit d20s [1, 1]; the halt draws none.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "siege-lunge";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [1, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function pos(id: string): Promise<unknown> {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id].pos;
}

test("siege-specialist-lunge: declared-phase lunge halts for the attacker, lands on the answered cell, undoes with the batch", async () => {
  // Attacker: LL1 Everest pilot with Siege Specialist rank 2 and a Heavy Machine Gun in its Heavy mount.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Sieger", "--name", "Siege Test Pilot", "--json")).json!.pilotId;
  const mechJson = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Impact Test Mech", "--json")).json!;
  const mech = mechJson.mechId;
  const loadout = mechJson.loadoutId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "1"));
  expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", "t_siege_specialist", "--rank", "2"));
  expectOk(
    await gm("roster", "equip", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", "2", "--slot", "0", "--weapon", "mw_heavy_machine_gun"),
  );

  // Target: a bare Everest 5 spaces away.
  const pilot2 = expectOk(await gm("roster", "create-pilot", "--callsign", "Dummy", "--name", "Target Test Pilot", "--json")).json!.pilotId;
  const mech2 = expectOk(await gm("roster", "create-mech", "--pilot", pilot2, "--name", "Target Test Mech", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot2, "--mech", mech2, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot2, "--mech", "0", "--name", "Target", "--combatant-id", "def"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "def", "--to", "5,0"));
  const start = await pos("atk");
  expect(start).toEqual({ grid: "square", x: 0, y: 0 });

  // 1. Unanswered: halts (exit 4) for the ATTACKER's own direction, with no side effects.
  const halted = expectNeedsDecision(await enc("attack", "atk", "def", "--json")).json!;
  expect(halted.needsDecision.promptId).toBe("move_toward:atk");
  expect(halted.needsDecision.who).toBe("atk");
  expect(halted.needsDecision.answerKind).toBe("direction");
  expect(await pos("atk")).toEqual(start);

  // 2. Answered: the lunge lands on exactly the answered cell.
  expectOk(await enc("attack", "atk", "def", "--react-toward", "1,0", "--json"));
  expect(await pos("atk")).toEqual({ grid: "square", x: 1, y: 0 });

  // 3. One undo reverses the whole batch, the lunge included.
  expectOk(await enc("undo"));
  expect(await pos("atk")).toEqual(start);
});
