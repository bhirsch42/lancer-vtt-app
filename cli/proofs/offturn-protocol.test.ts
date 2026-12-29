/**
 * An off-turn Protocol activate is REFUSED over the `lvtt` surface, and the refusal leaves no undo
 * entry behind. Game night 2026-09-23: `activate <mech> everest_hyperspec_fuel_injector` (Power Up,
 * a Protocol) on another unit's turn printed `ok:true, events:[]` and exited 0, and the notes
 * suspected it pushed empty undo entries. The room had refused it; the CLI settled on the join
 * burst's `undo_state` before the refusal arrived (fixed in f78a3874), and the idle tier between
 * turns was still open to a Protocol (fixed in 7e922c53). RAW Core p.62: a Protocol is taken at the
 * start of your own turn.
 *
 * The real Everest over the shipped core-rulebook sidecar: refused between turns and on the NPC's
 * turn, state untouched, and the next `undo` pops the last real command (so the refusals pushed
 * nothing). At the start of the Everest's own turn the same activate lands Power Up.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "offturn-protocol";
const POWER_UP = "everest_hyperspec_fuel_injector";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function show(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!;
}

test("Power Up off-turn is refused with nothing applied and no undo entry; on the Everest's own turn it lands", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Bus", "--name", "Brin", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Little Red Bus", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Little Red Bus", "--combatant-id", "lrb"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Assault", "--combatant-id", "npc"));

  // 1. Between turns, once a unit has activated: Little Red Bus took its turn without Power Up.
  expectOk(await enc("activate-unit", "lrb"));
  expectOk(await enc("end-turn", "lrb"));
  const idle = await show();
  expect(idle.state.activation.turn).toEqual({ phase: "idle" });
  expectRejected(await enc("activate", "lrb", POWER_UP), "can only activate this Protocol at the start of its own turn — no turn is open");
  expect((await show()).state).toEqual(idle.state);

  // 2. On the Assault's turn.
  expectOk(await enc("activate-unit", "npc"));
  const onNpcTurn = await show();
  expectRejected(await enc("activate", "lrb", POWER_UP), "out of turn — it is npc's turn, not lrb's (Protocol)");
  const after = await show();
  expect(after.state).toEqual(onNpcTurn.state);
  expect(after.undoState).toEqual(onNpcTurn.undoState);

  // The undo stack holds no entry for either refusal: each undo pops a real command (the Assault's
  // activation, then Little Red Bus's end-turn). An empty entry would make an undo change nothing.
  expectOk(await enc("undo"));
  expect((await show()).state.activation.turn).toEqual({ phase: "idle" });
  expectOk(await enc("undo"));
  expect((await show()).state.activation.turn).toMatchObject({ phase: "acting", actor: "lrb" });
  expectOk(await enc("redo"));
  expectOk(await enc("redo"));
  expect((await show()).state.activation.turn).toMatchObject({ phase: "acting", actor: "npc" });

  // 3. The pair: at the start of Little Red Bus's next turn the same activate lands Power Up.
  expectOk(await enc("end-turn", "npc"));
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "lrb"));
  expectOk(await enc("activate", "lrb", POWER_UP));
  const statuses = ((await show()).state.combatants.lrb.statuses as { name: string }[]).map((s) => s.name);
  expect(statuses).toContain("Power Up");
});
