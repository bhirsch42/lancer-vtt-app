/**
 * The carrier-ownership wall over the `lvtt` command surface (`granted-action-carrier-ownership`).
 * Ported from `cli/scripts/carrier-ownership.sh`.
 *
 * `lvtt encounter activate <actor> <action>` takes the action id as a free-form positional, so a
 * typo or a copied id reaches the referee. `isActivateActionLegal` (rung in `refereeIntent.ts`)
 * must refuse an actor that does not carry the action: GRUNT is a mech whose pilot never took
 * Patch (pg_patch is pilot gear, carried only on foot, Core p.108), so its activate is rejected
 * as `illegal` with the named reason and its HP does not move.
 *
 * The paired positive control: DOC is deployed on foot and genuinely carries Patch
 * (`roster add-gear`), so the same rail heals it for ceil(0.5 * maxHp), capped at maxHp. That
 * rules out step 1 passing against a dead or misconfigured activate path.
 *
 * pg_patch is core-rulebook content, so the world is seeded with the shipped sidecar.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "carrier-ownership";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("carrier-ownership: a non-carrier's pg_patch activate is refused with no effect; a genuine carrier heals on the same rail", async () => {
  // DOC: an on-foot pilot who genuinely carries Patch.
  const doc = expectOk(await gm("roster", "create-pilot", "--callsign", "Doc", "--name", "Doc Holliday", "--json")).json!.pilotId;
  expectOk(await gm("roster", "add-gear", "--pilot", doc, "--gear", "pg_patch"));

  // GRUNT: a mech whose pilot's gear list is empty.
  const gruntPilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Grunt", "--name", "Grunt Iron", "--json")).json!.pilotId;
  const gruntMech = expectOk(await gm("roster", "create-mech", "--pilot", gruntPilot, "--name", "Ironclad", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", gruntPilot, "--mech", gruntMech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", doc, "--on-foot", "--name", "Doc (foot)", "--combatant-id", "doc"));
  expectOk(await enc("add", "--pilot", gruntPilot, "--mech", "0", "--name", "Grunt (mech)", "--combatant-id", "grunt"));

  // Wound both to 1 HP so a real heal is observable, and a forged one would be too.
  expectOk(await enc("set-hp", "--combatant", "doc", "--hp", "1"));
  expectOk(await enc("set-hp", "--combatant", "grunt", "--hp", "1"));
  const s0 = await state();
  const docMaxHp: number = s0.combatants.doc.base.maxHp;
  const docHpBefore: number = s0.combatants.doc.current.hp;
  const gruntHpBefore: number = s0.combatants.grunt.current.hp;
  expect(docHpBefore).toBe(1);
  expect(gruntHpBefore).toBe(1);

  // 1. The gate: GRUNT's bare-id activate is refused as illegal, with the carrier-ownership reason.
  // The raw output JSON-escapes the quotes, so the exact reason is checked on the typed record.
  const neg = expectRejected(await enc("activate", "grunt", "pg_patch", "--json"), "grunt does not carry");
  expect(neg.json, `expected a --json rejection payload on stdout:\n${neg.stdout}`).toBeDefined();
  expect(neg.json!.category).toBe("illegal");
  expect(neg.json!.reason).toContain('grunt does not carry "pg_patch"');
  // The rejection payload's own state shows GRUNT's HP unmoved...
  expect(neg.json!.state.combatants.grunt.current.hp).toBe(gruntHpBefore);
  // ...and so does a fresh read.
  expect((await state()).combatants.grunt.current.hp).toBe(gruntHpBefore);

  // 2. Positive control: DOC carries Patch and heals for ceil(0.5 * maxHp), capped at maxHp.
  expectOk(await enc("activate", "doc", "pg_patch"));
  const docHpAfter: number = (await state()).combatants.doc.current.hp;
  expect(docHpAfter).toBe(Math.min(docMaxHp, docHpBefore + Math.ceil(0.5 * docMaxHp)));
  expect(docHpAfter).toBeGreaterThan(docHpBefore);
});
