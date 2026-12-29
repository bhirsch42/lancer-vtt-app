/**
 * The QUICK TECH MENU over the `lvtt` command surface (`projects/tech-action-menu.md` Phase 2,
 * Lancer Core p.67). Ported from `cli/scripts/quick-tech.sh`.
 *
 * `lvtt encounter quick-tech <actor> <option>` routes each of the four options through the
 * `quickTechIntent` router to that option's existing resolver: `scan` → act_scan (the foe's
 * disclosure goes to full, undoable), `lock_on` → act_lock_on, `bolster` → act_bolster, and
 * `invade` → a tech attack vs E-DEFENSE whose FRAGMENT SIGNAL choice lands Impaired + Slowed.
 * The per-option semantics have their own suites; this pins the menu wiring over the real ws path.
 *
 * An Invade fired without `--choice` must halt on the pending choice (exit 4, `needsDecision`)
 * rather than report a resolved no-op; the pre-answered retry then resolves normally.
 *
 * The Invade target is an opposing-side Hornet NPC, not a pilot mech: a same-side target trips
 * the willing-ally-Invade deferral wall before the FRAGMENT SIGNAL choice. Only Invade draws: one
 * to-hit d20 per attempt, 15 + grit 0 vs E-DEFENSE 6 is a hit. Everything runs as the GM.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "quick-tech";
const NPC_FIXTURE = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 15, 15] });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-quick-tech-packs-"));
  await cp(NPC_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

/** A level-0 Everest fielded as `combatantId`. */
async function fieldEverest(who: string, name: string): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", `${who}-cs`, "--name", `${who} pilot`, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${who}-mech`, "--json")).json!;
  expectOk(
    await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
  );
  expectOk(await gm("encounter", "add", "--pilot", pilot.pilotId, "--mech", "0", "--name", name, "--combatant-id", who, "--encounter", ENC));
}

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function combatant(id: string): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id];
}

async function statusNames(id: string): Promise<string[]> {
  const statuses: Array<string | { name: string }> = (await combatant(id)).statuses ?? [];
  return statuses.map((s) => (typeof s === "string" ? s : s.name));
}

test("quick tech: scan / lock on / bolster / invade each route through the menu to their resolver", async () => {
  // Deploy the caster, an ally, a foe, and the Hornet mark, all within the caster's Sensors 10.
  await fieldEverest("caster", "Caster");
  await fieldEverest("ally", "Ally");
  await fieldEverest("foe", "Foe");
  expectOk(await enc("add", "--npc", "hornet", "--tier", "1", "--packs", packs, "--name", "Mark", "--combatant-id", "mark"));
  expectOk(await enc("place", "--combatant", "caster", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "1,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "0,1"));
  expectOk(await enc("place", "--combatant", "mark", "--to", "1,1"));

  // 1. Scan reveals the foe in full; undo returns it to never-scanned, redo re-applies.
  const scan = expectOk(await enc("quick-tech", "caster", "scan", "--target", "foe", "--json")).json!;
  expect(scan.state.combatants.foe.disclosure).toBe("full");
  expectOk(await enc("undo"));
  expect((await combatant("foe")).disclosure).toBeUndefined();
  expectOk(await enc("redo"));
  expect((await combatant("foe")).disclosure).toBe("full");

  // 2. Lock On lands on the foe.
  expectOk(await enc("quick-tech", "caster", "lock_on", "--target", "foe"));
  expect(await statusNames("foe")).toContain("Lock On");

  // 3. Bolster lands on the ally.
  expectOk(await enc("quick-tech", "caster", "bolster", "--target", "ally"));
  expect(await statusNames("ally")).toContain("Bolster");

  // 4. An unanswered Invade halts on the FRAGMENT SIGNAL choice and applies nothing.
  const before = await combatant("mark");
  const halted = expectNeedsDecision(await enc("quick-tech", "caster", "invade", "--target", "mark", "--json"));
  expect(halted.json?.ok).toBe(false);
  expect(halted.json?.needsDecision).toBeDefined();
  const after = await combatant("mark");
  expect(after.current.heat).toBe(before.current.heat);
  expect(after.statuses).toEqual(before.statuses);

  // 5. The same shot with the choice pre-answered hits and lands Impaired + Slowed.
  expectOk(await enc("quick-tech", "caster", "invade", "--target", "mark", "--choice", "invade_option=fragment_signal"));
  const markStatuses = await statusNames("mark");
  expect(markStatuses).toContain("Impaired");
  expect(markStatuses).toContain("Slowed");
});

test("quick tech on a live turn: a second, different option is legal; the same option twice is refused (Core p.69)", async () => {
  // RAW Core p.69: "Unlike other quick actions, QUICK TECH can be taken more than once per turn;
  // however, a different option must be chosen every time." Scan then Lock On spends both Quick
  // actions; undo Lock On, then a repeat Scan is refused, and Lock On is free again.
  await fieldEverest("caster", "Caster");
  await fieldEverest("foe", "Foe");
  expectOk(await enc("place", "--combatant", "caster", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "0,1"));
  expectOk(await enc("activate-unit", "caster"));

  expectOk(await enc("quick-tech", "caster", "scan", "--target", "foe"));
  // The second, DIFFERENT option is legal and spends the second Quick action.
  expectOk(await enc("quick-tech", "caster", "lock_on", "--target", "foe"));
  const afterTwo = expectOk(await enc("show", "--json")).json!.state;
  expect(afterTwo.activation.turn.budget.actions).toBe(0);
  expect(await statusNames("foe")).toContain("Lock On");

  // Undo the Lock On: one Quick action back, and Scan is the only option taken. Repeating Scan is
  // the same option twice — refused, nothing spent.
  expectOk(await enc("undo"));
  expect((await combatant("foe")).statuses ?? []).not.toContainEqual(expect.objectContaining({ name: "Lock On" }));
  expectRejected(await enc("quick-tech", "caster", "scan", "--target", "foe"), "already used");
  const afterRepeat = expectOk(await enc("show", "--json")).json!.state;
  expect(afterRepeat.activation.turn.budget.actions).toBe(1);
  // The undo took the per-option Lock On slot back with the spend: Lock On is legal again.
  expectOk(await enc("quick-tech", "caster", "lock_on", "--target", "foe"));
  expect(await statusNames("foe")).toContain("Lock On");
});

test("prepare a readied Invade counts its own Quick Tech option, not the collapsed quick_tech slot (Core p.69)", async () => {
  // A Scan earlier this turn doesn't block Preparing an Invade (a different option). And a
  // Prepared-then-dropped Invade has used the Invade option: a live Invade is refused, Scan isn't.
  await fieldEverest("caster", "Caster");
  await fieldEverest("foe", "Foe");
  expectOk(await enc("place", "--combatant", "caster", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "0,1"));
  expectOk(await enc("activate-unit", "caster"));

  expectOk(await enc("quick-tech", "caster", "scan", "--target", "foe"));
  expectOk(await enc("prepare", "caster", "--readied", "quick_tech", "--weapon", "act_invade", "--trigger", "when foe moves, invade"));
  const armed = expectOk(await enc("show", "--json")).json!.state;
  expect(armed.activation.heldActions.caster?.readiedActionId).toBe("quick_tech");
  expect(armed.activation.turn.budget.actions).toBe(0);

  // Back to a fresh turn budget, then Prepare the Invade first and drop it.
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  expect(expectOk(await enc("show", "--json")).json!.state.activation.turn.budget.actions).toBe(2);
  expectOk(await enc("prepare", "caster", "--readied", "quick_tech", "--weapon", "act_invade", "--trigger", "when foe moves, invade"));
  expectOk(await enc("drop-prepare", "caster"));
  expectRejected(await enc("quick-tech", "caster", "invade", "--target", "foe", "--choice", "invade_option=fragment_signal"), "already used");
  expect(expectOk(await enc("show", "--json")).json!.state.activation.turn.budget.actions).toBe(1);
  expectOk(await enc("quick-tech", "caster", "scan", "--target", "foe"));
});
