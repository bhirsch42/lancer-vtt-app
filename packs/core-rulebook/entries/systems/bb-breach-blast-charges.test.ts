/**
 * Entry test — `ms_bb_breach_blast_charges`: the Thermal Grenade row (`:0`) and the Breaching
 * Charge mine row (`:1`), on a carrier with the system in `equippedSystems`.
 *
 * The grenade's Blast 1 makes every character in it save on Agility: a fail takes the rolled 1d6
 * energy, a pass half, a character outside the Blast nothing, and an object in it takes a flat 10
 * through its armor, while one outside takes nothing (`ll1-readiness` 2.8). The mine row deploys a remote Breaching Charge, and its detonation (off the
 * committed deploy) deals 2d6 AP explosive through armor, half on a pass, and 30 AP to an object.
 * The wrong carriers fail: a `pilotEffectIds` injection, and either row with the entity out of the
 * overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type SpawnObjectStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, resolveMineDetonation, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_bb_breach_blast_charges";

/** A combatant with a frozen Agility (the save bonus the grenade and the mine read). */
function withAgility(c: Combatant, agility: number): Combatant {
  return { ...c, base: { ...c.base, agility } };
}

/** The thrower; the save DC is the default 10 (no frozen `saveTarget`). */
const thrower = (): Combatant => combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "BB Breach/Blast Charges" }] });
const foe = ({ id, x, agility, armor = 0 }: { id: string; x: number; agility: number; armor?: number }): Combatant => withAgility(combatant(id, { allegiance: "npc", pos: squareCell(x, 0), armor, maxHp: 30 }), agility);

describe("ms_bb_breach_blast_charges — Thermal Grenade and Breaching Charge", () => {
  const shipped = loadEntry(ENTITY_ID);
  const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };
  const activate = ({ state, intent, dice, effects: fx = effects }: { state: EncounterState; intent: Omit<RequestActivate, "type" | "actor">; dice: number[]; effects?: EffectsConfig }) =>
    resolvedOrThrow(resolveActivate({ state, intent: { type: "request_activate", actor: "A", ...intent }, input: diceInputSource(scriptedDiceSource(dice)), effects: fx }));

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(thrower()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("the Thermal Grenade: a fail takes the 1d6 energy, a pass half, outside the Blast nothing; an object in it takes 10 through armor", () => {
    const object = (id: string, x: number): Combatant => {
      const shell = combatant(id, { allegiance: "npc", kind: "object", pos: squareCell(x, 1), maxHp: 40, armor: 4 });
      return { ...shell, base: { ...shell.base, objectProfile: { blocksMovement: true, blocksSight: false, cover: "hard" } } };
    };
    const state = arena(thrower(), foe({ id: "FAIL", x: 4, agility: 0 }), foe({ id: "PASS", x: 5, agility: 20 }), foe({ id: "FAR", x: 8, agility: 0 }), object("CRATE", 4), object("FAR_CRATE", 8));
    // for_each in id order: FAIL (d20 1 fails DC 10, d6 6), PASS (d20 1 + 20 passes, d6 5 → 3); the objects draw nothing.
    const r = activate({ state, intent: { action: `${ENTITY_ID}:0`, site: squareCell(4, 0) }, dice: [1, 6, 1, 5] });
    const hp = unwrap(applyEncounter(state, r.command)).state.combatants;
    expect([30 - hp.FAIL!.current.hp, 30 - hp.PASS!.current.hp, 30 - hp.FAR!.current.hp]).toEqual([6, 3, 0]);
    expect([40 - hp.CRATE!.current.hp, 40 - hp.FAR_CRATE!.current.hp]).toEqual([10, 0]);
    expect(r.warnings.some((w) => w.startsWith("THERMAL GRENADE"))).toBe(false);
    expect(r.steps.some((s) => s.op === "spawn_object")).toBe(false);
  });

  test("the Breaching Charge deploys a remote mine, and its detonation deals 2d6 AP through armor, half on a pass, and 30 to an object", () => {
    let state = arena(thrower(), foe({ id: "FAIL", x: 2, agility: 0, armor: 4 }), { ...foe({ id: "PASS", x: 0, agility: 20, armor: 4 }), pos: squareCell(2, 1) });
    const deploy = activate({ state, intent: { action: `${ENTITY_ID}:1`, sites: [squareCell(1, 0)] }, dice: [] });
    const spawned = deploy.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.combatant.mineProfile).toMatchObject({ burstRadius: 1, damage: { count: 2, sides: 6 }, damageType: "explosive", ap: true, saveAxis: "agility", objectDamage: 30, trigger: "remote" });
    state = unwrap(applyEncounter(state, deploy.command)).state;
    // The thrower walks off before the remote detonation, out of the Burst.
    state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "A", to: squareCell(0, 5) })).state;
    const crateShell = combatant("CRATE", { allegiance: "npc", kind: "object", pos: squareCell(1, 1), maxHp: 40 });
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...crateShell, base: { ...crateShell.base, objectProfile: { blocksMovement: true, blocksSight: false, cover: "hard" } } } })).state;
    const mineId = spawned[0]!.combatant.id;
    // The 2d6 pool (4, 4) once, then the saves in id order: FAIL (1, fails), PASS (1 + 20, passes).
    const detonation = resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([4, 4, 1, 1]) });
    const after = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: detonation.steps, kind: "mine_detonation" })).state.combatants;
    expect(30 - after.FAIL!.current.hp).toBe(8); // full 2d6, armor 4 bypassed
    expect(30 - after.PASS!.current.hp).toBe(4); // halved on a pass, armor still bypassed
    expect(40 - after.CRATE!.current.hp).toBe(30);
  });

  test("CONTROL — either row with the entity out of the overlay is refused", () => {
    const state = arena(thrower(), foe({ id: "FAIL", x: 4, agility: 0 }));
    expect(() => activate({ state, intent: { action: `${ENTITY_ID}:0`, site: squareCell(4, 0) }, dice: [1, 6], effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
    expect(() => activate({ state, intent: { action: `${ENTITY_ID}:1`, sites: [squareCell(1, 0)] }, dice: [], effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
  });
});
