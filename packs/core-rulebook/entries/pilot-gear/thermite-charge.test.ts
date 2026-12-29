/**
 * Entry test — `pg_thermite_charge` (Thermite Charge, pilot gear — a remote-detonated Mine).
 *
 * **This entity's overlay entry now carries ONE authored `kind:"action"` clause** wrapping ONE
 * `deploy_mine` atom (`thermite-charge-deploy-path` Phase 2.2, 2026-08-06). It was previously
 * shipped deliberately EMPTY on the premise that "nothing evaluates an overlay entry keyed by a
 * pilot-gear id against mine resolution" — that premise was factually WRONG WHEN WRITTEN (the
 * counterexample, `pg_frag_grenades`, was already shipped and already resolving off a real
 * on-foot pilot). The full overturn record is in git at `4a83ea50`; see also
 * `projects/thermite-charge-deploy-path.md`'s "Reachability MEASURED 2026-08-06" section — not
 * re-derived here. This entry test carries three independent proofs:
 *
 *   1. **The shipped sidecar carries the authored clause.** Loads this pack's own exported
 *      sidecar file (`../../../sidecar/overlay/pg_thermite_charge.json`) through the schema gate
 *      (`parseOverlayEntry`) and asserts its shape — the artifact we ship carries the one
 *      `deploy_mine` clause, not silently reverted to empty or halted on a `demands` gap.
 *   2. **Clause-faithfulness — the SHIPPED clause, interpreted for real.** Runs the shipped
 *      clause's atom array through `interpretEffect` (`@lancer-vtt/rules`, the same interpreter
 *      `resolveActivate` calls) against a synthetic fixture, and asserts the minted mine's
 *      `mineProfile` carries the exact RAW numbers (burst 1, 3 Energy AP, "energy", "engineering"
 *      save axis, AP true, 10 Energy object damage, remote-only trigger) — proving the AUTHORED
 *      JSON produces the right engine behavior, not merely that hand-typed engine values (below)
 *      are correct in isolation.
 *   3. **The detonation behavior — pinned via a CONSTRUCTED `MineProfile`, deliberately OFF
 *      `@lancer-vtt/compendium`.** This pack's declared deps are exactly what the external
 *      `pack-core-rulebook` repo would carry — `@lancer-vtt/{cli,rules,domain,shared}` (see this
 *      pack's `package.json` + README) — and `@lancer-vtt/compendium` is NOT one of them,
 *      mirroring `pg_frag_grenades`' entry test, which documents the same exclusion. So rather than
 *      loading the real compendium and deriving the payload via `gearDeployableMineProfile`,
 *      this entry test builds the mine DIRECTLY via `spawnMine` (`@lancer-vtt/rules`) with thermite's
 *      explicit RAW stats hand-transcribed below, then runs `resolveMineDetonation` (`mine.ts`)
 *      against a real fixture arena: a failed-save character takes the FULL 3 Energy, Armor
 *      bypassed (AP); a passed-save character takes the halved 2, Armor still bypassed; an
 *      object auto-hits for the SEPARATE, larger 10 Energy, Armor also bypassed, no save rolled;
 *      a fourth combatant outside the Burst-1 radius is the control — entirely untouched. This
 *      is the SAME engine path `RequestDetonateMine`/`resolveDetonateMine`
 *      (`backend/src/encounterRoom.ts`) drives in play — `encounterRoom.test.ts`'s "thermite
 *      end-to-end" test proves the identical numbers through the full room/intent stack; this
 *      entry test re-proves them at the rules layer, colocated with the authored entry. The
 *      OTHER read — that a thermite mine correctly DERIVES this same payload off its OWN real
 *      `pg_thermite_charge` compendium gear data (`gearDeployableMineProfile`/
 *      `spawnMineFromGear`, `burstRadius` 1 as the RAW-prose fallback for the item's structured-
 *      `range` data gap) — is proven separately, in `packages/rules/src/encounter/spawn.test.ts`
 *      ("gearDeployableMineProfile / spawnMineFromGear" → "against the REAL pg_thermite_charge"),
 *      which DOES depend on `@lancer-vtt/compendium` (a `packages/` test, not a pack one). This
 *      entry test pins the detonation math; that one pins the data-extraction math; together they
 *      cover the same ground `pg_frag_grenades`' entry test covers with `SEED_OVERLAY` instead.
 *
 * Faithfulness (SRD `pg_thermite_charge`, Core p.34 pilot gear table / MINE tag Core p.106):
 * "Thermite Charge (Mine, Burst 1). This charge must be remotely detonated as a quick action.
 * Affected characters must succeed on an Engineering save or take 3 Energy AP. Thermal charges
 * automatically hit objects, dealing 10 Energy AP." The Quick-action remote-detonate affordance
 * itself (`RequestDetonateMine`) and its ownership gate (`checkMineDetonateLegality`) are proven
 * in `encounterRoom.test.ts`, not re-proven here — this entry test isolates the DATA + DAMAGE-
 * RESOLUTION half of the pipeline (the half an entry authors).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type HpDeltaStep,
  type SpawnObjectStep,
} from "@lancer-vtt/domain";
import {
  interpretEffect,
  parseOverlayEntry,
  resolveMineDetonation,
  scriptedDiceSource,
  spawnMine,
  type EffectContext,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** A placed Size-1 mech (no structure/stress track — the simple clamped-HP cascade branch). */
// `engineering` because thermite's authored `saveAxis` is `"engineering"` and that axis is now
// READ, not a label (`decisions/0163`).
function mech(id: string, pos: Cell, over: { armor?: number; engineering?: number; maxHp?: number } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: {
      maxHp: over.maxHp ?? 20,
      armor: over.armor ?? 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      engineering: over.engineering ?? 0,
      attackBonus: 0,
      allegiance: "pc",
    },
    current: { hp: over.maxHp ?? 20 },
    statuses: [],
  };
}

/** A placed Size-1 object (`destructible-objects` shape) — no save, always auto-hit. */
function object(id: string, pos: Cell, over: { armor?: number; maxHp?: number } = {}): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    pos,
    base: {
      maxHp: over.maxHp ?? 20,
      armor: over.armor ?? 0,
      evasion: 5,
      edef: 0,
      speed: 0,
      size: 1,
      allegiance: "npc",
    },
    current: { hp: over.maxHp ?? 20 },
    statuses: [],
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("pg_thermite_charge — one authored deploy_mine clause; RAW-correct end to end", () => {
  const shipped = loadEntry("pg_thermite_charge");

  test("the shipped entry schema-validates as ONE quick-action deploy_mine clause", () => {
    expect(shipped).toEqual({
      id: "pg_thermite_charge",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "deploy_mine",
              name: "Thermite Charge",
              burstRadius: 1,
              damage: 3,
              damageType: "energy",
              ap: true,
              objectDamage: 10,
              saveAxis: "engineering",
              trigger: "remote",
              groupId: "thermite_charge",
            },
          ],
        },
      ],
    });
  });

  test("clause-faithfulness: the SHIPPED clause, interpreted for real via interpretEffect, mints a mine with RAW-correct fields — not merely hand-typed engine values", () => {
    const clause = shipped.effects[0];
    if (!clause || clause.kind !== "action") throw new Error("expected pg_thermite_charge's shipped entry to carry one action clause");

    const deployer = mech("deployer", squareCell(0, 0)); // no save read at all here — the DC comes from `ctx.defaultSaveDc` below
    const state = arena([deployer]);
    const ctx: EffectContext = {
      state,
      actors: { self: "deployer" },
      dice: scriptedDiceSource([]),
      defaultSaveDc: 10,
      sites: [squareCell(1, 0)],
    };

    const r = interpretEffect(clause.effect, ctx);
    const spawnSteps = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawnSteps).toHaveLength(1);
    const mine = spawnSteps[0]!.combatant;
    expect(mine.mineProfile).toBeDefined();
    expect(mine.mineProfile?.burstRadius).toBe(1);
    expect(mine.mineProfile?.damage).toBe(3);
    expect(mine.mineProfile?.damageType).toBe("energy");
    expect(mine.mineProfile?.ap).toBe(true);
    expect(mine.mineProfile?.objectDamage).toBe(10);
    expect(mine.mineProfile?.saveAxis).toBe("engineering"); // the FULL word, not lancer-data's raw "eng" — see the entry module's doc comment
    expect(mine.mineProfile?.trigger).toBe("remote");
    // Unarmed + concealed at deploy (the deployer is mid-turn) — the same shape every deploy_mine
    // mine takes at spawn (HEX/Smoke precedent); arming happens later at the deployer's turn-end.
    expect(mine.mineProfile?.armed).toBe(false);
    expect(mine.concealed).toBe(true);
  });

  test("end-to-end: a thermite mine CONSTRUCTED from thermite's explicit RAW stats detonates for RAW-correct AP numbers — save halves, AP bypasses Armor, objects auto-hit for the separate larger value, out-of-burst is untouched", () => {
    // Hand-transcribed RAW stats (Core p.34/p.106 — see the header doc) — deliberately NOT
    // derived via `gearDeployableMineProfile`/the real compendium (this pack stays off
    // `@lancer-vtt/compendium`; that derivation is pinned separately in `spawn.test.ts`).
    const spawned = spawnMine({
      combatantId: "mine1",
      name: "Thermite Charge",
      burstRadius: 1,
      damage: 3,
      damageType: "energy",
      saveAxis: "engineering",
      saveDc: 10,
      ap: true,
      objectDamage: 10,
      deployedBy: "deployer",
    });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) return;
    const mine = { ...spawned.value, pos: squareCell(0, 0) };

    // Thermite's authored `saveAxis` is `"engineering"`, and since `decisions/0163` that axis
    // is READ — `resolveMineDetonation` resolves the defender's bonus through
    // `saveBonusFor(target, "engineering")` — so these fixtures carry ENGINEERING, not the
    // deleted flat `save`.
    //
    // charFail: engineering 0, 5 Armor. d20=1 (drawn FIRST — sorted combatant-id order puts
    // "charFail" before "charPass") + 0 = 1 < DC 10 → FAIL → full 3 Energy, Armor (5) bypassed.
    const charFail = mech("charFail", squareCell(1, 0), { armor: 5, engineering: 0 });
    // charPass: same Armor, but a high ENGINEERING. d20=1 (SECOND draw) + 20 = 21 >= DC 10 →
    // PASS → halved ceil(3/2)=2 Energy, Armor still bypassed (AP).
    const charPass = mech("charPass", squareCell(-1, 0), { armor: 5, engineering: 20 });
    // objFar: outside the Burst-1 radius (distance 5) — the control. No die drawn for it (out
    // of range, skipped before any roll), and it takes zero damage.
    const objFar = object("objFar", squareCell(5, 0), { armor: 5 });
    // objHit: an object WITHIN Burst 1 — always auto-hit (no save rolled), the SEPARATE larger
    // objectDamage (10), Armor (5) still bypassed (AP applies to the object hit too).
    const objHit = object("objHit", squareCell(0, 1), { armor: 5 });

    let state = arena([mine, charFail, charPass, objFar, objHit]);
    const dice = scriptedDiceSource([1, 1]); // both character saves roll a natural 1.

    const detonation = resolveMineDetonation({ state, mineId: "mine1", dice });
    state = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: detonation.steps, kind: "mine_detonation" })).state;

    expect(state.combatants.charFail!.current.hp).toBe(17); // 20 - 3 (AP: 5 Armor fully bypassed)
    expect(state.combatants.charPass!.current.hp).toBe(18); // 20 - 2 (halved on a pass, AP still bypasses Armor)
    expect(state.combatants.objHit!.current.hp).toBe(10); // 20 - 10 (the SEPARATE object value, AP bypasses Armor, no save)
    expect(state.combatants.objFar!.current.hp).toBe(20); // control: outside Burst 1 — untouched

    // The two character saves are both recorded, against Engineering, at the derived DC 10.
    const saveSteps = detonation.steps.filter((s) => s.op === "save");
    expect(saveSteps).toHaveLength(2);
    for (const s of saveSteps) {
      if (s.op !== "save") continue;
      expect(s.against).toBe("engineering");
      expect(s.dc).toBe(10);
    }

    // Both hp_delta steps land at exactly the expected magnitudes (armor-bypass proof, isolated
    // from the cascade's final-state read above).
    const deltas = detonation.steps.filter((s): s is HpDeltaStep => s.op === "hp_delta");
    const byTarget = Object.fromEntries(deltas.map((d) => [d.target, d.delta]));
    expect(byTarget.charFail).toBe(-3);
    expect(byTarget.charPass).toBe(-2);
    expect(byTarget.objHit).toBe(-10);
    expect(byTarget.objFar).toBeUndefined();
  });
});
