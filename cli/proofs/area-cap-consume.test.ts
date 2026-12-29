/**
 * AREA-ATTACK RESOURCE-CAP CONSUME (`area-attack-resource-cap-consume`, both phases). Ported from
 * `cli/scripts/area-cap-consume.sh`.
 *
 * `resolveAreaAttack` once kept only each sub-resolution's steps/warnings and dropped two fields:
 *   - `resourceCapConsumeSteps` (Phase 1): a 1/round rider's cap was gated but never spent, so it
 *     re-fired on every Blast. The fix (`decisions/0173`) spends at most once per (carrier, key)
 *     per fan-out: one Blast is one use of the ability (Core p.59).
 *   - `reactionSpentBy` (Phase 2): a defender who Braced against a Blast kept their reaction.
 *
 * The carrier is `ms_hunter_lock` (HORUS Pegasus LL1, +3 bonus damage, `consumeResourceOnApply
 * {key: "ms_hunter_lock", max: 1}`), loaded from the real core-rulebook sidecar. A multi-target
 * attack halves the +3 to +2 (Core p.67/p.78), so each salvo's HP delta shows whether it fired.
 *
 * One turn, one Barrage: salvo 1 (Mortar, Blast 1) catches t1 and t2, the rider fires on both and
 * the cap spends once (0 -> 1); salvo 2 (RPG, Blast 2) catches both again and the rider fires on
 * neither. Undo x2 restores HP and refunds the cap. Salvo 3 re-fires the Mortar with t1 Bracing:
 * t1 takes less than t2 and its reaction is spent; undo refunds it.
 *
 * Nothing is pre-seeded: the counter starts absent and its only source is salvo 1's committed
 * spend (a hand-seeded counter would pass against the broken engine). The counter is read under
 * its namespaced key `consume_cap:ms_hunter_lock`; the bare key always reads empty.
 *
 * Every salvo pre-records both caught characters' brace answers, so this proves the replay path;
 * the prompt path is `area-brace`'s subject. Both targets are marked by GM status edit rather
 * than by activating the system (a Quick action would shut the Ordnance window the RPG needs).
 *
 * Dice (verbatim from the script; the scripted source does not rewind on undo). Area draw order:
 * base dice, crit-extension dice, then per caught target in id order its d20, any
 * accuracy/difficulty die, then its rider dice (Hunter Lock is flat and draws none).
 *   salvo 1 (Mortar, Inaccurate): base 2, crit-ext 2, t1 d20 15 + diff 1, t2 d20 15 + diff 1 -> 3 + 2 each
 *   salvo 2 (RPG):                base 2, crit-ext 2, t1 d20 15, t2 d20 15 -> 3 each
 *   salvo 3 (Mortar):             as salvo 1 -> t2 (declined) 5, t1 (Braced) 3: the Brace halves the
 *                                 weapon's 3 to 2 and the rider's 2 to 1 (ledger BC-014)
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "area-cap";
const CAP_KEY = "consume_cap:ms_hunter_lock";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    dice: [2, 2, 15, 1, 15, 1, 2, 2, 15, 15, 2, 2, 15, 1, 15, 1],
    coreRulebookSidecar: true,
  });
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

/** The HP of both targets, the attacker's cap counter (absent reads 0), and the reaction ledger. */
async function snapshot() {
  const s = await state();
  return {
    t1: s.combatants.t1.current.hp as number,
    t2: s.combatants.t2.current.hp as number,
    cap: (s.combatants.atk.current.resources?.[CAP_KEY] ?? 0) as number,
    t1Slot: s.activation.reactionSlot?.t1 as number | undefined,
    t1BraceUses: s.activation.reactionUses?.t1?.brace as number | undefined,
    t2Slot: s.activation.reactionSlot?.t2 as number | undefined,
    t1Braced: (s.combatants.t1.statuses ?? []).some((st: { name: string }) => st.name === "Braced"),
  };
}

test("area cap consume: a 1/round rider spends once per Blast and shuts off; a Blast Brace spends the reaction; undo refunds both", async () => {
  // Attacker: level 1, Pegasus LL1, the real Hunter Lock equipped on an Everest.
  const apilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Hunter", "--name", "Hunter Test Pilot", "--json")).json!.pilotId;
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", apilot, "--name", "Lockjaw", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", apilot, "--level", "1"));
  expectOk(await gm("roster", "set-license", "--pilot", apilot, "--license", "pegasus", "--rank", "1"));
  expectOk(await gm("roster", "select-frame", "--pilot", apilot, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", apilot, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--system", "ms_hunter_lock"));

  // Targets: a plain Everest pilot.
  const tpilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Bullseye", "--name", "Target Test Pilot", "--json")).json!.pilotId;
  const tmech = expectOk(await gm("roster", "create-mech", "--pilot", tpilot, "--name", "Standing Still", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", tpilot, "--mech", tmech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. atk@(0,0); t1@(5,5) aimed; t2@(6,5) inside both Blast 1 and Blast 2. The loadout has no
  // weapons, so the spliced Mortar is manual:0 and the RPG manual:1.
  expectOk(await enc("add", "--pilot", apilot, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk"));
  for (const t of ["t1", "t2"]) {
    expectOk(await enc("add", "--pilot", tpilot, "--mech", "0", "--name", `Target ${t.slice(1)}`, "--combatant-id", t));
  }
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_mortar"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_rocket_propelled_grenade"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "t1", "--to", "5,5"));
  expectOk(await enc("move", "--combatant", "t2", "--to", "6,5"));

  // 2. Mark both targets (GM state edit).
  for (const t of ["t1", "t2"]) {
    expectOk(await enc("status", "add", "--combatant", t, "--status", "Hunter Lock Mark", "--source", "atk", "--expiry", "scene"));
  }

  // 3. Nothing is seeded: the counter starts at 0.
  const s0 = await snapshot();
  const hp0 = s0.t1;
  expect(s0.cap).toBe(0);
  expect(s0.t2).toBe(hp0);

  // 4. Salvo 1: Mortar at t1, catching both. Rider fires on both (+3 halved to +2), cap 0 -> 1.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("barrage", "atk", "--weapon", "manual:0", "--mounts", "manual:0,manual:1", "--target", "t1", "--choice", "brace:t1=decline", "--choice", "brace:t2=decline"));
  const s1 = await snapshot();
  expect(hp0 - s1.t1).toBe(5);
  expect(hp0 - s1.t2).toBe(5);
  expect(s1.cap).toBe(1);

  // 5. Salvo 2: RPG, same turn. Cap reads 1/1, so weapon damage only and no overshoot to 2.
  expectOk(await enc("barrage", "atk", "--weapon", "manual:1", "--target", "t1", "--choice", "brace:t1=decline", "--choice", "brace:t2=decline"));
  const s2 = await snapshot();
  expect(s1.t1 - s2.t1).toBe(3);
  expect(s1.t2 - s2.t2).toBe(3);
  expect(s2.cap).toBe(1);

  // 6. Undo both salvos: HP restored, cap refunded with its batch.
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  const u = await snapshot();
  expect(u.t1).toBe(hp0);
  expect(u.t2).toBe(hp0);
  expect(u.cap).toBe(0);

  // 7. Phase 2: t1's reaction ledger is untouched before the shot (absent or 1 slot, 0 brace uses).
  expect([undefined, 1]).toContain(u.t1Slot);
  expect([undefined, 0]).toContain(u.t1BraceUses);
  expectOk(await enc("barrage", "atk", "--weapon", "manual:0", "--mounts", "manual:0,manual:1", "--target", "t1", "--choice", "brace:t1=brace", "--choice", "brace:t2=decline"));
  const b = await snapshot();
  // t2 declined: its reaction slot did not move.
  expect([undefined, 1]).toContain(b.t2Slot);
  // The 3-vs-5 is the measured pair: the braced defender took less than the declining one. The
  // Brace halves the rider too (Core p.73, "all damage ... from the triggering attack"; BC-014).
  expect(hp0 - b.t1).toBe(3);
  expect(hp0 - b.t2).toBe(5);
  expect(b.t1Slot).toBe(0);
  expect(b.t1BraceUses).toBe(1);
  expect(b.t1Braced).toBe(true);

  // 8. Undo the braced salvo: HP and the reaction refund with the batch.
  expectOk(await enc("undo"));
  const ur = await snapshot();
  expect(ur.t1).toBe(hp0);
  expect([undefined, 1]).toContain(ur.t1Slot);
  expect([undefined, 0]).toContain(ur.t1BraceUses);
});
