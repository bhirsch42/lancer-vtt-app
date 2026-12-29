/**
 * Entry test — `npcf_regenerator_monstrosity` (Monstrosity, Trait), Core p.325.
 *
 * RAW, verified verbatim in `reference/lancer-core-book.txt` (the REGENERATOR block on the
 * Monstrosity spread, between the `[324]` and `[325]` page markers — NOT the identically-named
 * EXOTIC TEMPLATE feature printed two pages later, which is a separate entry with its own id):
 * "[rules text omitted]
 * ."
 *
 * The purchased v3 fixture agrees — `npcf_regenerator_monstrosity`, `origin: npcc_monstrosity`,
 * `type: "Trait"`, `base` UNSET (an OPTIONAL class feature, so every spawn below passes it in
 * `optionalFeatureIds`), no tags. Its `active_effects[0]` is INERT display data no engine code
 * reads (`pack-authoring.md`'s Trap 3); this overlay's clause is the only thing that heals.
 *
 * ── WHAT THIS ENTRY TEST HAS TO DISCRIMINATE, AND WHY ────────────────────────────────────────
 *
 * **1. It is a TURN-EDGE clause, so this entry test ADVANCES REAL TURNS.** `pack-authoring.md`'s
 * `npcf_blur_witch` lesson: an entry test that never ends a turn cannot observe a turn-edge defect at
 * all, and a red witness against such an entry test carries zero information. The REAL TURN CYCLE
 * arms below drive `refereeCommand`'s genuine `activate_unit` → `end_turn` chain and read the HP
 * out of the resulting state, with the production hook ordering — not `resolveLifecycleTrigger`
 * in isolation, which the arms above them do only to pin step shapes.
 *
 * **2. The magnitude is a LIVE `maxHp` read, not a tier literal.** The clause authors
 * `{ stat: "maxHp", who: "self", mult: 0.25 }` (the `pg_patch` half-max-HP shape narrowed to a
 * quarter). The fixture's class stat block is `hp: [14, 16, 18]`, so a quarter is 3.5 / 4 / 4.5
 * and `resolveMagnitude`'s `Math.ceil` (Lancer's Golden Rule II, Core p.11) makes that **4 at
 * T1 and 5 at T3**. Both are pinned off two REAL spawns, precisely so a hardcoded `[3,4,4]` or
 * `[4,4,5]` tuple cannot pass either.
 *
 * **3. The energy-damage suppression is driven for real.** A `damage`-family clause matching
 * `{ dtype: "energy", dealt: true }` (`npc-gaps` 2.6) marks the Monstrosity Regenerator Suppressed
 * until the end of the round, and the heal is gated on the mark being absent. The arms below land
 * energy damage both ways the damage family reaches a carrier: an attack's settled-damage pass (a
 * real energy weapon through `resolve()`), and a non-attack emitter's bus fire (GM damage through
 * the real referee). Kinetic damage, and energy damage Armor soaks to 0, suppress nothing; the mark
 * clears at the end of the round, so the next round regenerates again.
 *
 * **3b. The clause REFUSES a dead or destroyed carrier, and that is red-witnessed.** The
 * shipped clause carries `condition: and(stat hp > 0, not has_status(self, "Destroyed"))`. With
 * that condition removed, exactly the schema arm and the three LIVENESS GATE arms go red.
 *
 * **4. Real carrier, not an injection.** `type: "Trait"`, so a real `spawnNpc`'d Monstrosity
 * carries the id in `base.npcFeatureEffectIds` and NOT in `base.equippedSystems`.
 * Both halves are asserted; `verifyEntryCarrier` returns `{ ok: true, kind: "npc_feature" }`.
 * No `pilotEffectIds: [<npc-feature-id>]` fixture appears anywhere in this file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type HpDeltaStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  refereeCommand,
  refereeGmDamage,
  resolve,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereeCommandCtx,
} from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { REGENERATOR_SUPPRESSED } from "./regenerator-monstrosity";

const ENTITY_ID = "npcf_regenerator_monstrosity";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL Monstrosity off the purchased v3 fixture — never a synthetic stand-in.
 * Regenerator is an OPTIONAL class feature (`base` unset in the fixture), so it only rides the
 * spawn when the GM picks it: that pick is `optionalFeatureIds`, and it is what makes this a
 * real carrier rather than an injection.
 */
function spawnRealMonstrosity(combatantId: string, tier: 1 | 2 | 3 = 1): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cls, tier, compendium, optionalFeatureIds: [ENTITY_ID] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return r.value;
}

/** The same spawn, wounded down to `hp` — the state a regenerating creature is actually in. */
function woundedMonstrosity(combatantId: string, hp: number, tier: 1 | 2 | 3 = 1): Combatant {
  const m = spawnRealMonstrosity(combatantId, tier);
  return { ...m, current: { ...m.current, hp } };
}

/** Fire one lifecycle point for `m` and hand back the whole (possibly null) resolution. */
function fireAt(m: Combatant, point: "turn_start" | "turn_end", overlay: LoadedOverlay) {
  const state = arena(m);
  const fired = resolveLifecycleTrigger({ state, point, carriers: [m.id], input: diceInputSource(scriptedDiceSource([])), overlay });
  return { state, fired };
}

/** Every `hp_delta` step a lifecycle fire at `point` emits for `m`. */
function hpDeltasAt(m: Combatant, point: "turn_start" | "turn_end", overlay: LoadedOverlay): HpDeltaStep[] {
  const { fired } = fireAt(m, point, overlay);
  if (!fired) return [];
  return fired.steps.filter((s): s is HpDeltaStep => s.op === "hp_delta");
}

describe("npcf_regenerator_monstrosity — a quarter of LIVE max HP back at its own turn end, unless it took energy damage this round", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a turn-END self heal of maxHp × 0.25 gated on liveness and no suppression, and an energy-damage clause that plants the suppression", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "end_turn",
          // THE LIVENESS GATE. Both halves, because `isAble`
          // (`packages/domain/src/encounter/activation.ts`) reads both: structure damage
          // overflows HP back to full, so a destroyed unit routinely sits at `hp > 0` and an
          // HP-only gate would miss it. `stat: "hp"` is a LIVE `current.hp` read.
          condition: {
            op: "and",
            preds: [
              { op: "stat", who: "self", stat: "hp", cmp: ">", value: 0 },
              { op: "not", pred: { op: "has_status", who: "self", status: "Destroyed" } },
              { op: "not", pred: { op: "has_status", who: "self", status: REGENERATOR_SUPPRESSED } },
            ],
          },
          effect: [{ op: "heal", target: "self", amount: { stat: "maxHp", who: "self", mult: 0.25 } }],
        },
        {
          kind: "triggered",
          on: "damage",
          match: { family: "damage", dtype: "energy", dealt: true },
          effect: [{ op: "add_status", status: REGENERATOR_SUPPRESSED, target: "self", until: { kind: "end_of_round" } }],
        },
      ],
    });
    // The magnitude is a LIVE stat read, never a baked tuple. If this ever becomes a
    // `{ tier: [...] }` or a bare number, the two tier arms below stop meaning anything.
    const heal = (shipped.effects[0] as { effect: { op: string; amount?: unknown }[] }).effect[0]!;
    expect(heal.amount).toEqual({ stat: "maxHp", who: "self", mult: 0.25 });
  });

  test("reachability convention: a REAL spawned Monstrosity carries the feature in base.npcFeatureEffectIds — the WRONG vector (equippedSystems) does NOT — and verifyEntryCarrier ACCEPTS it", () => {
    const m = spawnRealMonstrosity("mon");
    expect(m.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(m.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(m.base.pilotEffectIds ?? []).not.toContain(ENTITY_ID); // never a pilot-effect injection
    expect(verifyEntryCarrier({ state: arena(m), combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("fixture pin: the NUMBERS come from the purchased v3 stat block (hp 14/16/18), not from this file", () => {
    expect(spawnRealMonstrosity("mon", 1).base.maxHp).toBe(14);
    expect(spawnRealMonstrosity("mon", 2).base.maxHp).toBe(16);
    expect(spawnRealMonstrosity("mon", 3).base.maxHp).toBe(18);
  });

  test("turn_END heals the Monstrosity itself for ceil(maxHp / 4) — 4 at T1 (14/4 = 3.5, rounded UP per Golden Rule II)", () => {
    const { state, fired } = fireAt(woundedMonstrosity("mon", 2), "turn_end", overlay);
    if (!fired) throw new Error("expected turn_end to fire for a Monstrosity carrying Regenerator");
    const deltas = fired.steps.filter((s): s is HpDeltaStep => s.op === "hp_delta");
    expect(deltas.map((s) => [s.target, s.delta])).toEqual([["mon", 4]]);
    expect(unwrap(applyEncounter(state, fired.command)).state.combatants.mon!.current.hp).toBe(6);
  });

  test("THE MAGNITUDE DISCRIMINATOR: a T3 Monstrosity regains 5, not 4 — the amount tracks LIVE maxHp (18/4 = 4.5 → 5), so no tier literal can satisfy both this arm and the one above", () => {
    expect(hpDeltasAt(woundedMonstrosity("mon", 2, 3), "turn_end", overlay).map((s) => s.delta)).toEqual([5]);
  });

  test("THE EDGE DISCRIMINATOR: turn_START heals nothing — the trait fires at the END of the turn, not its start", () => {
    expect(hpDeltasAt(woundedMonstrosity("mon", 2), "turn_start", overlay)).toEqual([]);
  });

  test("the heal CLAMPS at max HP: one point below full regains exactly 1, not 4", () => {
    expect(hpDeltasAt(woundedMonstrosity("mon", 13), "turn_end", overlay).map((s) => s.delta)).toEqual([1]);
  });

  test("an UNDAMAGED Monstrosity produces no resolution at all (a zero-delta heal emits no step, and a zero-step lifecycle fire returns null)", () => {
    const { fired } = fireAt(spawnRealMonstrosity("mon"), "turn_end", overlay);
    expect(fired).toBeNull();
  });

  test("control: without the entry in the overlay, turn_end heals nothing (honest degrade — no free-floating engine regeneration)", () => {
    expect(hpDeltasAt(woundedMonstrosity("mon", 2), "turn_end", SEED_OVERLAY)).toEqual([]);
  });

  // ── THE REAL TURN CYCLE: through the REAL referee, with a turn actually ending ─────────────
  //
  // Everything above fires one lifecycle point in isolation. A turn-edge clause whose entry test
  // never ends a turn cannot observe a turn-edge defect at all (`pack-authoring.md`, the
  // `npcf_blur_witch` lesson), so these arms drive the production `activate_unit` → `end_turn`
  // chain with its real hook ordering and real `turnOrdinal` bookkeeping.

  const CTX: RefereeCommandCtx = { actorId: "gm", dice: scriptedDiceSource(Array(64).fill(3)), overlay };

  function drive(state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState {
    const plan = refereeCommand(state, command, CTX);
    if (plan.rejection) throw new Error(`referee rejected ${command.type}: ${plan.rejection.message}`);
    return plan.finalState;
  }

  /** A started encounter holding a wounded Monstrosity, a second one, and a PC whose turn is already spent. */
  function startedFight(): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    for (const c of [woundedMonstrosity("mon", 2), woundedMonstrosity("mon2", 2), combatant("pc1", { allegiance: "pc" })]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    return drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
  }

  const hpOf = (s: EncounterState, id: string) => s.combatants[id]!.current.hp;

  /**
   * Overwrite `mon`'s live HP mid-fight — the state a Monstrosity is in when a reaction, an
   * overwatch shot or burn drops it during the turn it is currently taking. A fixture write,
   * not a command, because the point under test is what the turn-END clause does with an
   * already-dead carrier, not how it got there.
   */
  function withHp(s: EncounterState, hp: number): EncounterState {
    const c = s.combatants["mon"]!;
    return { ...s, combatants: { ...s.combatants, mon: { ...c, current: { ...c.current, hp } } } };
  }

  test("REAL TURN CYCLE: the Monstrosity regains 4 when its OWN turn actually ENDS — and gains nothing merely by activating", () => {
    let s = startedFight();
    expect(hpOf(s, "mon")).toBe(2);

    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(2); // turn_start is not this trait's edge.

    // THE ARM. This is the only assertion in the file that can fail because the clause sits on
    // the wrong turn edge, is gathered off the wrong carrier vector, or never reaches the
    // production `driveEndTurn` hook chain at all.
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(6);
  });

  test("REAL TURN CYCLE: it is the carrier's OWN turn end, not any turn end — a second unit's whole turn heals the first Monstrosity not at all, and the next round regenerates again", () => {
    let s = startedFight();
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(6);

    // mon2 takes an entire turn: mon2 regenerates (its own edge), mon does NOT.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon2" });
    expect(hpOf(s, "mon")).toBe(6);
    expect(hpOf(s, "mon2")).toBe(6);

    // …and it is not one-shot: a full round later its own turn end regenerates it again.
    s = drive(s, { type: "end_round", actorId: "gm" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(10);
  });

  // ── THE SUPPRESSION: energy damage this round, by attack and by a non-attack emitter ─────────

  const ZAPPER: WeaponProfile = { id: "w_zapper", instanceId: "zapper", name: "Zapper", damage: { count: 0, sides: 0, bonus: 3, type: "energy" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };
  const CLUB: WeaponProfile = { ...ZAPPER, id: "w_club", instanceId: "club", name: "Club", damage: { count: 0, sides: 0, bonus: 3, type: "kinetic" } };

  /** `pc1`, armed with `weapon`, hits `mon` (at 8 HP) during `mon`'s own turn; the hit is applied. */
  function hitDuringItsTurn(weapon: WeaponProfile): EncounterState {
    let s = withHp(startedFight(), 8);
    const pc = s.combatants.pc1!;
    s = { ...s, combatants: { ...s.combatants, pc1: { ...pc, base: { ...pc.base, weapons: [weapon] }, pos: squareCell(2, 0) }, mon: { ...s.combatants.mon!, pos: squareCell(0, 0) } } };
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    const intent: RequestAttack = { type: "request_attack", attacker: "pc1", target: { kind: "unit", id: "mon" }, weapon: weapon.instanceId!, accuracy: 0 };
    const r = resolve({ state: s, intent, input: diceInputSource(scriptedDiceSource([18, 3, 3, 3])), actorId: "authority", effects: { interactive: false, overlay } });
    if (r.kind !== "resolved") throw new Error(`expected the hit to resolve, got ${r.kind}`);
    return unwrap(applyEncounter(s, r.command)).state;
  }

  /** GM damage of `amount` `damageType` to `mon` through the real referee, during `mon`'s own turn. */
  function gmDamageDuringItsTurn(amount: number, damageType: "energy" | "kinetic"): EncounterState {
    let s = startedFight();
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    const plan = refereeGmDamage(s, { type: "request_gm_damage", target: "mon", amount, damageType }, { actorId: "gm", dice: scriptedDiceSource(Array(16).fill(3)), overlay });
    if (plan.rejection) throw new Error(`GM damage rejected: ${plan.rejection.message}`);
    return plan.finalState;
  }

  const suppressed = (s: EncounterState) => s.combatants.mon!.statuses.some((st) => st.name === REGENERATOR_SUPPRESSED);

  test("an energy weapon's hit marks it Suppressed, and its own turn end then heals nothing", () => {
    let s = hitDuringItsTurn(ZAPPER);
    expect(hpOf(s, "mon")).toBe(6); // 8 − (3 energy − 1 Armor)
    expect(suppressed(s)).toBe(true);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(6);
  });

  test("control: a kinetic hit of the same size suppresses nothing, and the turn end heals 4", () => {
    let s = hitDuringItsTurn(CLUB);
    expect(hpOf(s, "mon")).toBe(6);
    expect(suppressed(s)).toBe(false);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(10);
  });

  test("GM energy damage (a non-attack emitter, the damage bus) marks it Suppressed and its turn end heals nothing; the mark clears at the end of the round and the next round regenerates", () => {
    let s = gmDamageDuringItsTurn(2, "energy"); // 2 − 1 Armor = 1 taken: 2 → 1 HP
    expect(hpOf(s, "mon")).toBe(1);
    expect(suppressed(s)).toBe(true);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(1);
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon2" });
    expect(suppressed(s)).toBe(true); // still this round
    s = drive(s, { type: "end_round", actorId: "gm" });
    expect(suppressed(s)).toBe(false);
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(5);
  });

  test("energy damage Armor soaks to 0 is not damage taken: no mark, and the turn end heals", () => {
    let s = gmDamageDuringItsTurn(1, "energy"); // 1 − 1 Armor = 0
    expect(hpOf(s, "mon")).toBe(2);
    expect(suppressed(s)).toBe(false);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(6);
  });

  test("control: GM kinetic damage suppresses nothing", () => {
    let s = gmDamageDuringItsTurn(2, "kinetic");
    expect(suppressed(s)).toBe(false);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(5);
  });

  // ── THE LIVENESS GATE: the clause must refuse a dead or destroyed carrier ──────────────────
  //
  // Red-witnessed (see this file's header): without the gate, the 0-HP Monstrosity comes back
  // at 4 HP through the real referee, and the `"Destroyed"` carrier heals to 10. `isAble` (`packages/domain/src/encounter/activation.ts`) reads
  // exactly the two facts the gate reads — `hp > 0` and no `"Destroyed"` — because structure
  // damage overflows HP back to full, so a destroyed unit routinely sits at `hp > 0` and an
  // HP-only gate would miss it. RAW Core p.282: a destroyed monster is a corpse.

  test("THE LIVENESS GATE, through the REAL TURN CYCLE: a Monstrosity reduced to 0 HP during its own turn stays at 0 through end_turn — the trait does not resurrect it", () => {
    let s = startedFight();
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    s = withHp(s, 0); // killed mid-turn — a reaction, an overwatch shot, burn.
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(hpOf(s, "mon")).toBe(0);
    // The gate is the carrier's OWN liveness, not a global mute: the OTHER Monstrosity's turn
    // end still regenerates it, so this arm cannot pass by the clause simply going dark.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon2" });
    expect(hpOf(s, "mon")).toBe(0);
    expect(hpOf(s, "mon2")).toBe(6);
  });

  test("THE LIVENESS GATE, the second half: a DESTROYED Monstrosity at hp 6 regains nothing at its own turn end — destruction is the `\"Destroyed\"` marker, which a damaged carrier can hold at hp > 0", () => {
    const destroyed = {
      ...woundedMonstrosity("mon", 6),
      statuses: [...woundedMonstrosity("mon", 6).statuses, { name: "Destroyed", expiry: { kind: "scene" as const } }],
    };
    expect(hpDeltasAt(destroyed, "turn_end", overlay)).toEqual([]);
    // Same carrier, same HP, marker lifted — it heals. The marker is the whole difference.
    expect(hpDeltasAt(woundedMonstrosity("mon", 6), "turn_end", overlay).map((s) => s.delta)).toEqual([4]);
  });

  test("THE LIVENESS GATE at the lifecycle tier: a 0-HP Monstrosity emits no resolution at all — no hp_delta, and therefore no advisory claiming a heal that did not happen", () => {
    expect(fireAt(woundedMonstrosity("mon", 0), "turn_end", overlay).fired).toBeNull();
    expect(hpDeltasAt(woundedMonstrosity("mon", 1), "turn_end", overlay).map((s) => s.delta)).toEqual([4]);
  });
});
