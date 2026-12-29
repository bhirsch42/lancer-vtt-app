/**
 * Unit proof for `CombatApp.tsx`'s `fireAt` fire-time resolution funnel —
 * {@link resolveSkirmishFireChoices}, the pure function that turns the armed draft's `aim.choices`
 * into the explicit wire value `buildAttackIntent` sends. Exported specifically so it can be pinned
 * directly with a constructed `EncounterState` (no jsdom/headless React renderer in this repo — see
 * `./skirmishKeepAim.test.ts`'s header for the same convention), rather than trying to render
 * `SkirmishChooser`/`CombatApp` and drive a click through it.
 *
 * **This is the anti-lying-UI proof.** The engine is fail-closed: a missing `optIn:<name>` answer
 * DECLINES. A checkbox that renders ticked (because the player touched nothing and the clause is
 * authored `optInDefault: true`) MUST cause an explicit `"true"` on the wire — if it doesn't, the
 * rider silently never fires and the UI has lied.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, applyEncounter, type Combatant, type EncounterState, type OptInRiderPrompt, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { buildAttackIntent } from "../../lib/encounter/attackIntent";
import { resolveSkirmishFireChoices } from "./CombatApp";

function wp(id: string, over: Partial<WeaponProfile> = {}): WeaponProfile {
  return { id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, ...over };
}

function mech(id: string, weapons: WeaponProfile[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons, mounts: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A one-attacker arena carrying `w1` (and optionally `w2`), with `optInRiders` attached the way the
 * server's `projectWithPreRollChoices` attaches it — spread onto a real `EncounterState`, exactly the
 * "free structural upcast" `SkirmishChooser`'s own `projectedState` cast documents. */
function arena(riders: Record<string, OptInRiderPrompt[]>, weapons: WeaponProfile[] = [wp("w1"), wp("w2")]): EncounterState {
  let s = emptyEncounter("e", "e");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", weapons) })).state;
  return { ...s, optInRiders: { a: riders } } as EncounterState;
}

const stormbringerLike: OptInRiderPrompt = { key: "optIn:prone_on_hit", name: "prone_on_hit", label: "Prone On Hit", default: true };
const offByDefault: OptInRiderPrompt = { key: "optIn:reposition", name: "reposition", label: "Reposition", default: false };

describe("resolveSkirmishFireChoices — fireAt's opt-in-rider resolution funnel", () => {
  test("1. a default-ON rider, untouched by the player, resolves to explicit \"true\" — the anti-lying-UI proof", () => {
    const state = arena({ w1: [stormbringerLike] });
    const resolved = resolveSkirmishFireChoices(state, "a", { weaponId: "w1" });
    expect(resolved).toEqual({ "optIn:prone_on_hit": "true" });
  });

  test("2. unticking a default-ON rider sends explicit \"false\" (never absence) — and the engine-facing consequence is decline (value !== \"true\")", () => {
    const state = arena({ w1: [stormbringerLike] });
    const resolved = resolveSkirmishFireChoices(state, "a", {
      weaponId: "w1",
      choices: { "optIn:prone_on_hit": "false" },
    });
    expect(resolved["optIn:prone_on_hit"]).toBe("false");
    expect(resolved["optIn:prone_on_hit"]).not.toBe("true");
  });

  test("3. ticking a default-OFF rider sends explicit \"true\"", () => {
    const state = arena({ w1: [offByDefault] });
    const resolved = resolveSkirmishFireChoices(state, "a", {
      weaponId: "w1",
      choices: { "optIn:reposition": "true" },
    });
    expect(resolved["optIn:reposition"]).toBe("true");
  });

  test("4. a default-OFF rider left untouched resolves to explicit \"false\" (present, not absent) — the explicit-wire-value property", () => {
    const state = arena({ w1: [offByDefault] });
    const resolved = resolveSkirmishFireChoices(state, "a", { weaponId: "w1" });
    expect(resolved).toHaveProperty("optIn:reposition");
    expect(resolved["optIn:reposition"]).toBe("false");
  });

  test("5. stale-key stripping: an optIn: key for a rider NOT projected for the armed weapon is dropped, while a non-optIn ammo key survives untouched", () => {
    // The player armed w2 (no riders projected for it) after previously ticking a w1-only rider —
    // `aim.choices` still carries that stale `optIn:` answer, plus an unrelated ammo `choose` pick.
    const state = arena({ w1: [stormbringerLike] }); // w2 projects nothing
    const resolved = resolveSkirmishFireChoices(state, "a", {
      weaponId: "w2",
      choices: { "optIn:prone_on_hit": "true", ammo_type: "ap" },
    });
    expect(resolved).toEqual({ ammo_type: "ap" });
  });

  test("6. no riders projected for the armed weapon → resolved choices is empty, byte-identical to today's undecorated pass-through", () => {
    const state = arena({}); // nothing projected for either weapon
    const resolved = resolveSkirmishFireChoices(state, "a", { weaponId: "w1" });
    expect(resolved).toEqual({});
    // And the empty-object property that matters on the wire: `buildAttackIntent` drops it
    // entirely, preserving the live mid-resolve prompt fallback path.
    const intent = buildAttackIntent("a", { kind: "unit", id: "t" }, { weapon: "w1", choices: resolved });
    expect(intent.choices).toBeUndefined();
  });

  test("6b. no riders projected, but an ammo pick IS present → passes through unchanged, and DOES ride the wire", () => {
    const state = arena({});
    const resolved = resolveSkirmishFireChoices(state, "a", { weaponId: "w1", choices: { ammo_type: "ap" } });
    expect(resolved).toEqual({ ammo_type: "ap" });
    const intent = buildAttackIntent("a", { kind: "unit", id: "t" }, { weapon: "w1", choices: resolved });
    expect(intent.choices).toEqual({ ammo_type: "ap" });
  });

  test("end-to-end: a default-ON rider untouched actually rides the built RequestAttack intent as explicit \"true\"", () => {
    const state = arena({ w1: [stormbringerLike] });
    const resolved = resolveSkirmishFireChoices(state, "a", { weaponId: "w1" });
    const intent = buildAttackIntent("a", { kind: "unit", id: "t" }, { weapon: "w1", choices: resolved });
    expect(intent.choices).toEqual({ "optIn:prone_on_hit": "true" });
  });
});
