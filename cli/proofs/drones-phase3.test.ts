/**
 * DRONES AND MINES Phase 3 (D7/D8, Core p.106): economy-gated deploy, detection, and disarm over
 * the `lvtt` command surface. Ported from `cli/scripts/drones-phase3.sh`.
 *
 *  1. Deploying costs a Quick action: a drone deploy (budget 2->1) and a mine deploy (1->0)
 *     succeed, a third is rejected on economy and spawns nothing. The drone's `controllerSlotId`
 *     and the mine's `mineProfile.deployedBy` come off the deploying combatant.
 *  2. Placement is hard-gated: an occupied cell, a non-adjacent cell, and (mine-only) a cell
 *     adjacent to another mine all reject. The same cell is legal for a drone.
 *  3. detect-mine reveals a hidden mine within Sensors on a passing SYSTEMS check.
 *  4. The oracle (D7): the same failing SYSTEMS roll broadcasts identical resolution steps to a
 *     player socket (Alice) whether or not a hidden mine is in range.
 *  5. disarm-mine removes the mine cleanly on a pass and detonates it on a fail, catching the
 *     adjacent disarmer.
 *
 * Dice: one d20 per SYSTEMS check, in call order: detect-pass(15), oracle-fail-A(3),
 * oracle-fail-B(3), disarm-pass(15), disarm-fail(3). Everest's SYSTEMS is 0, so 15 passes DC 10
 * and 3 fails. The mines are auto-hit (no --save-axis), so detonation draws no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { GAME_LOGIN_PATH, type GameLoginResponse } from "@lancer-vtt/shared";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt, type LvttResult } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "deploy";
const ENC_ORACLE_A = "oracle-a";
const ENC_ORACLE_B = "oracle-b";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 3, 3, 15, 3] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(encounterId: string, ...args: string[]): Promise<LvttResult> {
  return gm("encounter", ...args, "--encounter", encounterId);
}

async function state(encounterId: string = ENC): Promise<JsonRecord> {
  return expectOk(await enc(encounterId, "show", "--json")).json!.state;
}

/** A pilot with one Everest mech (SYSTEMS 0, SENSORS 10); returns the pilot id. */
async function mkmech(callsign: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return pilot.pilotId;
}

/** A `--json` rejection: exit 1 with `reason`, and the stdout record's `ok: false` + `category`. */
function expectRejectedAs(r: LvttResult, category: string, reason: string): void {
  expectRejected(r, reason);
  expect(r.json?.ok, `stdout: ${r.stdout}\nstderr: ${r.stderr}`).toBe(false);
  expect(r.json?.category).toBe(category);
}

/**
 * Alice on `/ws/encounter`, joined to one encounter. `resolution()` resolves with the steps of
 * the first `encounter_change` carrying a resolution after her welcome.
 */
async function aliceListener(token: string, encounterId: string): Promise<{ resolution: Promise<unknown>; close: () => void }> {
  const ws = new WebSocket(`${world.server}/ws/encounter`);
  let welcomed!: () => void;
  const welcome = new Promise<void>((r) => (welcomed = r));
  const resolution = new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`alice: timed out waiting for encounter_change on ${encounterId}`)), 8000);
    let isWelcomed = false;
    ws.onopen = () => ws.send(JSON.stringify({ type: "encounter_join", encounterId, token }));
    ws.onerror = () => reject(new Error(`alice: ws error on ${encounterId}`));
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === "encounter_welcome") {
        isWelcomed = true;
        welcomed();
        return;
      }
      if (isWelcomed && m.type === "encounter_change" && m.resolution) {
        clearTimeout(timer);
        resolve(m.resolution.steps);
      }
    };
  });
  await Promise.race([welcome, resolution]);
  return { resolution, close: () => ws.close() };
}

test("drones phase 3: economy-gated deploy, gated placement, detect, the oracle, disarm", async () => {
  const deployer = await mkmech("Deployer");
  const blocker = await mkmech("Blocker");
  const searcher = await mkmech("Searcher");
  const disarmer = await mkmech("Disarmer");

  // Alice: a non-owner, non-GM witness for the oracle proof.
  expectOk(await gm("game", "define-slot", "--name", "Alice", "--slot-id", "alice"));
  const loginRes = await fetch(`${world.server.replace(/^ws/, "http")}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId: "alice" }),
  });
  expect(loginRes.status).toBe(200);
  const { token: aliceToken } = (await loginRes.json()) as GameLoginResponse;

  // ── 1+2. Deploy economy + placement gates (the square grid is anchored at 0,0) ──
  expectOk(await enc(ENC, "add", "--pilot", deployer, "--mech", "0", "--name", "Deployer", "--combatant-id", "deployer"));
  expectOk(await enc(ENC, "add", "--pilot", blocker, "--mech", "0", "--name", "Blocker", "--combatant-id", "blocker"));
  expectOk(await enc(ENC, "place", "--combatant", "deployer", "--to", "8,8"));
  expectOk(await enc(ENC, "place", "--combatant", "blocker", "--to", "9,8"));
  expectOk(await enc(ENC, "activate-unit", "deployer"));
  const budgetBefore = (await state()).activation.turn.budget.actions;

  // Occupied cell (the blocker sits on 9,8).
  expectRejectedAs(await enc(ENC, "deploy-drone", "deployer", "--to", "9,8", "--combatant-id", "occupied-drone", "--json"), "illegal", "no free space");
  let s = await state();
  expect(s.combatants["occupied-drone"]).toBeUndefined();
  expect(s.activation.turn.budget.actions).toBe(budgetBefore);

  // A non-adjacent cell.
  expectRejectedAs(await enc(ENC, "deploy-drone", "deployer", "--to", "16,16", "--combatant-id", "far-drone", "--json"), "illegal", "must be an adjacent free space");
  s = await state();
  expect(s.combatants["far-drone"]).toBeUndefined();
  expect(s.activation.turn.budget.actions).toBe(budgetBefore);

  // Mine-only: 7,7 is adjacent to both the deployer (8,8) and an existing mine (8,7).
  expectOk(await enc(ENC, "add", "--mine", "Existing", "--radius", "1", "--damage", "5", "--damage-type", "kinetic", "--combatant-id", "existing-mine"));
  expectOk(await enc(ENC, "place", "--combatant", "existing-mine", "--to", "8,7"));
  expectRejectedAs(
    await enc(ENC, "deploy-mine", "deployer", "--to", "7,7", "--radius", "1", "--damage", "5", "--damage-type", "kinetic", "--combatant-id", "too-close-mine", "--json"),
    "illegal",
    "can't be placed adjacent to another mine",
  );
  s = await state();
  expect(s.combatants["too-close-mine"]).toBeUndefined();
  expect(s.activation.turn.budget.actions).toBe(budgetBefore);

  // The same cell is legal for a drone: the mine-adjacency rule is mine-only.
  const scout = expectOk(await enc(ENC, "deploy-drone", "deployer", "--to", "7,7", "--name", "Scout", "--combatant-id", "scout", "--json"));
  expect(scout.json!.ok).toBe(true);
  s = await state();
  expect(s.activation.turn.budget.actions).toBe(1);
  expect(s.combatants.scout.controllerSlotId).toBe(s.combatants.deployer.controllerSlotId);

  // A second deploy (mine) at 8,9: adjacent to the deployer, two cells from existing-mine.
  const claymore = expectOk(
    await enc(ENC, "deploy-mine", "deployer", "--to", "8,9", "--radius", "1", "--damage", "5", "--damage-type", "kinetic", "--name", "Claymore", "--combatant-id", "claymore", "--json"),
  );
  expect(claymore.json!.ok).toBe(true);
  s = await state();
  expect(s.combatants.claymore.mineProfile.deployedBy).toBe("deployer");
  expect(s.activation.turn.budget.actions).toBe(0);

  // A third deploy is over the 2-point action budget and spawns nothing.
  expectRejectedAs(await enc(ENC, "deploy-drone", "deployer", "--to", "9,9", "--combatant-id", "third-drone", "--json"), "economy", "over budget");
  s = await state();
  expect(s.combatants["third-drone"]).toBeUndefined();
  expect(s.activation.turn.budget.actions).toBe(0);

  // ── 3. detect-mine reveals a hidden mine within Sensors on a pass (d20=15) ──
  expectOk(await enc(ENC, "add", "--pilot", searcher, "--mech", "0", "--name", "Searcher", "--combatant-id", "searcher"));
  expectOk(await enc(ENC, "place", "--combatant", "searcher", "--to", "12,8")); // within Sensors 10 of claymore (8,9)
  expect((await state()).combatants.claymore.concealed).toBe(true);
  expectOk(await enc(ENC, "end-turn", "deployer"));
  expectOk(await enc(ENC, "activate-unit", "searcher"));
  const detect = expectOk(await enc(ENC, "detect-mine", "searcher", "--json")).json!;
  expect(detect.passed).toBe(true);
  expect((await state()).combatants.claymore.concealed).toBe(false);

  // ── 4. The oracle: a failing sweep (d20=3) looks the same to Alice, mine or no mine ──
  // Same combatant id and name in both encounters, so only the mine's presence varies.
  async function failingSweepAsAliceSees(encounterId: string, withMine: boolean): Promise<unknown> {
    expectOk(await enc(encounterId, "add", "--pilot", searcher, "--mech", "0", "--name", "Searcher", "--combatant-id", "searcher"));
    expectOk(await enc(encounterId, "place", "--combatant", "searcher", "--to", "0,0"));
    if (withMine) {
      expectOk(await enc(encounterId, "add", "--mine", "Hidden", "--radius", "1", "--damage", "5", "--damage-type", "kinetic", "--combatant-id", "hidden-mine"));
      expectOk(await enc(encounterId, "place", "--combatant", "hidden-mine", "--to", "1,0"));
    }
    expectOk(await enc(encounterId, "activate-unit", "searcher"));
    const alice = await aliceListener(aliceToken, encounterId);
    try {
      expectOk(await enc(encounterId, "detect-mine", "searcher"));
      return await alice.resolution;
    } finally {
      alice.close();
    }
  }
  const stepsA = await failingSweepAsAliceSees(ENC_ORACLE_A, true);
  const stepsB = await failingSweepAsAliceSees(ENC_ORACLE_B, false);
  // Both sweeps really failed (d20=3 vs DC 10), so the equality below compares failures.
  expect(stepsA).toEqual([expect.objectContaining({ op: "save", actor: "searcher", against: "systems", d20: 3, result: "fail" })]);
  expect(JSON.stringify(stepsA)).toBe(JSON.stringify(stepsB));

  // ── 5. disarm-mine: a pass removes cleanly, a fail detonates on the disarmer ──
  expectOk(await enc(ENC, "add", "--pilot", disarmer, "--mech", "0", "--name", "Disarmer1", "--combatant-id", "disarmer1"));
  expectOk(await enc(ENC, "place", "--combatant", "disarmer1", "--to", "7,9")); // adjacent to claymore (8,9)
  const disarmer1HpBefore = (await state()).combatants.disarmer1.current.hp;
  expectOk(await enc(ENC, "end-turn", "searcher"));
  expectOk(await enc(ENC, "activate-unit", "disarmer1"));
  const pass = expectOk(await enc(ENC, "disarm-mine", "disarmer1", "claymore", "--json")).json!;
  expect(pass.passed).toBe(true);
  s = await state();
  expect(s.combatants.claymore).toBeUndefined();
  expect(s.combatants.disarmer1.current.hp).toBe(disarmer1HpBefore);

  expectOk(await enc(ENC, "add", "--pilot", disarmer, "--mech", "0", "--name", "Disarmer2", "--combatant-id", "disarmer2"));
  expectOk(await enc(ENC, "place", "--combatant", "disarmer2", "--to", "6,0"));
  expectOk(await enc(ENC, "add", "--mine", "Booby Trap", "--radius", "2", "--damage", "6", "--damage-type", "kinetic", "--combatant-id", "boobytrap"));
  expectOk(await enc(ENC, "place", "--combatant", "boobytrap", "--to", "5,0")); // adjacent to disarmer2, far from everything else
  const disarmer2HpBefore = (await state()).combatants.disarmer2.current.hp;
  expectOk(await enc(ENC, "end-turn", "disarmer1"));
  expectOk(await enc(ENC, "activate-unit", "disarmer2"));
  const fail = expectOk(await enc(ENC, "disarm-mine", "disarmer2", "boobytrap", "--json")).json!;
  expect(fail.passed).toBe(false);
  s = await state();
  expect(s.combatants.boobytrap).toBeUndefined();
  expect(s.combatants.disarmer2.current.hp).toBe(disarmer2HpBefore - 6); // 6 kinetic, 0 armor
});
