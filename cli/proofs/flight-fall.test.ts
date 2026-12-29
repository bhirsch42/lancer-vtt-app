/**
 * FLIGHT's two shipped FALL TRIGGERS over the `lvtt` command surface
 * (`projects/teleport-and-flight-lite.md` decision 13, `decisions/0027`, Lancer Core p.63 FLIGHT).
 * Ported from `cli/scripts/flight-fall.sh`.
 *
 * The 2D board has no altitude, so a fall is the `Flying` status being removed outright.
 *  - Trigger 1 (`end_turn`): a Flying unit that spent none of its move budget this turn lands.
 *    Moving at all keeps it aloft.
 *  - Trigger 2 (`apply_status`): landing a can't-move status (Immobilized, Stunned: the same bar
 *    `voluntaryMoveBar` enforces) on a Flying unit grounds it in the same command, so one undo
 *    reverts both. A status that doesn't bar movement (Impaired) never grounds.
 *
 *  - Trigger 3 (Core p.62): a Flying unit that takes structure damage or stress makes an AGILITY
 *    save (DC 10) or falls; Ace 1's +1 Accuracy while flying rides the save.
 *
 * Trigger 2 through an authored `add_status` effect is covered by `interpret.test.ts`.
 *
 * Everything runs as the GM (host key), as the script did. Only trigger 3 scripts dice.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "flf";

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

function statusNames(s: JsonRecord, combatantId: string): string[] {
  return s.combatants[combatantId].statuses.map((st: { name: string }) => st.name);
}

/** Field the shared level-0 Everest (Size 1, Speed 4) as `combatantId` at `pos`, with Flying. */
async function fieldFlyer(pilot: string, [name, combatantId, pos]: [string, string, string]): Promise<void> {
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", name, "--combatant-id", combatantId));
  expectOk(await enc("place", "--combatant", combatantId, "--to", pos));
  expectOk(await enc("status", "add", "--combatant", combatantId, "--status", "Flying"));
}

test("flight fall triggers: unmoved end_turn and can't-move statuses ground a flyer, undoably", async () => {
  await up();
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Icarus", "--name", "Jamie Wing", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "0"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Flyer", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1+2. Trigger 1: ending the turn without moving grounds f1; undo restores Flying and the
  // pre-end_turn activation; redo grounds it again.
  await fieldFlyer(pilot, ["Stationary", "f1", "0,0"]);
  expectOk(await enc("activate-unit", "f1"));
  const before1 = await state();
  expect(statusNames(before1, "f1")).toContain("Flying");
  expect(before1.activation.turn.budget.spent.move).toBe(0);

  expectOk(await enc("end-turn", "f1"));
  const after1 = await state();
  expect(statusNames(after1, "f1")).not.toContain("Flying");

  expectOk(await enc("undo"));
  const undo1 = await state();
  expect(statusNames(undo1, "f1")).toContain("Flying");
  expect(undo1.combatants.f1.statuses).toEqual(before1.combatants.f1.statuses);
  expect(undo1.activation).toEqual(before1.activation);

  expectOk(await enc("redo"));
  const redo1 = await state();
  expect(statusNames(redo1, "f1")).not.toContain("Flying");
  expect(redo1.activation).toEqual(after1.activation);

  // 3. Trigger 1, negative: f2 moves one space, then ends its turn still Flying.
  await fieldFlyer(pilot, ["Mover", "f2", "10,10"]);
  expectOk(await enc("activate-unit", "f2"));
  expectOk(await enc("move", "--combatant", "f2", "--to", "11,10"));
  expect((await state()).combatants.f2.pos).toEqual({ grid: "square", x: 11, y: 10 });
  expectOk(await enc("end-turn", "f2"));
  const after2 = await state();
  expect(after2.activation.activated).toContain("f2");
  expect(statusNames(after2, "f2")).toContain("Flying");

  // 4+5. Trigger 2: Immobilized grounds f3 in the same command; one undo reverts both, restoring
  // the original Flying instance; redo re-applies both.
  await fieldFlyer(pilot, ["Grounded-Immob", "f3", "14,2"]);
  const before3 = await state();
  expect(statusNames(before3, "f3")).toContain("Flying");

  expectOk(await enc("status", "add", "--combatant", "f3", "--status", "Immobilized"));
  const after3 = await state();
  expect(statusNames(after3, "f3")).not.toContain("Flying");
  expect(statusNames(after3, "f3")).toContain("Immobilized");

  expectOk(await enc("undo"));
  const undo3 = await state();
  expect(statusNames(undo3, "f3")).toContain("Flying");
  expect(statusNames(undo3, "f3")).not.toContain("Immobilized");
  expect(undo3.combatants.f3.statuses).toEqual(before3.combatants.f3.statuses);

  expectOk(await enc("redo"));
  const redo3 = await state();
  expect(statusNames(redo3, "f3")).not.toContain("Flying");
  expect(statusNames(redo3, "f3")).toContain("Immobilized");

  // 6. Trigger 2 with Stunned grounds f4 the same way.
  await fieldFlyer(pilot, ["Grounded-Stun", "f4", "2,14"]);
  expectOk(await enc("status", "add", "--combatant", "f4", "--status", "Stunned"));
  const after4 = await state();
  expect(statusNames(after4, "f4")).not.toContain("Flying");
  expect(statusNames(after4, "f4")).toContain("Stunned");

  // 7. Trigger 2, negative: Impaired doesn't bar movement, so f5 stays Flying.
  await fieldFlyer(pilot, ["Still-Flying", "f5", "14,14"]);
  expectOk(await enc("status", "add", "--combatant", "f5", "--status", "Impaired"));
  const after5 = await state();
  expect(statusNames(after5, "f5")).toContain("Flying");
  expect(statusNames(after5, "f5")).toContain("Impaired");
});

test("flight fall trigger 3: structure damage forces an AGILITY save; a pass stays up, a fail lands, Ace adds +1 Accuracy", async () => {
  // Each hit takes one structure point: the table's d6 is 5 (Glancing Blow), then the save's d20;
  // Ace's save also draws its Accuracy d6.
  await up({ coreRulebookSidecar: true, dice: [5, 10, 5, 9, 5, 9, 3] });
  const plain = expectOk(await gm("roster", "create-pilot", "--callsign", "Icarus", "--name", "Jamie Wing", "--json")).json!.pilotId;
  const ace = expectOk(await gm("roster", "create-pilot", "--callsign", "Beakman", "--name", "Ace Pilot", "--json")).json!.pilotId;
  for (const pilot of [plain, ace]) {
    expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "0"));
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Flyer", "--json")).json!.mechId;
    expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  }
  expectOk(await gm("roster", "set-talent", "--pilot", ace, "--talent", "t_ace", "--rank", "1"));

  await fieldFlyer(plain, ["Steady", "s1", "0,0"]);
  await fieldFlyer(plain, ["Wobbly", "s2", "4,0"]);
  await fieldFlyer(ace, ["Ace", "s3", "8,0"]);

  /** Deal exactly the unit's HP, so it takes one structure point, and return its AGILITY save. */
  async function structureHit(id: string): Promise<JsonRecord> {
    const hp = (await state()).combatants[id].current.hp;
    const out = expectOk(await enc("damage", id, "--amount", String(hp), "--type", "kinetic", "--json")).json!;
    const saves = out.resolutionSteps.filter((st: JsonRecord) => st.op === "save" && st.against === "agility");
    expect(saves).toHaveLength(1);
    return saves[0];
  }

  // 1. A 10 meets DC 10: still Flying.
  expect(await structureHit("s1")).toMatchObject({ d20: 10, total: 10, dc: 10, result: "pass" });
  let s = await state();
  expect(s.combatants.s1.current.structure).toBe(3);
  expect(statusNames(s, "s1")).toContain("Flying");

  // 2. A 9 fails: grounded in the same command, and undo puts Flying back.
  expect(await structureHit("s2")).toMatchObject({ d20: 9, total: 9, result: "fail" });
  expect(statusNames(await state(), "s2")).not.toContain("Flying");
  expectOk(await enc("undo"));
  expect(statusNames(await state(), "s2")).toContain("Flying");
  expectOk(await enc("redo"));
  expect(statusNames(await state(), "s2")).not.toContain("Flying");

  // 3. Ace: the same 9 plus a 3 on the Accuracy die passes, and the save names Ace's +1.
  const aceSave = await structureHit("s3");
  expect(aceSave).toMatchObject({ d20: 9, accuracy: 3, accuracyContributions: [{ name: "t_ace:1", value: 1 }], total: 12, result: "pass" });
  s = await state();
  expect(statusNames(s, "s3")).toContain("Flying");
});
