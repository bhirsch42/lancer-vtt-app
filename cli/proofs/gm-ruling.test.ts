/**
 * The ad-hoc GM ruling over the `lvtt` command surface (`ad-hoc-gm-rulings` Phase 1.8, plus the
 * Phase 2 drains and budget grants). Ported from `cli/scripts/gm-ruling.sh`.
 *
 * The path a GM lives: grant a ruling mid-encounter (`encounter ruling`), the carrier's next attack
 * resolves WITH the granted accuracy, the ruling burns on that attempt, and undo puts it back WITH
 * ITS MECHANICS INTACT. The last clause is the one only a real undo through the authority proves: a
 * rebuild that drops the `ruling` spec leaves a chip that renders identically and does nothing
 * (`ad-hoc-gm-rulings` D6).
 *
 * Also proved: a reserved status name (exact and normalized) and an empty grant are rejected loudly;
 * the drained combinations (verb + consume-on-attack, bonus damage) are accepted; the one-shot
 * budget grants (`grant-action`, `grant-move`) are refused for a non-acting unit, land on the acting
 * one (a grant may exceed the printed maximum), and undo through `restore_budget`.
 *
 * Dice: the attack draws d20 3, then (the ruling grants +1 accuracy) one accuracy d6 of 6, then the
 * damage die 4. The render reads `d20 3 + 6 Accuracy die = 9 beats Evasion 8`: without the ruling's
 * accuracy die this attack misses, so the HIT outcome is itself the assertion.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "gm-ruling";
const RULING_STATUS = "GM Ruling: Called Shot";
const REASON = "great idea with the smoke";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [3, 6, 4, 3, 6, 4, 3, 6, 4] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

type Status = { name: string; ruling?: { reason?: string; accuracy?: number; consumeOnAttack?: boolean; stacks?: number } };

async function atkStatuses(): Promise<Status[]> {
  return (await state()).combatants.atk.statuses ?? [];
}

/** The `round N, actions A/B, move C/D` line of the human render. */
async function roundLine(): Promise<string | undefined> {
  const out = expectOk(await enc("show")).stdout;
  return out.split("\n").find((l) => l.startsWith("round"));
}

test("gm ruling: reserved/empty rejected, drains accepted, grant folds into the attack, burns, undo restores its mechanics; budget grants", async () => {
  const pilots: Record<string, string> = {};
  for (const who of ["atk", "tgt"]) {
    const p = expectOk(await gm("roster", "create-pilot", "--callsign", `${who}-cs`, "--name", `${who} pilot`, "--json")).json!;
    const m = expectOk(await gm("roster", "create-mech", "--pilot", p.pilotId, "--name", `${who}-mech`, "--json")).json!;
    expectOk(await gm("roster", "select-frame", "--pilot", p.pilotId, "--mech", m.mechId, "--frame", "mf_standard_pattern_i_everest"));
    pilots[who] = p.pilotId;
  }

  // 1. Deploy both and place them adjacent.
  expectOk(await enc("add", "--pilot", pilots.atk!, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilots.tgt!, "--mech", "0", "--name", "Target", "--combatant-id", "tgt"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "1,0"));

  // 2. A reserved status name is rejected, exactly and under the normalized (case/whitespace) match.
  for (const name of ["Impaired", "  impaired "]) {
    expectRejected(
      await enc("ruling", "--combatant", "atk", "--status", name, "--reason", "should not land", "--accuracy", "1"),
      "is a reserved status name",
    );
    expect(await atkStatuses()).toEqual([]);
  }

  // 3. An empty grant is rejected loudly; the two drained combinations are accepted.
  expectRejected(
    await enc("ruling", "--combatant", "atk", "--status", "GM Ruling: Empty", "--reason", "oops", "--damage-dice", "0d0"),
    "this grants nothing",
  );
  expect(await atkStatuses()).toEqual([]);
  expectOk(await enc("ruling", "--combatant", "atk", "--status", "GM Ruling: Ram Bonus", "--reason", "downhill", "--accuracy", "1", "--verb", "ram", "--consume-on-attack"));
  expectOk(await enc("ruling", "--combatant", "atk", "--status", "GM Ruling: Solid Hit", "--reason", "weak point", "--damage-dice", "1d6"));
  expect((await atkStatuses()).map((s) => s.name)).toEqual(["GM Ruling: Ram Bonus", "GM Ruling: Solid Hit"]);
  // Clear both so step 4's grant is the only ruling in play.
  expectOk(await enc("status", "remove", "--combatant", "atk", "--status", "GM Ruling: Ram Bonus"));
  expectOk(await enc("status", "remove", "--combatant", "atk", "--status", "GM Ruling: Solid Hit"));
  expect(await atkStatuses()).toEqual([]);

  // 3b. `--stack` raises a same-named ruling's count instead of replacing it; the remove drops the stack.
  for (let i = 0; i < 2; i++) {
    expectOk(await enc("ruling", "--combatant", "atk", "--status", "Rattled", "--reason", "that hit shook you", "--accuracy", "-1", "--consume-on-attack", "--stack"));
  }
  const rattled = await atkStatuses();
  expect(rattled.map((s) => s.name)).toEqual(["Rattled"]);
  expect(rattled[0]!.ruling?.stacks).toBe(2);
  expectOk(await enc("status", "remove", "--combatant", "atk", "--status", "Rattled"));
  expect(await atkStatuses()).toEqual([]);

  // 4. Grant: +1 accuracy on the next attack, with the reason riding the instance.
  expectOk(await enc("ruling", "--combatant", "atk", "--status", RULING_STATUS, "--reason", REASON, "--accuracy", "1", "--consume-on-attack"));
  const granted = await atkStatuses();
  expect(granted.map((s) => s.name)).toEqual([RULING_STATUS]);
  expect(granted[0]!.ruling?.reason).toBe(REASON);
  expect(granted[0]!.ruling?.accuracy).toBe(1);

  // 5. Attack. Decline the defender's Brace so the to-hit math stays on the dice stream's boundary.
  expectOk(await enc("activate-unit", "atk"));
  const tgtHpBefore = (await state()).combatants.tgt.current.hp;
  const atk = expectOk(await enc("attack", "atk", "tgt", "--choice", "brace:tgt=decline"));
  const lines = atk.stdout.split("\n");
  // The narration render is the claim here: the outcome, the accuracy-die clause, the provenance
  // row naming the ruling byte-identically, and the STATUS row saying it burned.
  expect(atk.stdout).toContain("HIT");
  expect((await state()).combatants.tgt.current.hp).toBe(tgtHpBefore - 4);
  expect(lines.some((l) => /^  TO HIT .*Accuracy die/.test(l))).toBe(true);
  expect(lines.some((l) => /^ +1 Accuracy net:  GM Ruling: Called Shot \+1$/.test(l))).toBe(true);
  // The negative half: the two-space residue of an eaten colon appears nowhere.
  expect(atk.stdout).not.toContain("Ruling  Called");
  expect(lines.some((l) => /^  STATUS .*loses GM Ruling: Called Shot/.test(l))).toBe(true);

  // 6. The ruling burned on the attempt.
  expect((await atkStatuses()).map((s) => s.name)).not.toContain(RULING_STATUS);

  // 7. Undo restores the ruling with its mechanics, not just its name.
  expectOk(await enc("undo"));
  const restored = (await atkStatuses()).find((s) => s.name === RULING_STATUS);
  expect(restored).toBeDefined();
  expect(restored!.ruling?.reason).toBe(REASON);
  expect(restored!.ruling?.accuracy).toBe(1);

  // 8. Budget grants aimed at a unit that is not taking the turn are refused, and the acting
  //    unit's budget is untouched. `atk` is still mid-turn (the undo refunded the attack's action).
  const budgetBefore = (await state()).activation.turn;
  expect(budgetBefore.phase).toBe("acting");
  expect(budgetBefore.actor).toBe("atk");
  expectRejected(await enc("grant-action", "--combatant", "tgt"), "is not the acting unit");
  expectRejected(await enc("grant-move", "--combatant", "tgt", "--cells", "4"), "is not the acting unit");
  expect((await state()).activation.turn).toEqual(budgetBefore);

  // 9. Both land on the acting unit, and a grant may exceed the printed maximum.
  expect(budgetBefore.budget.actions).toBe(2);
  expect(budgetBefore.budget.move).toBe(4);
  expectOk(await enc("grant-action", "--combatant", "atk"));
  expectOk(await enc("grant-move", "--combatant", "atk", "--cells", "4"));
  const granted2 = (await state()).activation.turn.budget;
  expect(granted2.actions).toBe(3);
  expect(granted2.move).toBe(8);
  expect(await roundLine()).toBe("round 1, actions 3/2, move 8/4");

  // 10. Both grants undo through restore_budget.
  expectOk(await enc("undo")); // grant-move
  expectOk(await enc("undo")); // grant-action
  expect((await state()).activation.turn).toEqual(budgetBefore);
  expect(await roundLine()).toBe("round 1, actions 2/2, move 4/4");
});
