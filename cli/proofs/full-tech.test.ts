/**
 * Sequential, roll-as-you-assign FULL TECH over the `lvtt` command surface
 * (`tech-board-targeting` Phase 5, `decisions/0099`). Ported from `cli/scripts/full-tech.sh`.
 *
 * A Full Tech is a sequence of independently committed Quick Tech picks under ONE charged Full
 * action, held together by the shared mid-attack lock (`activation.turn.attack`, with
 * `action: "full_tech"`; `barrage.test.ts` proves the sibling consumer):
 *   - the opener resolves, charges the Full action and opens the lock;
 *   - mid-attack, the actor's own MOVE is exempt but an ACTION (Overcharge) is blocked (Core p.62);
 *   - the same option may be picked twice at different targets (Bolster+Bolster, Core p.71), and the
 *     continuation resolves without a second charge and auto-closes the lock;
 *   - undo walks the Full Tech back pick by pick (lock reopens, then the Full action refunds);
 *   - `end-attack` abandons after one pick, and that pick's effect stands;
 *   - an Invade with no pre-answered `--choice` halts (exit 4, `ok:false` + `needsDecision`) having
 *     applied nothing; the same pick pre-answered resolves FRAGMENT SIGNAL and opens the lock.
 *
 * The Invade mark is a Hornet NPC (different side, non-Biological): a same-side mech would hit the
 * willing-ally deferral wall and a Biological NPC is immune to Invade, both before the choice.
 *
 * Dice, verbatim from the script: Bolster is an activation (no roll); each Invade draws a to-hit
 * d20 (15 vs E-Defense, a hit), including the halted attempt.
 *
 * Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  NPC_PACK_FIXTURE,
  PROOF_TIMEOUT_MS,
  ProofWorld,
  expectNeedsDecision,
  expectOk,
  expectRejected,
  type JsonRecord,
  type Lvtt,
} from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "full-tech";
const ENC2 = "full-tech-invade";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The script copied the NPC pack into a temp dir passed as `--packs`; staging it in the world's
  // packs folder is the same pack on the CLI's default `--packs` path.
  world = await ProofWorld.up({ dice: [15, 15, 15, 15], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function room(id: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", id);
}

async function stateOf(id: string): Promise<JsonRecord> {
  return expectOk(await room(id)("show", "--json")).json!.state;
}

function statusNames(state: JsonRecord, id: string): string[] {
  return (state.combatants[id].statuses ?? []).map((s: { name: string }) => s.name);
}

function bolstered(state: JsonRecord, id: string): boolean {
  return statusNames(state, id).includes("Bolster");
}

test("full-tech: sequential picks under one Full action, the mid-attack lock, repeat-same-option, pick-by-pick undo, abandon, and the pending-Invade report", async () => {
  const enc = room(ENC);

  // Four level-0 Everests (Sensors 10): the caster, two Bolster targets, and a mark.
  const pilots: Record<string, string> = {};
  for (const who of ["caster", "ally1", "ally2", "mark"]) {
    const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", `${who}-cs`, "--name", `${who} pilot`, "--json")).json!.pilotId;
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `${who}-mech`, "--json")).json!.mechId;
    expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
    pilots[who] = pilot;
  }

  // 1. Deploy all four within the caster's Sensors range.
  expectOk(await enc("add", "--pilot", pilots.caster!, "--mech", "0", "--name", "Caster", "--combatant-id", "caster"));
  expectOk(await enc("add", "--pilot", pilots.ally1!, "--mech", "0", "--name", "Ally One", "--combatant-id", "ally1"));
  expectOk(await enc("add", "--pilot", pilots.ally2!, "--mech", "0", "--name", "Ally Two", "--combatant-id", "ally2"));
  expectOk(await enc("add", "--pilot", pilots.mark!, "--mech", "0", "--name", "Mark", "--combatant-id", "mark"));
  expectOk(await enc("place", "--combatant", "caster", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ally1", "--to", "4,0"));
  expectOk(await enc("place", "--combatant", "ally2", "--to", "0,4"));
  expectOk(await enc("place", "--combatant", "mark", "--to", "4,4"));

  // 2. Start the caster's turn so the budget and the lock are live.
  expectOk(await enc("activate-unit", "caster"));
  const fresh = await stateOf(ENC);
  expect(fresh.activation.turn.budget.actions).toBe(2);

  // 3. Pick 1 (opener): Bolster → ally1 charges the Full action and opens the full_tech lock.
  expectOk(await enc("full-tech", "caster", "--tech", "bolster:ally1"));
  const afterPick1 = await stateOf(ENC);
  expect(afterPick1.activation.turn.attack?.action).toBe("full_tech");
  expect(afterPick1.activation.turn.attack?.weapons).toEqual(["bolster"]);
  expect(afterPick1.activation.turn.budget.actions).toBe(0);
  expect(bolstered(afterPick1, "ally1")).toBe(true);

  // 4. Mid-attack: the actor's own MOVE is exempt; undo it.
  expectOk(await enc("move", "--combatant", "caster", "--to", "1,0"));
  expect((await stateOf(ENC)).combatants.caster.pos).toMatchObject({ x: 1, y: 0 });
  expectOk(await enc("undo"));
  expect((await stateOf(ENC)).combatants.caster.pos).toMatchObject({ x: 0, y: 0 });
  //    OVERCHARGE, an action, is blocked until the Full Tech closes (the script ran it `|| true`).
  const heatBefore = (await stateOf(ENC)).combatants.caster.current.heat;
  expectRejected(await enc("overcharge", "caster"), "must finish or end the attack before taking another action");
  const afterOvercharge = await stateOf(ENC);
  expect(afterOvercharge.combatants.caster.current.heat).toBe(heatBefore);
  expect(afterOvercharge.activation.turn.attack?.weapons).toEqual(["bolster"]);

  // 5. Pick 2 (continuation, repeat-same-option): Bolster → ally2. No second charge; auto-closes.
  expectOk(await enc("full-tech", "caster", "--tech", "bolster:ally2"));
  const afterPick2 = await stateOf(ENC);
  expect(bolstered(afterPick2, "ally1")).toBe(true);
  expect(bolstered(afterPick2, "ally2")).toBe(true);
  expect(afterPick2.activation.turn.attack ?? null).toBeNull();
  expect(afterPick2.activation.turn.budget.actions).toBe(0);

  // 6. Undo ×2: undo 1 reverses pick 2 alone (lock reopens at one fired pick)…
  expectOk(await enc("undo"));
  const undo1 = await stateOf(ENC);
  expect(undo1.activation.turn.attack?.weapons).toEqual(["bolster"]);
  expect(bolstered(undo1, "ally2")).toBe(false);
  expect(bolstered(undo1, "ally1")).toBe(true);
  //    …undo 2 reverses pick 1 and refunds the Full action.
  expectOk(await enc("undo"));
  const undo2 = await stateOf(ENC);
  expect(undo2.activation.turn.attack ?? null).toBeNull();
  for (const id of ["caster", "ally1", "ally2", "mark"]) expect(bolstered(undo2, id)).toBe(false);
  expect(undo2.activation.turn.budget.actions).toBe(2);

  // 7. Abandon after one: fire one pick, then end-attack. The lock closes; the pick's effect stands.
  expectOk(await enc("full-tech", "caster", "--tech", "bolster:ally1"));
  expectOk(await enc("end-attack", "caster"));
  const ended = await stateOf(ENC);
  expect(ended.activation.turn.attack ?? null).toBeNull();
  expect(bolstered(ended, "ally1")).toBe(true);
  expect(bolstered(ended, "ally2")).toBe(false);
  //    The lock is closed, so the actor may move again.
  expectOk(await enc("move", "--combatant", "caster", "--to", "1,0"));
  expect((await stateOf(ENC)).combatants.caster.pos).toMatchObject({ x: 1, y: 0 });

  // 8. Needs-decision: an Invade with no pre-answered --choice reports the pending FRAGMENT SIGNAL
  //    decision (ok:false + needsDecision), not a false "Full Tech complete".
  const enc2 = room(ENC2);
  expectOk(await enc2("add", "--pilot", pilots.caster!, "--mech", "0", "--name", "Caster2", "--combatant-id", "caster2"));
  expectOk(await enc2("add", "--npc", "hornet", "--tier", "1", "--name", "Mark2", "--combatant-id", "mark2"));
  expectOk(await enc2("place", "--combatant", "caster2", "--to", "0,0"));
  expectOk(await enc2("place", "--combatant", "mark2", "--to", "4,0"));
  expectOk(await enc2("activate-unit", "caster2"));
  const beforeInvade = await stateOf(ENC2);
  const mark2Heat0 = beforeInvade.combatants.mark2.current.heat;

  const prompt = expectNeedsDecision(await enc2("full-tech", "caster2", "--tech", "invade:mark2", "--json"));
  expect(prompt.json?.ok).toBe(false);
  expect(prompt.json?.needsDecision).toBeDefined();
  expect(prompt.json?.needsDecision.promptId).toBe("invade_option");
  const halted = await stateOf(ENC2);
  expect(halted.activation.turn.attack ?? null).toBeNull();
  expect(halted.combatants.mark2.current.heat).toBe(mark2Heat0);
  expect(statusNames(halted, "mark2")).not.toContain("Impaired");
  expect(halted.activation.turn.budget.actions).toBe(2);

  // 9. The same pick, pre-answered, resolves FRAGMENT SIGNAL and opens the lock as an opener.
  expectOk(await enc2("full-tech", "caster2", "--tech", "invade:mark2", "--choice", "invade_option=fragment_signal"));
  const retried = await stateOf(ENC2);
  expect(statusNames(retried, "mark2")).toContain("Impaired");
  expect(statusNames(retried, "mark2")).toContain("Slowed");
  expect(retried.activation.turn.attack?.action).toBe("full_tech");
  expect(retried.activation.turn.attack?.weapons).toEqual(["invade"]);
});

test("full-tech: an NPC's second pick must differ from its first (Core p.280); the refusal names it and changes nothing", async () => {
  const enc = room(ENC);
  const pilots: Record<string, string> = {};
  for (const who of ["one", "two"]) {
    const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", `${who}-cs`, "--name", `${who} pilot`, "--json")).json!.pilotId;
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `${who}-mech`, "--json")).json!.mechId;
    expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
    pilots[who] = pilot;
  }
  expectOk(await enc("add", "--npc", "hornet", "--tier", "1", "--name", "Hornet", "--combatant-id", "hornet"));
  expectOk(await enc("add", "--pilot", pilots.one!, "--mech", "0", "--name", "One", "--combatant-id", "one"));
  expectOk(await enc("add", "--pilot", pilots.two!, "--mech", "0", "--name", "Two", "--combatant-id", "two"));
  expectOk(await enc("place", "--combatant", "hornet", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "one", "--to", "3,0"));
  expectOk(await enc("place", "--combatant", "two", "--to", "0,3"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "hornet"));

  expectOk(await enc("full-tech", "hornet", "--tech", "lock_on:one"));
  expect(statusNames(await stateOf(ENC), "one")).toContain("Lock On");

  expectRejected(await enc("full-tech", "hornet", "--tech", "lock_on:two"), "full tech: Hornet already used Lock On this Full Tech, and an NPC's two Quick Techs must be different");
  const refused = await stateOf(ENC);
  expect(statusNames(refused, "two")).not.toContain("Lock On");
  expect(refused.activation.turn.attack?.weapons).toEqual(["lock_on"]);
});
