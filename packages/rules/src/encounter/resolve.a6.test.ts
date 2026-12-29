/**
 * Resolver-integration tests:
 *   - **Tech attacks vs E-DEFENSE** — `resolve` with `intent.tech` rolls the to-hit vs
 *     the target's E-DEFENSE (not Evasion), ignores cover, deals no weapon damage, and
 *     fires the INVADE on-hit menu (2 Heat + FRAGMENT SIGNAL → Impaired & Slowed) via the
 *     prompt transport — the composition of the roll + apply-a-status + the menu.
 *   - **`save_ends` durations** — {@link resolveSaveEnds} re-rolls a `save_ends` status at
 *     turn start, clearing on a pass and persisting on a fail (the proof of saves-as-
 *     resolution-command + `save_ends`, the deferred effects-engine descriptor).
 *   - **The full status catalog** — the standard Lancer conditions/statuses are seeded
 *     into the overlay (and fold/advise correctly).
 * Mech-vs-mech, the effects engine on (the seed overlay).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  hasStatus,
  type Combatant,
  type EncounterState,
  type SaveStep,
  type StatusExpiry,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, resolveActivate, diceInputSource, ResolveError, type Resolved } from "./resolve";
import { resolveSaveEnds, SAVE_ENDS_DC } from "./saves";
import { SEED_OVERLAY } from "./effects";

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type MechArgs = {
  id: string;
  over?: Partial<Combatant["base"]>;
  cur?: Partial<Combatant["current"]>;
  weapons?: WeaponProfile[];
  statuses?: Combatant["statuses"];
};
function mech(args: MechArgs): Combatant {
  const { id, over = {}, cur = {}, weapons = [KINETIC_2D6], statuses = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      weapons,
      allegiance: "pc",
      ...over,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...cur },
    statuses,
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const TECH = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  tech: true,
  weapon: "act_invade",
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

// ── tech attacks vs E-DEFENSE ──────────────────────────────────────────────────────

describe("A6 tech attack vs E-DEFENSE", () => {
  test("the to-hit records vs E-DEFENSE (not Evasion) — different evasion vs edef proves it", () => {
    // evasion 99 (would auto-miss) but edef 5 (a hit) — the tech path must read edef.
    const a = mech({ id: "A", over: { attackBonus: 3 } });
    const b = mech({ id: "B", over: { evasion: 99, edef: 5 } });
    // d20 = 4 → total 4 + 3 = 7 ≥ edef 5 → HIT (vs evasion 99 it would miss).
    const r = resolved(resolve({ state: arena(a, b), intent: TECH(), input: diceInputSource(scriptedDiceSource([4])), actorId: "A", effects: {} }));
    const toHit = r.steps.find((s) => s.op === "to_hit")!;
    expect(toHit.op === "to_hit" && toHit.vs).toBe("edef");
    expect(toHit.op === "to_hit" && toHit.defense).toBe(5);
    expect(toHit.op === "to_hit" && toHit.result).toBe("hit");
  });

  // Objects/deployables have no
  // E-DEFENSE — a tech attack must kind-reject the target with a clear error rather
  // than rolling against a faked/absent `edef`.
  test("a tech attack kind-rejects an object target (RAW: objects have no E-DEFENSE)", () => {
    const a = mech({ id: "A" });
    const wall: Combatant = {
      id: "B",
      kind: "object",
      name: "Wall",
      base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, maxStructure: undefined, maxStress: undefined, allegiance: "npc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    expect(() =>
      resolve({ state: arena(a, wall), intent: TECH(), input: diceInputSource(scriptedDiceSource([10])), actorId: "A", effects: {} }),
    ).toThrow(ResolveError);
  });

  // A drone IS a character (unlike an
  // object/deployable) — a tech attack must NOT kind-reject it, and rolls vs its edef.
  test("a tech attack does NOT kind-reject a drone target — it's a character (D2) and resolves vs its E-DEFENSE", () => {
    const a = mech({ id: "A" });
    const d: Combatant = {
      id: "B",
      kind: "drone",
      name: "Drone",
      base: { maxHp: 5, armor: 0, evasion: 10, edef: 8, speed: 0, size: 0.5, maxStructure: undefined, maxStress: undefined, allegiance: "npc" },
      current: { hp: 5, heat: 0 },
      statuses: [],
    };
    // d20 = 10 → total 10 ≥ edef 8 → HIT — proves the roll actually ran (not rejected).
    const r = resolved(
      resolve({ state: arena(a, d), intent: TECH(), input: diceInputSource(scriptedDiceSource([10])), actorId: "A", effects: {} }),
    );
    const toHit = r.steps.find((s) => s.op === "to_hit")!;
    expect(toHit.op === "to_hit" && toHit.vs).toBe("edef");
    expect(toHit.op === "to_hit" && toHit.defense).toBe(8);
    expect(toHit.op === "to_hit" && toHit.result).toBe("hit");
  });

  test("a NON-tech weapon attack against the SAME object target is unaffected (resolves vs Evasion as normal)", () => {
    const a = mech({ id: "A" });
    const wall: Combatant = {
      id: "B",
      kind: "object",
      name: "Wall",
      base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, maxStructure: undefined, maxStress: undefined, allegiance: "npc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const r = resolved(
      resolve({ state: arena(a, wall), intent: TECH({ tech: false, weapon: KINETIC_2D6.id }), input: diceInputSource(scriptedDiceSource([10, 6, 6])), actorId: "A", effects: {} }),
    );
    const toHit = r.steps.find((s) => s.op === "to_hit")!;
    expect(toHit.op === "to_hit" && toHit.vs).toBe("evasion");
    expect(toHit.op === "to_hit" && toHit.result).toBe("hit");
  });

  test("a tech attack deals NO weapon damage (no `damage` step) — its effects are the menu", () => {
    const a = mech({ id: "A" });
    const b = mech({ id: "B", over: { edef: 5 } });
    const r = resolved(resolve({ state: arena(a, b), intent: TECH(), input: diceInputSource(scriptedDiceSource([10, 6, 6])), actorId: "A", effects: {} }));
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
  });

  test("INVADE on a hit: 2 Heat + FRAGMENT SIGNAL → Impaired & Slowed (the menu default)", () => {
    const a = mech({ id: "A" });
    const b = mech({ id: "B", over: { edef: 5 } });
    // d20 = 10 → total 10 ≥ edef 5 → hit; no recorded choice → the interpreter takes
    // the first (only) menu option, FRAGMENT SIGNAL (non-interactive default).
    const r = resolved(resolve({ state: arena(a, b), intent: TECH(), input: diceInputSource(scriptedDiceSource([10])), actorId: "A", effects: {} }));
    // 2 Heat onto the target's heat track.
    const heat = r.steps.find((s) => s.op === "heat_delta");
    expect(heat).toMatchObject({ op: "heat_delta", target: "B", delta: 2 });
    // Impaired + Slowed status_add steps on the target.
    const adds = r.steps.filter((s) => s.op === "status_add").map((s) => (s as { status: string }).status);
    expect(adds).toContain("Impaired");
    expect(adds).toContain("Slowed");
    // Apply + replay: the target ends up Impaired & Slowed and +2 heat.
    const applied = applyResolved(arena(a, b), r.steps);
    expect(applied.combatants.B!.current.heat).toBe(2);
    expect(hasStatus(applied.combatants.B!.statuses, "Impaired")).toBe(true);
    expect(hasStatus(applied.combatants.B!.statuses, "Slowed")).toBe(true);
  });

  test("shutdown-bootup-selfdestruct decision 5: INVADE's FRAGMENT SIGNAL stamps `cause: \"tech\"` on both status_add steps", () => {
    const a = mech({ id: "A" });
    const b = mech({ id: "B", over: { edef: 5 } });
    const r = resolved(resolve({ state: arena(a, b), intent: TECH(), input: diceInputSource(scriptedDiceSource([10])), actorId: "A", effects: {} }));
    const adds = r.steps.filter((s) => s.op === "status_add") as Extract<typeof r.steps[number], { op: "status_add" }>[];
    expect(adds.length).toBe(2);
    for (const step of adds) expect(step.cause).toBe("tech");
    const applied = applyResolved(arena(a, b), r.steps);
    expect(applied.combatants.B!.statuses.find((s) => s.name === "Impaired")?.cause).toBe("tech");
    expect(applied.combatants.B!.statuses.find((s) => s.name === "Slowed")?.cause).toBe("tech");
  });

  test("shutdown-bootup-selfdestruct decision 5: LOCK ON (act_lock_on, a tech-activate) stamps `cause: \"tech\"`", () => {
    const a = mech({ id: "A" });
    const b = mech({ id: "B" });
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "act_lock_on", target: "B" };
    const r = resolved(resolveActivate({ state: arena(a, b), intent, input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: {} }));
    const add = r.steps.find((s) => s.op === "status_add");
    expect(add).toMatchObject({ status: "Lock On", cause: "tech" });
    const applied = applyResolved(arena(a, b), r.steps);
    expect(applied.combatants.B!.statuses.find((s) => s.name === "Lock On")?.cause).toBe("tech");
  });

  test("npc-turn-control decision #4: INVADE's 2 Heat lands as Energy damage on a heatless (Biological) target", () => {
    const a = mech({ id: "A" });
    // A Biological-signature target: no heat track at all, and armor 0 so the 2 heat
    // becomes 2 Energy damage in full.
    const b = mech({ id: "B", over: { edef: 5, armor: 0, maxHeat: undefined } });
    const r = resolved(resolve({ state: arena(a, b), intent: TECH(), input: diceInputSource(scriptedDiceSource([10])), actorId: "A", effects: {} }));
    // No heat_delta at all (there's no track to put it on) — a `damage` step instead.
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
    const damage = r.steps.find((s) => s.op === "damage");
    expect(damage).toMatchObject({ op: "damage", dtype: "energy", preMitigation: 2, final: 2 });
    // Impaired + Slowed still land (only the heat sub-effect changed shape).
    const adds = r.steps.filter((s) => s.op === "status_add").map((s) => (s as { status: string }).status);
    expect(adds).toContain("Impaired");
    expect(adds).toContain("Slowed");
    // Apply: the target takes 2 HP damage instead of 2 heat.
    const applied = applyResolved(arena(a, b), r.steps);
    expect(applied.combatants.B!.current.hp).toBe(18);
    expect(applied.combatants.B!.current.heat).toBe(0);
  });

  test("a tech MISS applies nothing (no heat, no status)", () => {
    const a = mech({ id: "A" });
    const b = mech({ id: "B", over: { edef: 20 } });
    const r = resolved(resolve({ state: arena(a, b), intent: TECH(), input: diceInputSource(scriptedDiceSource([1])), actorId: "A", effects: {} }));
    expect(r.steps.find((s) => s.op === "to_hit")!.op === "to_hit" && (r.steps[0] as { result: string }).result).toBe("miss");
    expect(r.steps.some((s) => s.op === "heat_delta" || s.op === "status_add")).toBe(false);
  });

  test("interactive INVADE prompts the invasion menu (the prompt transport)", () => {
    // A multi-option invade fixture: add a second option so the menu is a real choice.
    const overlay = {
      ...SEED_OVERLAY,
      act_invade: {
        id: "act_invade",
        effects: [
          {
            kind: "triggered" as const,
            on: "attack" as const,
            match: { family: "attack", hit: true } as const,
            effect: [
              {
                op: "choose" as const,
                prompt: "invade_option",
                options: [
                  { id: "fragment_signal", label: "Fragment Signal", effect: [{ op: "add_status" as const, status: "Impaired", until: { kind: "turn", edge: "end", who: "target" } as const, target: "target" as const }] },
                  { id: "data_scrub", label: "Data Scrub", effect: [{ op: "add_status" as const, status: "Slowed", until: { kind: "turn", edge: "end", who: "target" } as const, target: "target" as const }] },
                ],
              },
            ],
          },
        ],
      },
    };
    const a = mech({ id: "A" });
    const b = mech({ id: "B", over: { edef: 5 } });
    const r = resolve({ state: arena(a, b), intent: TECH(), input: diceInputSource(scriptedDiceSource([10])), actorId: "A", effects: { interactive: true, overlay } });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") return;
    expect(r.promptId).toBe("invade_option");
    expect(r.options.map((o) => o.id)).toEqual(["fragment_signal", "data_scrub"]);
  });
});

// ── save_ends durations ─────────────────────────────────────────────────────────────

describe("A6 save_ends durations (saves-as-resolution-command)", () => {
  const withStatus = (expiry: StatusExpiry) =>
    arena(mech({ id: "A" }), mech({ id: "B", over: { }, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Stunned", expiry, source: "A" }] }));

  test("re-save PASSES → the status ends (a save + status_remove step)", () => {
    // RE-DERIVED for `decisions/0163`. A BARE `save_ends` (no `stat` — a hand-authored or
    // pre-migration status that names no originating axis, D5) carries no HASE axis, so
    // `saveBonusFor` lands on the RAW `+0` floor (`:1090`) — the old `d20 1 + save 10 = 11`
    // is gone. An honest pass now needs the die to reach the DC on its own: d20 10 + 0 = 10
    // ≥ DC 10. Phase 3 landed the axis-carrying case (D4) below — this test stays the
    // axis-LESS control.
    const state = arena(mech({ id: "A" }), mech({ id: "B", cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Stunned", expiry: { kind: "save_ends" } }] }));
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([10]) })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save).toMatchObject({ op: "save", against: "save_ends", dc: SAVE_ENDS_DC, result: "pass" });
    const remove = r.steps.find((s) => s.op === "status_remove");
    expect(remove).toMatchObject({ op: "status_remove", target: "B", status: "Stunned" });
    const applied = applyResolved(state, r.steps);
    expect(hasStatus(applied.combatants.B!.statuses, "Stunned")).toBe(false);
  });

  test("re-save FAILS → the status persists (a save step, NO remove)", () => {
    const state = withStatus({ kind: "save_ends" }); // B save 0 → d20 1 + 0 = 1 < 10 → fail
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1]) })!;
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save).toMatchObject({ op: "save", result: "fail" });
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    const applied = applyResolved(state, r.steps);
    expect(hasStatus(applied.combatants.B!.statuses, "Stunned")).toBe(true);
  });

  // `decisions/0163` D4: a `save_ends` status carrying the causing `force_save`'s HASE axis
  // (`expiry.stat`) resolves the re-save's bonus through THAT axis, not the D5 `+0` fallback.
  test("a `save_ends` status carrying its causing axis rolls the REAL axis bonus, not the +0 fallback", () => {
    // B's HULL is 3. d20 7 + hull 3 = 10 >= DC 10 -> pass. The SAME die under the bare/
    // axis-less reading above (+0) would total 7 and FAIL — this is the discriminating case.
    const state = arena(
      mech({ id: "A" }),
      mech({ id: "B", over: { hull: 3 }, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Impaled", expiry: { kind: "save_ends", stat: "hull" } }] }),
    );
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([7]) })!;
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save).toMatchObject({ op: "save", against: "hull", d20: 7, bonus: 3, total: 10, dc: SAVE_ENDS_DC, result: "pass" });
    const remove = r.steps.find((s) => s.op === "status_remove");
    expect(remove).toMatchObject({ op: "status_remove", target: "B", status: "Impaled" });
  });

  test("the same axis-carrying `save_ends` FAILS on a die too low for even the real bonus to save", () => {
    const state = arena(
      mech({ id: "A" }),
      mech({ id: "B", over: { hull: 3 }, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Impaled", expiry: { kind: "save_ends", stat: "hull" } }] }),
    );
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1]) })!; // 1 + 3 = 4 < 10
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save).toMatchObject({ op: "save", against: "hull", bonus: 3, total: 4, result: "fail" });
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
  });

  // `decisions/0163` D6: once `save_ends` carries an axis, Stunned's HULL/AGI auto-fail
  // (RAW p.78) becomes live at the re-save, scoped per instance to that instance's own
  // `expiry.stat` — never a blanket "Stunned always auto-fails" reading.
  test("Stunned auto-fails a HULL save_ends — no die drawn (D6)", () => {
    // The scripted die (20) would trivially PASS if it were rolled — d20 of 0 in the
    // recorded step is what proves this took the skip-roll branch, not an unlucky roll.
    const state = arena(
      mech({ id: "A" }),
      mech({
        id: "B",
        over: { hull: 3 },
        cur: {},
        weapons: [KINETIC_2D6],
        statuses: [{ name: "Stunned", expiry: { kind: "save_ends", stat: "hull" }, source: "A" }],
      }),
    );
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([20]) })!;
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save).toMatchObject({
      op: "save",
      against: "hull",
      d20: 0,
      bonus: 3,
      total: 3,
      dc: SAVE_ENDS_DC,
      result: "fail",
      autoFailed: true,
    });
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    const applied = applyResolved(state, r.steps);
    expect(hasStatus(applied.combatants.B!.statuses, "Stunned")).toBe(true);
  });

  // The discriminating pair: the SAME Stunned carrier, a DIFFERENT axis. `:4281` scopes
  // the auto-fail to HULL and AGILITY only — SYSTEMS/ENGINEERING roll normally even while
  // Stunned.
  test("the SAME Stunned carrier rolls a SYSTEMS save_ends normally — auto-fail is scoped to HULL/AGILITY, not blanket (D6)", () => {
    const state = arena(
      mech({ id: "A" }),
      mech({
        id: "B",
        over: { systems: 2 },
        cur: {},
        weapons: [KINETIC_2D6],
        statuses: [{ name: "Stunned", expiry: { kind: "save_ends", stat: "systems" }, source: "A" }],
      }),
    );
    // 10 + 2 = 12 >= DC 10 -> pass. A real die was consulted (d20: 10), unlike the HULL case.
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([10]) })!;
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save).toMatchObject({ op: "save", against: "systems", d20: 10, bonus: 2, total: 12, dc: SAVE_ENDS_DC, result: "pass" });
    expect(save.autoFailed).toBeUndefined();
    const remove = r.steps.find((s) => s.op === "status_remove");
    expect(remove).toMatchObject({ op: "status_remove", target: "B", status: "Stunned" });
  });

  // The Bolster judgement call: an auto-fail draws no die and adds nothing, so it is not a
  // "use" of the boon — it must neither receive it nor consume it. The LATER real save in
  // the same turn-start batch still gets it.
  test("an auto-failed save_ends does NOT consume Bolster — a later real save_ends in the same batch still gets it", () => {
    const state = arena(
      mech({ id: "A" }),
      mech({
        id: "B",
        over: { hull: 3, systems: 0 },
        cur: {},
        weapons: [KINETIC_2D6],
        statuses: [
          { name: "Stunned", expiry: { kind: "save_ends", stat: "hull" }, source: "A" },
          { name: "Bolster", expiry: { kind: "turn", edge: "end", who: "target" } },
          { name: "Impaled", expiry: { kind: "save_ends", stat: "systems" }, source: "A" },
        ],
      }),
    );
    // The scripted stream is [20, 5, 1, 6]. If the HULL auto-fail drew a die, it would
    // consume the leading 20 and the SYSTEMS save would draw [5, 1, 6]. It doesn't: the
    // auto-fail draws NOTHING, so the SYSTEMS save is the one that draws d20=20 plus
    // Bolster's 2 accuracy d6 (5, 1 -> keeps the higher, 5): 20 + 0 (systems) + 5 = 25.
    // That the SYSTEMS save's own d20 reads 20 (the stream's first value), not 5, is
    // itself the proof that the auto-fail consumed zero draws from the shared stream.
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([20, 5, 1, 6]) })!;
    const [hullSave, systemsSave] = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(hullSave).toMatchObject({ against: "hull", d20: 0, result: "fail", autoFailed: true });
    expect(systemsSave).toMatchObject({ against: "systems", d20: 20, accuracy: 5, bonus: 0, total: 25, result: "pass" });
    expect(systemsSave?.accuracyContributions?.length).toBeGreaterThan(0);
    // Bolster is consumed exactly once — on the REAL save, not the auto-fail.
    const bolsterRemoves = r.steps.filter((s) => s.op === "status_remove" && s.status === "Bolster");
    expect(bolsterRemoves).toHaveLength(1);
    // The Stunned status is untouched (auto-fail never removes; it persists to re-roll
    // next turn), and Impaled clears (the real save passed).
    const removedStatuses = r.steps.filter((s) => s.op === "status_remove").map((s) => (s.op === "status_remove" ? s.status : undefined));
    expect(removedStatuses).toContain("Bolster");
    expect(removedStatuses).toContain("Impaled");
    expect(removedStatuses).not.toContain("Stunned");
  });

  test("a non-`save_ends` status is NOT re-rolled (null — nothing to save against)", () => {
    const state = withStatus({ kind: "until_removed" });
    expect(resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1]) })).toBeNull();
  });

  test("a combatant with no save_ends status → null", () => {
    expect(resolveSaveEnds({ state: arena(mech({ id: "A" }), mech({ id: "B" })), combatantId: "B", dice: scriptedDiceSource([1]) })).toBeNull();
  });
});

// ── the full status/condition catalog (overlay seed entries) ────────────────────────

describe("A6 full status/condition catalog", () => {
  const STANDARD = [
    // conditions
    "Impaired", "Jammed", "Lock On", "Shredded", "Slowed", "Stunned",
    // statuses
    "Danger Zone", "Down and Out", "Engaged", "Exposed", "Hidden", "Immobilized",
    "Invisible", "Intangible", "Prone", "Shut Down",
  ];

  test("every standard Lancer condition/status is seeded into the overlay", () => {
    for (const name of STANDARD) {
      expect(SEED_OVERLAY[name], `missing overlay entry for "${name}"`).toBeDefined();
    }
  });

  test("Engaged folds its +1 ranged Difficulty on a RANGED attack (status-catalog-completion P1.1)", () => {
    // An Engaged attacker rolls +1 Difficulty on a ranged attack (modeled as attackerAccuracy -1),
    // gated on `isRangedAttack(weapon.range)` — RAW p.62 "ranged attacks".
    const RANGED_2D6: WeaponProfile = { ...KINETIC_2D6, id: "w_kinetic_ranged", range: [{ kind: "range", val: 10 }] };
    const a = mech({ id: "A", over: {}, cur: {}, weapons: [RANGED_2D6], statuses: [{ name: "Engaged", expiry: { kind: "until_removed" } }] });
    const b = mech({ id: "B" });
    const r = resolved(resolve({ state: arena(a, b), intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 3, 3])), actorId: "A", effects: {} }));
    const toHit = r.steps.find((s) => s.op === "to_hit")!;
    expect(toHit.op === "to_hit" && toHit.statusAccuracy?.attacker).toBe(-1);
  });

  test("Engaged does NOT apply its Difficulty to a MELEE attack (status-catalog-completion P1.1 outcome flip)", () => {
    // The exact same fixture as above, but the attacker's weapon carries no range data
    // (a melee weapon, `isRangedAttack` → false) — so Engaged's −1 does not apply, and
    // `statusAccuracy?.attacker` is `undefined` rather than -1. An unconditional −1 would be a
    // melee over-application.
    const a = mech({ id: "A", over: {}, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Engaged", expiry: { kind: "until_removed" } }] });
    const b = mech({ id: "B" });
    const r = resolved(resolve({ state: arena(a, b), intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 3, 3])), actorId: "A", effects: {} }));
    const toHit = r.steps.find((s) => s.op === "to_hit")!;
    expect(toHit.op === "to_hit" && toHit.statusAccuracy?.attacker).toBeFalsy();
  });

  test("enforced statuses on the attacker add no warning and never block", () => {
    for (const name of ["Jammed", "Shut Down", "Down and Out", "Hidden", "Grappled", "Slowed", "Immobilized"]) {
      const a = mech({ id: "A", over: {}, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name, expiry: { kind: "until_removed" } }] });
      const r = resolved(resolve({ state: arena(a, mech({ id: "B" })), intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 3, 3])), actorId: "A", effects: {} }));
      expect(r.warnings, `a warning for "${name}"`).toEqual([]);
      expect(r.steps.some((s) => s.op === "damage")).toBe(true);
    }
  });
});
