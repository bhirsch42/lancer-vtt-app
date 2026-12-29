/**
 * VALIANT AID over the `lvtt` command surface (third-party-reactions Phase 2, the Exemplar's
 * `t_exemplar:1`). Ported from `cli/scripts/valiant-aid.sh`.
 *
 * RAW: "Trigger: an ally within Sensor Range that you can see makes an attack [rules text omitted]
 *  result, even if it's worse." This drives
 * the miss-side outcome reactions (`decisions/0094` amendment) through the REAL
 * core-rulebook sidecar entry `"Exemplar's Mark"`, applied by name with `status add`.
 *
 * Two independent trios (Exemplar / Ally / "Enemy", all mechs) so the Exemplar's 1/round
 * reaction cap never needs resetting:
 *  - Trio A: a miss (d20 5 < evasion 8) rerolls into a hit (d20 12), 1d6 Shotgun damage = 5 lands,
 *    the named `valiant_aid` reaction is spent, and one undo reverses the damage and the spend
 *    while the earlier mark stays.
 *  - Trio B: a miss (d20 7) rerolls into a WORSE miss (d20 2). The reroll binds: no damage, the
 *    printed roll reads `d20 2`, and the reaction is still spent (spend-on-accept).
 *
 * The GM pre-records every prompt answer with `--choice`; prompt routing between separate
 * Exemplar/ally sockets is pinned at the resolver/registry tier.
 *
 * Dice: A to-hit 5, reroll 12, damage 5; B to-hit 7, reroll 2 (no damage die).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "valiant-aid";
const MARK = "Exemplar's Mark";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [5, 12, 5, 7, 2], coreRulebookSidecar: true });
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

function hasMark(s: any, who: string): boolean {
  return (s.combatants[who]?.statuses ?? []).some((x: { name: string }) => x.name === MARK);
}

/** Exemplar at (x,4), Ally at (x,0) with a Shotgun, "Enemy" (a pc-side mech; the label is narrative) at (x+4,0). */
async function makeTrio(suffix: string, x: number) {
  const mech = async (callsign: string, name: string, mechName: string) => {
    const p = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
    const m = expectOk(await gm("roster", "create-mech", "--pilot", p.pilotId, "--name", mechName, "--json")).json!;
    expectOk(await gm("roster", "select-frame", "--pilot", p.pilotId, "--mech", m.mechId, "--frame", "mf_standard_pattern_i_everest"));
    return { pilotId: p.pilotId as string, mechId: m.mechId as string, loadoutId: m.loadoutId as string };
  };
  const xp = await mech(`Exemplar${suffix}`, `Exemplar ${suffix}`, `Vanguard${suffix}`);
  const ap = await mech(`Ally${suffix}`, `Ally ${suffix}`, `Comrade${suffix}`);
  expectOk(await gm("roster", "equip", "--pilot", ap.pilotId, "--mech", ap.mechId, "--loadout", ap.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_shotgun"));
  const ep = await mech(`Foe${suffix}`, `Enemy ${suffix}`, `Raider${suffix}`);

  for (const [p, label] of [[xp, "Exemplar"], [ap, "Ally"], [ep, "Enemy"]] as const) {
    expectOk(await enc("add", "--pilot", p.pilotId, "--mech", "0", "--name", `${label}${suffix}`, "--combatant-id", `${label.toLowerCase()}${suffix}`));
  }
  expectOk(await enc("place", "--combatant", `exemplar${suffix}`, "--to", `${x},4`));
  expectOk(await enc("place", "--combatant", `ally${suffix}`, "--to", `${x},0`));
  expectOk(await enc("place", "--combatant", `enemy${suffix}`, "--to", `${x + 4},0`));
}

test("valiant aid: the reroll binds whether better (miss -> hit) or worse; the reaction spends on accept; undo reverses the batch", async () => {
  await makeTrio("A", 0);
  await makeTrio("B", 10);

  // 1. The real sidecar status, applied by name and sourced to each trio's Exemplar.
  expectOk(await enc("status", "add", "--combatant", "enemyA", "--status", MARK, "--source", "exemplarA"));
  expectOk(await enc("status", "add", "--combatant", "enemyB", "--status", MARK, "--source", "exemplarB"));
  const s0 = await state();
  expect(hasMark(s0, "enemyA")).toBe(true);
  expect(hasMark(s0, "enemyB")).toBe(true);
  const enemyAHp0: number = s0.combatants.enemyA.current.hp;
  const enemyBHp0: number = s0.combatants.enemyB.current.hp;

  // 2. Trio A: miss (5), Exemplar offers Valiant Aid, ally rerolls a 12 and hits for 5.
  expectOk(await enc("activate-unit", "allyA"));
  const attackA = expectOk(
    await enc(
      "attack", "allyA", "enemyA", "--weapon", "mw_shotgun",
      "--choice", "brace:enemyA=decline",
      "--choice", "enemyA#allyA#0:exemplarA=use",
      "--choice", "enemyA#allyA#reroll#0:allyA=use",
      "--json",
    ),
  ).json!;
  expect(attackA.hit).toBe(true);
  const s1 = await state();
  expect(s1.combatants.enemyA.current.hp).toBe(enemyAHp0 - 5);
  expect(s1.activation.reactionUses?.exemplarA?.valiant_aid).toBe(1);

  // 3. One undo restores HP and the reaction spend; the earlier mark stays.
  expectOk(await enc("undo"));
  const s2 = await state();
  expect(s2.combatants.enemyA.current.hp).toBe(enemyAHp0);
  expect(s2.activation.reactionUses?.exemplarA?.valiant_aid ?? 0).toBe(0);
  expect(hasMark(s2, "enemyA")).toBe(true);

  expectOk(await enc("end-turn", "allyA"));

  // 4. Trio B: miss (7), reroll a WORSE 2. The reroll binds: still a miss, no damage.
  expectOk(await enc("activate-unit", "allyB"));
  const attackB = expectOk(
    await enc(
      "attack", "allyB", "enemyB", "--weapon", "mw_shotgun",
      "--choice", "brace:enemyB=decline",
      "--choice", "enemyB#allyB#0:exemplarB=use",
      "--choice", "enemyB#allyB#reroll#0:allyB=use",
    ),
  );
  const s3 = await state();
  expect(s3.combatants.enemyB.current.hp).toBe(enemyBHp0);
  // No `--json` field carries the raw d20, so the printed TO HIT clause is the claim.
  expect(attackB.stdout).toMatch(/d20 2([^0-9]|$)/m);
  expect(s3.activation.reactionUses?.exemplarB?.valiant_aid).toBe(1);
});
