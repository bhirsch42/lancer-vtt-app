/**
 * Unit proof for `CombatApp.tsx`'s Skirmish keep-aim gate — {@link shouldKeepSkirmishAimForRider},
 * the pure predicate `fireAt`'s skirmish branch calls to decide whether to hold `aim` open (rider
 * surfaced) or fall through to the ordinary `setAim(null)`. Exported specifically so it can be
 * pinned directly with a constructed `EncounterState` (no jsdom/headless React renderer in this
 * repo — see `../../lib/encounter/combatWindowsChoosers.test.ts`'s header for the convention),
 * rather than trying to render `CombatApp` and drive a click through it.
 *
 * Three cases:
 *   - a rider-bearing skirmish keeps the aim armed (`true`);
 *   - a no-rider skirmish falls through to `setAim(null)` (`false`);
 *   - a reaction (Overwatch, which shares `SkirmishChooser`) ALWAYS falls through (`false`), even
 *     when the fired weapon has an eligible sibling Aux — the pinned `!aim.reaction` guard:
 *     Overwatch must close instantly, never hold the panel open.
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyEncounter,
  type Combatant,
  type EncounterState,
  type FrozenMount,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { isBackswingReservationFire, isSkirmishPrimaryFire, shouldKeepSkirmishAimForRider } from "./CombatApp";

function wp(id: string, over: Partial<WeaponProfile> = {}): WeaponProfile {
  return { id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, ...over };
}

function mech(id: string, weapons: WeaponProfile[], mounts: FrozenMount[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons, mounts },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * A one-attacker arena, activated (turn.phase "acting"), with two mounts:
 * `mount0 = [lonely0]` (no sibling Aux), `mount1 = [main1, aux1]` (aux1 rides main1's mount).
 * `state` is returned BEFORE any `open_attack` — mirroring `fireAt`'s pre-shot read, since the
 * lock broadcast from `sendIntent` hasn't landed by the time the keep-aim gate is evaluated.
 */
function arena(): EncounterState {
  const mounts: FrozenMount[] = [
    { type: "Main", slots: [{ weaponInstanceId: "lonely0" }] },
    { type: "Main/Aux", slots: [{ weaponInstanceId: "main1" }, { weaponInstanceId: "aux1" }] },
  ];
  const weapons = [wp("lonely0"), wp("main1"), wp("aux1", { mount: "Auxiliary" })];
  let s = emptyEncounter("e", "e");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", weapons, mounts) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
  return s;
}

describe("shouldKeepSkirmishAimForRider — CombatApp's fireAt skirmish keep-aim gate", () => {
  test("a rider-bearing skirmish (fired weapon's mount carries an unfired sibling Aux) keeps the aim armed", () => {
    const state = arena();
    expect(shouldKeepSkirmishAimForRider(state, "a", { weaponId: "main1" })).toBe(true);
  });

  test("a no-rider skirmish (fired weapon's mount has no sibling Aux) falls through to setAim(null)", () => {
    const state = arena();
    expect(shouldKeepSkirmishAimForRider(state, "a", { weaponId: "lonely0" })).toBe(false);
  });

  test("a reaction (Overwatch) ALWAYS falls through, even with an eligible sibling Aux — pinned !aim.reaction guard", () => {
    const state = arena();
    expect(shouldKeepSkirmishAimForRider(state, "a", { weaponId: "main1", reaction: true })).toBe(false);
  });

  test("an empty weaponId (no weapon armed) never keeps the aim open", () => {
    const state = arena();
    expect(shouldKeepSkirmishAimForRider(state, "a", { weaponId: "" })).toBe(false);
  });
});

/**
 * A one-attacker arena with a genuine Aux/Aux mount (`aux1` + `aux2`, both Auxiliary-sized on the
 * SAME mount) — the shape `isSkirmishPrimaryFire` exists to handle. Reachable on the 4 core Aux/Aux
 * frames, and on 18-19 of 29 frames (the Everest starter chassis included) once the Flex mount
 * carries a second Aux slot.
 */
function auxAuxArena(): EncounterState {
  const mounts: FrozenMount[] = [{ type: "Flex", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }] }];
  const weapons = [wp("aux1", { mount: "Auxiliary" }), wp("aux2", { mount: "Auxiliary" })];
  let s = emptyEncounter("e", "e");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", weapons, mounts) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
  return s;
}

describe("isSkirmishPrimaryFire — fireAt's call-site gate (mount-model-fidelity Phase 3 addendum)", () => {
  test("no Skirmish lock open yet for this actor: this IS the primary fire — true", () => {
    const state = auxAuxArena();
    expect(isSkirmishPrimaryFire(state, "a")).toBe(true);
  });

  test("a Skirmish lock already open for this actor (the primary already resolved): this is the rider's OWN fire — false", () => {
    let state = auxAuxArena();
    state = unwrap(
      applyEncounter(state, { type: "open_attack", actorId: "gm", combatantId: "a", action: "skirmish", weapon: "aux1" }),
    ).state;
    expect(isSkirmishPrimaryFire(state, "a")).toBe(false);
  });

  test("a non-skirmish (Barrage) lock open for this actor never reads as a Skirmish primary either", () => {
    let state = auxAuxArena();
    state = unwrap(
      applyEncounter(state, { type: "open_attack", actorId: "gm", combatantId: "a", action: "barrage", weapon: "aux1" }),
    ).state;
    expect(isSkirmishPrimaryFire(state, "a")).toBe(false);
  });

  // The bug this call-site gate exists to close, pinned end to end without touching
  // `hasEligibleSkirmishRider`/`shouldKeepSkirmishAimForRider`: on the rider's own fire, the
  // predicate — asked in isolation, on its own documented single-shot-ahead contract — still
  // (correctly, for ITS contract) reports the already-fired aux1 as "eligible," because its
  // one-element `fired` simulation has no memory of aux1 having actually fired already.
  // `isSkirmishPrimaryFire` is what closes the chooser: it's
  // `false` here, so `fireAt`'s `isSkirmishPrimaryFire(...) && shouldKeepSkirmishAimForRider(...)`
  // short-circuits to `false` and the aim falls through to `setAim(null)` — the chooser detaches.
  test("on the rider's own fire, the raw predicate still reports the stale primary as 'eligible' — the call-site gate, not the predicate, is what closes the chooser", () => {
    let state = auxAuxArena();
    state = unwrap(
      applyEncounter(state, { type: "open_attack", actorId: "gm", combatantId: "a", action: "skirmish", weapon: "aux1" }),
    ).state;
    expect(shouldKeepSkirmishAimForRider(state, "a", { weaponId: "aux2" })).toBe(true);
    expect(isSkirmishPrimaryFire(state, "a")).toBe(false);
  });
});

/**
 * {@link isBackswingReservationFire} — `fireAt`'s second skirmish keep-aim gate. Built on
 * {@link auxAuxArena} deliberately: `aux1`'s
 * mount carries a genuinely eligible unfired sibling (`aux2`), so `shouldKeepSkirmishAimForRider`
 * would say "keep the aim armed" on its own — this predicate is what must override that when the
 * fired shot was actually a reservation-riding follow-up, not a real Skirmish primary opening a lock.
 */
describe("isBackswingReservationFire — fireAt's Backswing follow-up guard (executioner-backswing-browser Phase 2.4)", () => {
  function withReservation(state: EncounterState, weapon: string): EncounterState {
    const c = state.combatants["a"]!;
    return {
      ...state,
      combatants: {
        ...state.combatants,
        a: { ...c, statuses: [{ name: "Backswing Cut Ready", expiry: { kind: "until_removed" }, source: "a", weapon }] },
      },
    };
  }

  test("a live reservation pinned to the fired weapon: true", () => {
    const state = withReservation(auxAuxArena(), "aux1");
    expect(isBackswingReservationFire(state, "a", "aux1")).toBe(true);
  });

  test("no reservation at all on this attacker: false", () => {
    const state = auxAuxArena();
    expect(isBackswingReservationFire(state, "a", "aux1")).toBe(false);
  });

  test("a live reservation pinned to a DIFFERENT weapon than the one fired: false — same weapon-instance equality the server enforces", () => {
    const state = withReservation(auxAuxArena(), "aux2");
    expect(isBackswingReservationFire(state, "a", "aux1")).toBe(false);
  });

  test("overrides the keep-aim decision end to end: on aux1's genuinely-eligible-rider mount, a reservation-riding fire must NOT be asked to keep the aim armed", () => {
    const state = withReservation(auxAuxArena(), "aux1");
    // The raw predicate, asked in isolation, still (correctly, for ITS contract) says the sibling
    // Aux is eligible — this guard sits in front of it, it doesn't change it.
    expect(shouldKeepSkirmishAimForRider(state, "a", { weaponId: "aux1" })).toBe(true);
    // `fireAt`'s combined gate is `!isBackswingReservationFire(...) && isSkirmishPrimaryFire(...) &&
    // shouldKeepSkirmishAimForRider(...)` — this predicate being true short-circuits the whole chain.
    expect(isBackswingReservationFire(state, "a", "aux1")).toBe(true);
  });
});
