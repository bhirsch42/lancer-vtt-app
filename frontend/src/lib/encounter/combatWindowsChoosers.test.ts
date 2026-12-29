/**
 * Unit proof for the Barrage/Skirmish choosers' render-state derivation — the pure
 * classifiers {@link classifyBarrageSlot} and
 * {@link classifySkirmishChooser} are exported from `CombatWindows.tsx` specifically so they can
 * be driven directly here: the repo has no jsdom/headless React renderer (see
 * `../game/gmDirectiveEmit.integration.test.ts`'s doc), so "the chooser renders X as armable"
 * is proven by calling the exact function that decides the render, with a constructed
 * `EncounterState` (real `applyEncounter`/`open_attack`, not a hand-rolled lock literal) — the
 * same fixture-construction convention `packages/rules/src/encounter/economy.test.ts` uses for
 * `checkBarrageContinuation`/`isRiderShot`.
 *
 * The headline regression this pins: a rider-as-3rd-shot Aux weapon on an already-fired mount
 * used to render `"blocked"` (the old hand-rolled `fired.length >= 2` heuristic, Gotcha 1) — it
 * must now come back `"armable"`, because the chooser imports the engine wall
 * (`checkBarrageContinuation`) instead of re-deriving it.
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyEncounter,
  destroyedItemResourceKey,
  loadedResourceKey,
  type Combatant,
  type EncounterState,
  type FrozenMount,
  type WeaponProfile,
  WEAPON_SIZE_SUPERHEAVY,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { classifyBarrageSlot, classifySkirmishChooser, classifySkirmishCard } from "./CombatWindows";
import { isGrantedShotCard, overwatchTakeWeapon } from "./combatWindows/chooserClassify";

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
 * A one-attacker arena, activated (turn.phase "acting"), with `weapons` on two mounts:
 * `mount0 = [main0]`, `mount1 = [main1, aux1]` (aux1 is Auxiliary-sized, rides main1's mount).
 * `opened` (in fire order) is folded through real `open_attack` commands, exactly as the room
 * folds each shot — never a hand-built `AttackLock` literal.
 */
function arena(action: "barrage" | "skirmish", opened: string[]): EncounterState {
  const mounts: FrozenMount[] = [
    { type: "Main", slots: [{ weaponInstanceId: "main0" }] },
    { type: "Main/Aux", slots: [{ weaponInstanceId: "main1" }, { weaponInstanceId: "aux1" }] },
  ];
  const weapons = [wp("main0"), wp("main1"), wp("aux1", { mount: "Auxiliary" })];
  let s = emptyEncounter("e", "e");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", weapons, mounts) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
  for (const weapon of opened) {
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: "gm", combatantId: "a", action, weapon })).state;
  }
  return s;
}

describe("classifyBarrageSlot — imports checkBarrageContinuation, doesn't re-derive it", () => {
  test("a rider-as-3rd-shot Aux on an already-fired mount is RIDER (armable + free-rider badge; was BLOCKED under the old flat fired.length >= 2 cap)", () => {
    const state = arena("barrage", ["main0", "main1"]); // two primaries fired on distinct mounts
    const c = state.combatants["a"]!;
    const aux = c.base.weapons!.find((w) => w.id === "aux1")!;
    // aux1 rides mount1 (already fired by main1) → an eligible free Aux rider → "rider" (still clickable,
    // now badged "RIDER (free)"). The engine legality wall still passes it.
    const slot = classifyBarrageSlot({ weapon: aux, combatant: c, state, fired: ["main0", "main1"], mounts: ["mount:0", "mount:1"], midAttack: true, fullAvailable: false });
    expect(slot).toBe("rider");
  });

  test("a legal PRIMARY continuation on a fresh mount is ARMABLE, not a rider (only Aux-on-fired-mount badges)", () => {
    const state = arena("barrage", ["main0"]); // one primary fired; main1 (fresh mount) is a legal 2nd primary
    const c = state.combatants["a"]!;
    const main1 = c.base.weapons!.find((w) => w.id === "main1")!;
    const slot = classifyBarrageSlot({ weapon: main1, combatant: c, state, fired: ["main0"], mounts: ["mount:0", "mount:1"], midAttack: true, fullAvailable: false });
    expect(slot).toBe("armable");
  });

  test("a genuine third PRIMARY (a fresh mount off the two committed) stays BLOCKED", () => {
    const mounts: FrozenMount[] = [
      { type: "Main", slots: [{ weaponInstanceId: "main0" }] },
      { type: "Main", slots: [{ weaponInstanceId: "main1" }] },
      { type: "Main", slots: [{ weaponInstanceId: "main2" }] },
    ];
    const weapons = [wp("main0"), wp("main1"), wp("main2")];
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", weapons, mounts) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: "gm", combatantId: "a", action: "barrage", weapon: "main0" })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: "gm", combatantId: "a", action: "barrage", weapon: "main1" })).state;
    const c = s.combatants["a"]!;
    const main2 = c.base.weapons!.find((w) => w.id === "main2")!;
    const slot = classifyBarrageSlot({ weapon: main2, combatant: c, state: s, fired: ["main0", "main1"], mounts: ["mount:0", "mount:1"], midAttack: true, fullAvailable: false });
    expect(slot).toBe("blocked");
  });

  test("an already-fired weapon reads FIRED regardless of the engine verdict", () => {
    const state = arena("barrage", ["main0"]);
    const c = state.combatants["a"]!;
    const main0 = c.base.weapons!.find((w) => w.id === "main0")!;
    expect(classifyBarrageSlot({ weapon: main0, combatant: c, state, fired: ["main0"], mounts: ["mount:0", "mount:1"], midAttack: true, fullAvailable: false })).toBe("fired");
  });

  test("no lock open (opener state): armable iff the Full action is available and its mount is committed", () => {
    const state = arena("barrage", []);
    const c = state.combatants["a"]!;
    const main0 = c.base.weapons!.find((w) => w.id === "main0")!;
    const main1 = c.base.weapons!.find((w) => w.id === "main1")!;
    const mounts = ["mount:0"];
    expect(classifyBarrageSlot({ weapon: main0, combatant: c, state, fired: [], mounts, midAttack: false, fullAvailable: true })).toBe("armable");
    expect(classifyBarrageSlot({ weapon: main0, combatant: c, state, fired: [], mounts, midAttack: false, fullAvailable: false })).toBe("blocked");
    // R7: a weapon off the committed mounts can't open the Barrage.
    expect(classifyBarrageSlot({ weapon: main1, combatant: c, state, fired: [], mounts, midAttack: false, fullAvailable: true })).toBe("uncommitted");
  });

  test("a destroyed weapon reads DESTROYED, checked before even FIRED (npc-gear-destruction Phase 3 — System Trauma / edit_combatant_base permanently excludes it)", () => {
    const state = arena("barrage", ["main0"]);
    let c = state.combatants["a"]!;
    c = { ...c, current: { ...c.current, resources: { [destroyedItemResourceKey("main0")]: 1 } } };
    const main0 = c.base.weapons!.find((w) => w.id === "main0")!;
    // Already in the `fired` ledger too — destroyed still wins, since a destroyed weapon was never
    // a legal shot to begin with (the reducer's own participation gates read the SAME destroyed set).
    expect(classifyBarrageSlot({ weapon: main0, combatant: c, state, fired: ["main0"], mounts: ["mount:0", "mount:1"], midAttack: true, fullAvailable: false })).toBe("destroyed");
  });
});

describe("classifySkirmishCard — per-weapon Skirmish primary greying (station-1 finding #5)", () => {
  /**
   * `resources` still carries Loading + the destroyed-item markers; `uses`/`discharged` ride
   * `current.affordanceState`, the ONE per-affordance ledger (`affordance-table` Phase 3.1).
   */
  function withResources(
    weapon: WeaponProfile,
    resources: Record<string, number>,
    ledger?: { uses?: Record<string, number>; discharged?: readonly string[] },
  ): Combatant {
    const c = mech("a", [weapon], [{ type: "Main", slots: [{ weaponInstanceId: weapon.id }] }]);
    const affordanceState: Record<string, { uses?: number; discharged?: true }> = {};
    for (const [k, n] of Object.entries(ledger?.uses ?? {})) affordanceState[k] = { ...affordanceState[k], uses: n };
    for (const k of ledger?.discharged ?? []) affordanceState[k] = { ...affordanceState[k], discharged: true };
    return { ...c, current: { ...c.current, resources, ...(Object.keys(affordanceState).length > 0 ? { affordanceState } : {}) } };
  }

  // None of the weapon-state cases below carries `ordnance`, so the Ordnance leg is inert for
  // them — `state`/`isOverwatch` are required arguments, not part of what they assert.
  const inert = arena("skirmish", []);

  test("a fresh weapon is armable", () => {
    const w = wp("gun");
    expect(classifySkirmishCard({ weapon: w, combatant: mech("a", [w], []), state: inert, isOverwatch: false })).toBe("armable");
  });

  test("a depleted Limited weapon is 'limited', not armable (the mw_fuel_rod_gun live-world case)", () => {
    const w = wp("fuel", { limited: 1 });
    const c = withResources(w, {}, { uses: { fuel: 1 } }); // 1 of 1 charges consumed
    expect(classifySkirmishCard({ weapon: w, combatant: c, state: inert, isOverwatch: false })).toBe("limited");
  });

  test("an unloaded Loading weapon is 'unloaded'", () => {
    const w = wp("load", { loading: true });
    const c = withResources(w, { [loadedResourceKey("load")]: 0 });
    expect(classifySkirmishCard({ weapon: w, combatant: c, state: inert, isOverwatch: false })).toBe("unloaded");
  });

  test("a discharged Recharge weapon is 'discharged'", () => {
    const w = wp("rech", { recharge: 4 });
    const c = withResources(w, {}, { discharged: ["rech"] });
    expect(classifySkirmishCard({ weapon: w, combatant: c, state: inert, isOverwatch: false })).toBe("discharged");
  });

  test("a destroyed weapon is 'destroyed' — checked first, even for a weapon that's ALSO out of charges (npc-gear-destruction Phase 3)", () => {
    const w = wp("fuel", { limited: 1 });
    const c = withResources(w, { [destroyedItemResourceKey("fuel")]: 1 }, { uses: { fuel: 1 } });
    expect(classifySkirmishCard({ weapon: w, combatant: c, state: inert, isOverwatch: false })).toBe("destroyed");
  });
});

/**
 * The ORDNANCE timing walls on a Skirmish card (`action-ordering-audit` 3.2, RAW Core p.105).
 *
 * **Every greyed assertion below is PAIRED with an armable one from the same fixture**, because a
 * lone "the Ordnance card is greyed" passes against a classifier that greys the card
 * unconditionally — which would be a worse bug than the one being fixed (the Howitzer's whole
 * point is that it IS legal at the top of the turn). The pairs are: the same weapon before vs.
 * after a real spend; the Ordnance card vs. the plain card in the same closed-window turn; and a
 * cost-keyed grant (Overcharge) that must NOT close it.
 */
describe("classifySkirmishCard — the ORDNANCE window (action-ordering-audit 3.2)", () => {
  const HOWITZER = wp("cannon", { ordnance: true });
  const RIFLE = wp("rifle");

  /** One activated mech carrying an Ordnance weapon and a plain one, driven through the real reducers. */
  function ordnanceArena(): EncounterState {
    const mounts: FrozenMount[] = [
      { type: "Heavy", slots: [{ weaponInstanceId: "cannon" }] },
      { type: "Main", slots: [{ weaponInstanceId: "rifle" }] },
    ];
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", [HOWITZER, RIFLE], mounts) })).state;
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
  }

  const card = (state: EncounterState, weapon: WeaponProfile, isOverwatch = false) =>
    classifySkirmishCard({ weapon, combatant: state.combatants["a"]!, state, isOverwatch });

  test("armable at the top of the turn; 'ordnance-window' once a point is actually SPENT", () => {
    const open = ordnanceArena();
    // The positive half. Without it, the negative below could pass on a classifier that greys
    // every Ordnance card forever — i.e. on the opposite defect.
    expect(card(open, HOWITZER)).toBe("armable");

    const closed = unwrap(applyEncounter(open, { type: "spend_action", actorId: "gm", points: 1 })).state;
    expect(card(closed, HOWITZER)).toBe("ordnance-window");
    // …and the block is keyed on the ORDNANCE tag, not sprayed over the loadout: the plain rifle
    // on the same mech in the same closed-window turn is still armable.
    expect(card(closed, RIFLE)).toBe("armable");
  });

  test("OVERCHARGE does NOT close the window — the window is COST-KEYED (tracker D1)", () => {
    // Overcharge grants a Quick action for heat; it spends no action points and no movement, so
    // RAW's "before the user moves or takes any other actions" is untouched. A card that greys
    // here is the exact regression Phase 1's spend counter exists to prevent.
    const state = unwrap(applyEncounter(ordnanceArena(), { type: "grant_overcharge", actorId: "gm", combatantId: "a" })).state;
    expect(state.activation.turn.phase === "acting" && state.activation.turn.budget.actions).toBe(3); // the grant really landed
    expect(card(state, HOWITZER)).toBe("armable");
  });

  test("an Ordnance weapon is 'ordnance-overwatch' on the Overwatch arm — a FLAT prohibition, even on a virgin turn", () => {
    // RAW p.105 "…and cannot be used for OVERWATCH" — `checkOverwatchRange` rejects it before it
    // measures threat, and `isTurnVirgin` reads the window OPEN off the watcher's own turn, so
    // this leg cannot come from the window check.
    const open = ordnanceArena();
    expect(card(open, HOWITZER)).toBe("armable"); // the same card, same turn, on the Skirmish arm
    expect(card(open, HOWITZER, true)).toBe("ordnance-overwatch");
    expect(card(open, RIFLE, true)).toBe("armable"); // and the plain weapon still Overwatches
  });
});

describe("classifySkirmishCard — Superheavy on the Overwatch arm (rv-superheavy-overwatch-offer)", () => {
  // Core p.70: Superheavy weapons fire only as part of a Barrage. The server's
  // `checkSuperheavySkirmish` (verb "overwatch") refuses the shot, so the take flow's card must say
  // so rather than falling through to `overwatchThreatShortfall`'s false "OUT OF THREAT".
  const HAMMER = wp("hammer", { mount: WEAPON_SIZE_SUPERHEAVY });
  const RIFLE = wp("rifle");

  test("a Superheavy weapon is 'superheavy-overwatch' on the Overwatch arm; the other weapon stays armable", () => {
    const mounts: FrozenMount[] = [
      { type: "Heavy", slots: [{ weaponInstanceId: "hammer" }] },
      { type: "Main", slots: [{ weaponInstanceId: "rifle" }] },
    ];
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", [HAMMER, RIFLE], mounts) })).state;
    const c = s.combatants["a"]!;
    expect(classifySkirmishCard({ weapon: HAMMER, combatant: c, state: s, isOverwatch: true })).toBe("superheavy-overwatch");
    expect(classifySkirmishCard({ weapon: RIFLE, combatant: c, state: s, isOverwatch: true })).toBe("armable");
  });

  test("on the Skirmish arm it is 'superheavy-skirmish'; a Barrage card keeps it armable", () => {
    const mounts: FrozenMount[] = [
      { type: "Heavy", slots: [{ weaponInstanceId: "hammer" }] },
      { type: "Main", slots: [{ weaponInstanceId: "rifle" }] },
    ];
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", [HAMMER, RIFLE], mounts) })).state;
    const c = s.combatants["a"]!;
    expect(classifySkirmishCard({ weapon: HAMMER, combatant: c, state: s, isOverwatch: false })).toBe("superheavy-skirmish");
    expect(classifySkirmishCard({ weapon: HAMMER, combatant: c, state: s, isOverwatch: false, barrage: true })).toBe("armable");
    expect(classifySkirmishCard({ weapon: RIFLE, combatant: c, state: s, isOverwatch: false })).toBe("armable");
  });
});

/**
 * The same wall on a Barrage card. Reachable in the ordinary table case — `fullAvailable` reads
 * only `budget.actions`, so a mech that MOVED still has its Full action and the Howitzer card
 * looked armable while the server refused it.
 */
describe("classifyBarrageSlot — the ORDNANCE window (action-ordering-audit 3.2)", () => {
  const HOWITZER = wp("cannon", { ordnance: true });
  const mounts: FrozenMount[] = [{ type: "Heavy", slots: [{ weaponInstanceId: "cannon" }] }];

  function barrageArena(opened: { weapon: string; ordnanceWindow?: boolean }[]): EncounterState {
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", [HOWITZER], mounts) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
    for (const o of opened) {
      s = unwrap(applyEncounter(s, { type: "open_attack", actorId: "gm", combatantId: "a", action: "barrage", weapon: o.weapon, ...(o.ordnanceWindow === undefined ? {} : { ordnanceWindow: o.ordnanceWindow }) })).state;
    }
    return s;
  }

  // One object arg, not four positionals — `oxlint`'s `max-params-3` blocks the flat shape.
  const slot = (a: { state: EncounterState; fired: string[]; midAttack: boolean; fullAvailable: boolean }) =>
    classifyBarrageSlot({ weapon: HOWITZER, combatant: a.state.combatants["a"]!, mounts: ["mount:0"], ...a });

  test("an OPENER is armable on a virgin turn and 'ordnance-window' after a spend, with the Full action still in hand both times", () => {
    const open = barrageArena([]);
    expect(slot({ state: open, fired: [], midAttack: false, fullAvailable: true })).toBe("armable");

    // A Quick action spent — `budget.actions` 2 → 1. In the real chooser a MOVE is the common
    // case and leaves `actions` at 2 entirely; either way the window is what closed.
    const closed = unwrap(applyEncounter(open, { type: "spend_action", actorId: "gm", points: 1 })).state;
    expect(slot({ state: closed, fired: [], midAttack: false, fullAvailable: true })).toBe("ordnance-window");
  });

  test("a CONTINUATION reads the lock's window SNAPSHOT, so an Ordnance-opened Barrage's next shot is NOT greyed", () => {
    // The opener spent its own points, so a LIVE re-derivation would grey every continuation of an
    // Ordnance-opened attack — the exact reason `checkOrdnance` carries the `midAttack` split.
    const mid = barrageArena([{ weapon: "other", ordnanceWindow: true }]);
    const spent = unwrap(applyEncounter(mid, { type: "spend_action", actorId: "gm", points: 2 })).state;
    // Asserted as the exact positive verdict, not `.not.toBe("ordnance-window")` — a negative here
    // would also pass if the card had gone `"blocked"` for some unrelated reason.
    expect(slot({ state: spent, fired: ["other"], midAttack: true, fullAvailable: false })).toBe("armable");

    // The paired opposite: the SAME mid-attack shape with the snapshot recorded CLOSED is greyed.
    const closedSnapshot = barrageArena([{ weapon: "other", ordnanceWindow: false }]);
    expect(slot({ state: closedSnapshot, fired: ["other"], midAttack: true, fullAvailable: false })).toBe("ordnance-window");
  });
});

describe("classifySkirmishChooser — the lock-aware Skirmish render state", () => {
  test("no lock open: armable-primary (today's behavior)", () => {
    const state = arena("skirmish", []);
    const c = state.combatants["a"]!;
    expect(classifySkirmishChooser({ combatant: c, state, isOverwatch: false })).toEqual({ kind: "armable-primary" });
  });

  test("a synced Skirmish lock with its primary fired surfaces the sibling Aux as the eligible rider", () => {
    const state = arena("skirmish", ["main1"]); // main1's mount (mount1) also carries aux1
    const c = state.combatants["a"]!;
    const verdict = classifySkirmishChooser({ combatant: c, state, isOverwatch: false });
    expect(verdict.kind).toBe("mid-attack-rider");
    if (verdict.kind === "mid-attack-rider") {
      expect(verdict.riderWeapon?.id).toBe("aux1");
    }
  });

  test("a lock open on a mount with NO sibling Aux (main0, mount0) offers no rider", () => {
    const state = arena("skirmish", ["main0"]);
    const c = state.combatants["a"]!;
    const verdict = classifySkirmishChooser({ combatant: c, state, isOverwatch: false });
    expect(verdict).toEqual({ kind: "mid-attack-rider", riderWeapon: undefined });
  });

  test("Overwatch (a reaction) never reads the lock — always armable-primary even with one open", () => {
    const state = arena("skirmish", ["main1"]);
    const c = state.combatants["a"]!;
    expect(classifySkirmishChooser({ combatant: c, state, isOverwatch: true })).toEqual({ kind: "armable-primary" });
  });

  test("no lock, no action points left: spent (mirrors BarrageChooser's complete)", () => {
    let state = arena("skirmish", []);
    const acting = state.activation.turn;
    if (acting.phase === "acting") {
      state = { ...state, activation: { ...state.activation, turn: { ...acting, budget: { ...acting.budget, actions: 0 } } } };
    }
    const c = state.combatants["a"]!;
    expect(classifySkirmishChooser({ combatant: c, state, isOverwatch: false })).toEqual({ kind: "spent" });
  });

  test("skirmish already used this turn but a Quick still remains: spent, NOT armable (station-1 finding #2)", () => {
    // The lock has closed and the 2nd Quick is unspent (budget.actions >= 1) — but Skirmish is
    // once-per-turn, so the chooser must read COMPLETE, not re-offer every weapon (the reducer would
    // toast-reject a second Skirmish click). This is the exact live-world lingering the fix closes.
    let state = arena("skirmish", []);
    const acting = state.activation.turn;
    if (acting.phase === "acting") {
      state = {
        ...state,
        activation: { ...state.activation, turn: { ...acting, budget: { ...acting.budget, actions: 1, actionUses: { skirmish: 1 } } } },
      };
    }
    const c = state.combatants["a"]!;
    expect(classifySkirmishChooser({ combatant: c, state, isOverwatch: false })).toEqual({ kind: "spent" });
  });

  test("skirmish spent BUT a live Backswing Cut reservation rides this actor: armable-primary, not spent (D2/D3, executioner-backswing-browser Phase 2.3)", () => {
    // Same ledger-exhausted shape as the case above (Skirmish already used this turn) — the ONLY
    // difference is a live, self-sourced, weapon-pinned reservation status. Without the
    // reservation override in `classifySkirmishChooser`, this would render "SKIRMISH COMPLETE" for
    // a row `UnitActionRow`'s own override had just re-lit — a chooser contradicting the row that
    // invited the click.
    let state = arena("skirmish", []);
    const acting = state.activation.turn;
    if (acting.phase === "acting") {
      state = {
        ...state,
        activation: { ...state.activation, turn: { ...acting, budget: { ...acting.budget, actions: 1, actionUses: { skirmish: 1 } } } },
      };
    }
    let c = state.combatants["a"]!;
    c = { ...c, statuses: [{ name: "Backswing Cut Ready", expiry: { kind: "until_removed" }, source: "a", weapon: "main0" }] };
    state = { ...state, combatants: { ...state.combatants, a: c } };
    expect(classifySkirmishChooser({ combatant: c, state, isOverwatch: false })).toEqual({ kind: "armable-primary" });
  });

  test("a live reservation does NOT override a genuinely open mid-attack lock — the lock check still wins", () => {
    // If a Skirmish lock somehow stayed open (defensive — see `isSkirmishPrimaryFire`'s doc for why
    // this is treated as unreachable rather than impossible) while a reservation is ALSO live, the
    // mid-attack-rider branch must still take priority: it's checked first in `classifySkirmishChooser`.
    const state = arena("skirmish", ["main1"]); // main1's mount (mount1) also carries aux1 — opens a lock
    let c = state.combatants["a"]!;
    c = { ...c, statuses: [{ name: "Backswing Cut Ready", expiry: { kind: "until_removed" }, source: "a", weapon: "main0" }] };
    const verdict = classifySkirmishChooser({ combatant: c, state, isOverwatch: false });
    expect(verdict.kind).toBe("mid-attack-rider");
  });
});

describe("Covering Fire's reaction shot on the take flow (landing-zone-full-automation 5.2, Core p.97)", () => {
  // Beakman's Anti-Materiel Rifle: Heavy, ranged, Ordnance. As Overwatch it is refused (RAW p.105);
  // as Covering Fire's shot at the caster's own marked target it is the one weapon that may fire.
  const AMR = wp("amr", { ordnance: true, mount: "Heavy", range: [{ kind: "range", val: 20 }] });
  const RIFLE = wp("rifle", { range: [{ kind: "range", val: 10 }] });

  function markedArena(markSource: string): EncounterState {
    const mounts: FrozenMount[] = [
      { type: "Heavy", slots: [{ weaponInstanceId: "amr" }] },
      { type: "Main", slots: [{ weaponInstanceId: "rifle" }] },
    ];
    const foe: Combatant = {
      ...mech("foe", [], []),
      base: { ...mech("foe", [], []).base, allegiance: "npc" },
      statuses: [{ name: "Covering Fire Mark", source: markSource, expiry: { kind: "until_removed" } }],
    };
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("beak", [AMR, RIFLE], mounts) })).state;
    return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: foe })).state;
  }

  test("the AMR at Beakman's marked target is a Covering Fire card: armable, and the take flow arms it", () => {
    const s = markedArena("beak");
    const beak = s.combatants["beak"]!;
    expect(isGrantedShotCard({ weapon: AMR, watcherId: "beak", state: s, targetId: "foe" })).toBe(true);
    expect(isGrantedShotCard({ weapon: RIFLE, watcherId: "beak", state: s, targetId: "foe" })).toBe(false); // not Heavy
    expect(classifySkirmishCard({ weapon: AMR, combatant: beak, state: s, isOverwatch: true, grantedShot: true })).toBe("armable");
    expect(overwatchTakeWeapon({ combatant: beak, state: s, targetId: "foe" })).toBe("amr");
  });

  test("another caster's Mark is no Covering Fire card for Beakman: the AMR stays barred from Overwatch", () => {
    const s = markedArena("someone-else");
    const beak = s.combatants["beak"]!;
    expect(isGrantedShotCard({ weapon: AMR, watcherId: "beak", state: s, targetId: "foe" })).toBe(false);
    expect(classifySkirmishCard({ weapon: AMR, combatant: beak, state: s, isOverwatch: true })).toBe("ordnance-overwatch");
    expect(overwatchTakeWeapon({ combatant: beak, state: s, targetId: "foe" })).toBe("rifle"); // the plain Overwatch pick
  });
});
