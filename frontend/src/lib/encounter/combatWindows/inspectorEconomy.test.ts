/**
 * Unit proof for the inspector bar's **pre-activation economy read** ({@link inspectorEconomy} +
 * {@link boostBlockReason}) — `projects/pre-activation-affordances.md` 2.2/2.3/3.1, D8 rows 2
 * and 4.
 *
 * **This is the "component tier" the tracker asks for.** The repo has no jsdom/headless React
 * renderer (see `../combatWindowsChoosers.test.ts`'s header for the convention), so a render-site
 * claim is proven by calling the exact function the three inspector bodies and the two
 * budget-gated choosers call, against a real `EncounterState` built through the real reducer
 * (`applyEncounter`, never a hand-rolled `activation` literal). D8 row 4 is explicit about why a
 * descriptor-tier test would not be enough: `granted-action-usage-limits` P3 and commit `cf502b62`
 * each found a correctly-derived field that **no render site read at all**.
 *
 * **Non-circularity is load-bearing and is the shape of every block below.** Each "now reads live"
 * assertion is paired with a "still reads IDLE" from the SAME fixture — a viewer who does not
 * control the unit, an off-side unit, an already-acted unit, a destroyed unit. A test asserting
 * only the first passes against a bar hardcoded to enabled.
 */
import { describe, expect, test } from "bun:test";
import {
  ACTIONS_PER_TURN,
  REACTION_SLOT_ALLOWANCE,
  applyEncounter,
  emptyEncounter,
  perUnitState,
  weaponInstanceKey,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { mountKeyOf } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { boostBlockReason, chooserEconomy, genericActionBarBlockReason, inspectorEconomy } from "./inspectorEconomy";
import { classifyBarrageSlot } from "./chooserClassify";

const ALICE = "alice";
const BOB = "bob";

function unit(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    ...over,
  };
}

/**
 * The one shared arena every block below reads: four PC-side units on `alice`'s slot plus one
 * hostile, nobody activated. Built through the real reducer so `activation` is whatever
 * `add_combatant` actually produces.
 *
 *  - `ready` — un-acted, PC side, alice's. `perUnitState` `"ready"`.
 *  - `foreign` — identical, but owned by `bob`'s slot: the `controls` half of the fold's first arm.
 *  - `destroyed` — carries the `"Destroyed"` marker, so `isAble` excludes it from `"ready"`.
 *  - `hostile` — NPC-side, so it is `"on_deck"` while the PC side holds the activation.
 */
function arena(): EncounterState {
  let s = emptyEncounter("e", "e");
  const add = (c: Combatant) => {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  };
  add(unit("ready", { controllerSlotId: ALICE }));
  add(unit("foreign", { controllerSlotId: BOB }));
  add(unit("destroyed", { controllerSlotId: ALICE, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] }));
  add(unit("hostile", { controllerSlotId: ALICE, base: { ...unit("x").base, allegiance: "npc" } }));
  return s;
}

const econ = (state: EncounterState, id: string, actorId: string | null) =>
  inspectorEconomy({ isGm: false, state, combatant: state.combatants[id]!, actorId });

describe("inspectorEconomy — a ready unit's bar reads live pre-activation (2.2)", () => {
  test("the controlling viewer's ready mech: the columns open and the headers stop saying IDLE", () => {
    const s = arena();
    // Precondition, stated rather than assumed: nobody has activated, so the REAL turn is idle.
    expect(s.activation.turn.phase).toBe("idle");

    const e = econ(s, "ready", ALICE);
    expect(e.previewing).toBe(true);
    expect(e.economyLive).toBe(true);
    // `isActiveActor` stays literal — this mech is NOT mid-turn, and END TURN / the Advisor /
    // autoplay must keep reading it that way.
    expect(e.isActiveActor).toBe(false);
    expect(e.quickOpen).toBe(true);
    expect(e.fullOpen).toBe(true);
    expect(e.reactOpen).toBe(true);
    expect(e.quickAvail).toBe(`${ACTIONS_PER_TURN} LEFT`);
    expect(e.fullAvail).toBe("OPEN");
    expect(e.reactAvail).toBe("OPEN");
    // The budget threaded into `enumerateActions` is the one the fold will actually mint.
    expect(e.budget?.actions).toBe(ACTIONS_PER_TURN);
    expect(e.reactionsLeft).toBe(REACTION_SLOT_ALLOWANCE);
    // The economy state is the preview, and it is a DIFFERENT object from the real one — the state
    // the choosers and `enumerateActions` compose against, never committed anywhere.
    expect(e.state).not.toBe(s);
    expect(e.state.activation.turn).toEqual({
      phase: "acting",
      actor: "ready",
      // `spent` joined the shape with `action-ordering-audit`'s `TurnBudget.spent` (Phase 1.1) —
      // zeroed here because a folded activation opens a turn that has spent nothing, which is also
      // why the Ordnance/Protocol turn-virgin window reads OPEN off this previewed state.
      budget: { actions: ACTIONS_PER_TURN, move: 4, actionUses: {}, protocolUses: {}, spent: { actions: 0, move: 0 } },
    });
    // The read-only invariant, asserted rather than trusted: the real state is untouched.
    expect(s.activation.turn.phase).toBe("idle");
    expect(s.activation.activated).toEqual([]);
  });

  test("STILL IDLE — a viewer who does not control that same ready mech", () => {
    const s = arena();
    // Same unit, same tick, different viewer. The room takes the GM wave-through / reject arm for a
    // caller that fails `controlsCombatant`, folds nothing, and resolves against an idle turn — so
    // a live bar here would promise a costed turn the server is not going to open.
    const e = econ(s, "ready", BOB);
    expect(e.previewing).toBe(false);
    expect(e.economyLive).toBe(false);
    expect(e.quickOpen).toBe(false);
    expect(e.fullOpen).toBe(false);
    expect(e.quickAvail).toBe("IDLE");
    expect(e.fullAvail).toBe("IDLE");
    expect(e.reactAvail).toBe("IDLE");
    expect(e.budget).toBeUndefined();
    expect(e.state).toBe(s); // identity — no preview was taken
  });

  test("STILL IDLE — a slotless viewer (`actorId` null) controls nothing", () => {
    const s = arena();
    const e = econ(s, "ready", null);
    expect(e.economyLive).toBe(false);
    expect(e.quickAvail).toBe("IDLE");
    expect(e.state).toBe(s);
  });

  test("STILL IDLE — the viewer's own unit on the OFF side (`on_deck`, not `ready`)", () => {
    const s = arena();
    const e = econ(s, "hostile", ALICE);
    expect(e.previewing).toBe(false);
    expect(e.quickOpen).toBe(false);
    expect(e.quickAvail).toBe("IDLE");
    expect(e.state).toBe(s);
  });

  test("STILL IDLE — the viewer's own DESTROYED unit", () => {
    const s = arena();
    const e = econ(s, "destroyed", ALICE);
    expect(e.previewing).toBe(false);
    expect(e.quickAvail).toBe("IDLE");
    expect(e.state).toBe(s);
  });

  test("STILL IDLE — a unit that has already taken its turn", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "ready" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "ready" })).state;
    const e = econ(s, "ready", ALICE);
    expect(e.economyLive).toBe(false);
    expect(e.quickAvail).toBe("IDLE");
    expect(e.state).toBe(s);
  });

  test("STILL IDLE — a ready unit while SOMEONE ELSE is mid-turn", () => {
    let s = arena();
    // `foreign` is on the same (PC) side, so activating it makes `ready` `on_deck`, not `ready`.
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "foreign" })).state;
    const e = econ(s, "ready", ALICE);
    expect(e.economyLive).toBe(false);
    expect(e.quickAvail).toBe("IDLE");
    expect(e.state).toBe(s);
  });
});

describe("inspectorEconomy — the mid-turn read is unchanged", () => {
  test("an actually-activated unit reads its REAL budget, and no preview is taken", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "ready" })).state;
    const e = econ(s, "ready", ALICE);
    expect(e.isActiveActor).toBe(true);
    expect(e.previewing).toBe(false); // live, but NOT a preview — Phase 4's acknowledgement keys on this
    expect(e.economyLive).toBe(true);
    expect(e.quickAvail).toBe(`${ACTIONS_PER_TURN} LEFT`);
    expect(e.state).toBe(s); // `previewActivation` returns `state` for a non-`ready` unit
  });

  test("a PARTLY SPENT mid-turn budget still reads spent — the preview never launders it", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "ready" })).state;
    // Spend one Quick through the real reducer (Boost costs 1 AP of the 2-AP allotment), then
    // confirm the bar reports the drained budget rather than a fresh preview one. This is the
    // assertion that would go red if `inspectorEconomy` ever previewed an already-acting unit.
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "ready" })).state;
    const e = econ(s, "ready", ALICE);
    expect(e.ap).toBe(ACTIONS_PER_TURN - 1);
    expect(e.quickOpen).toBe(true);
    expect(e.quickAvail).toBe(`${ACTIONS_PER_TURN - 1} LEFT`);
    // The FULL column correctly closes — a Full needs the whole allotment.
    expect(e.fullOpen).toBe(false);
    expect(e.fullAvail).toBe("SPENT");
  });
});

describe("boostBlockReason — the one row whose gesture can fail to reach the wire (3.1)", () => {
  test("a ready mech's BOOST row is LIVE — 3.1's leading `activate_unit` is what makes it sendable", () => {
    const s = arena();
    const e = econ(s, "ready", ALICE);
    // Until 3.1 this row was greyed with "activate this unit's turn first", because a bare `boost`
    // is refused by the local reducer and `RemoteController.dispatch` never sends a locally-
    // rejected command (D7). The row now dispatches `activate_unit` + `boost` as two ordinary
    // commands (`withLeadingActivation`), so there is nothing left to warn about.
    expect(boostBlockReason(e, "boost")).toBeNull();
    // …and every intent-backed row stays unblocked, exactly as before (the room folds for those).
    for (const row of ["skirmish", "barrage", "overcharge", "hide", "disengage", "ram", "stabilize"]) {
      expect(boostBlockReason(e, row)).toBeNull();
    }
  });

  test("mid-turn, BOOST is not blocked either — the live set is `economyLive`, both halves of it", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "ready" })).state;
    expect(boostBlockReason(econ(s, "ready", ALICE), "boost")).toBeNull();
  });

  test("STILL BLOCKED — every off-turn case 3.1 does NOT make sendable is greyed with a reason", () => {
    // The paired opposite, and the reason this function survived 3.1 rather than being deleted:
    // none of these can be activated, so their gesture is a bare `boost` the local reducer refuses
    // and the controller never sends. `is-unavail` is opacity only — not `pointer-events` — so
    // without a reason each of these is a silently dead click, which is the pre-existing defect
    // 2.2 closed.
    const s = arena();
    const blocked = "this unit can't Boost right now";
    expect(boostBlockReason(econ(s, "hostile", ALICE), "boost")).toContain(blocked); // off side
    expect(boostBlockReason(econ(s, "ready", BOB), "boost")).toContain(blocked); // not the viewer's
    expect(boostBlockReason(econ(s, "destroyed", ALICE), "boost")).toContain(blocked); // not able
  });

  test("STILL BLOCKED — a ready unit the viewer controls while SOMEBODY ELSE is mid-turn", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "foreign" })).state;
    // `perUnitState` reads `waiting`, not `ready`, so no activation would be folded and the bare
    // `boost` would be refused — this is exactly the race 3.2's rejection coalescing reports on
    // when it is lost on the wire instead of seen locally.
    expect(boostBlockReason(econ(s, "ready", ALICE), "boost")).toContain("this unit can't Boost right now");
  });
});

describe("chooserEconomy — the Barrage / Full Tech choosers go live pre-activation (2.3)", () => {
  test("handed the ECONOMY state, a ready mech's chooser opens; handed the RAW state, it still refuses", () => {
    const s = arena();
    const economy = econ(s, "ready", ALICE);

    // What the host body now passes (`state={economy.state}`): the chooser's Full-action gate opens,
    // so the weapon cards render instead of the "ACTIVATE this mech's turn to Barrage." empty state.
    const live = chooserEconomy(economy.state, "ready");
    expect(live.turnOpen).toBe(true);
    expect(live.budgetActions).toBe(ACTIONS_PER_TURN);
    expect(live.fullAvailable).toBe(true);

    // STILL REFUSED, same fixture, same unit — the raw state the chooser used to be handed. This is
    // the pairing that stops the assertion above passing against a chooser hardcoded open.
    const raw = chooserEconomy(s, "ready");
    expect(raw.turnOpen).toBe(false);
    expect(raw.budgetActions).toBe(0);
    expect(raw.fullAvailable).toBe(false);
  });

  test("STILL REFUSED — the economy state of a viewer who does not control the mech is the raw state", () => {
    const s = arena();
    const bobs = chooserEconomy(econ(s, "ready", BOB).state, "ready");
    expect(bobs.turnOpen).toBe(false);
    expect(bobs.fullAvailable).toBe(false);
  });

  test("a weapon CARD actually classifies armable pre-activation, and blocked without the preview", () => {
    // The render-visible end of 2.3: `classifyBarrageSlot` is what greys each card, and it is the
    // real exported classifier the chooser calls per weapon — not a re-derivation.
    let s = emptyEncounter("e", "e");
    const armed = unit("ready", {
      controllerSlotId: ALICE,
      base: {
        ...unit("x").base,
        weapons: [{ id: "rifle", name: "rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
        mounts: [{ type: "Main", slots: [{ weaponInstanceId: "rifle" }] }],
      },
    });
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: armed })).state;
    const c = s.combatants["ready"]!;
    const weapon = c.base.weapons![0]!;
    const economy = econ(s, "ready", ALICE);

    const slot = (state: EncounterState, fullAvailable: boolean) =>
      classifyBarrageSlot({ weapon, combatant: c, state, fired: [], mounts: [mountKeyOf(c.base.mounts, weaponInstanceKey(weapon))], midAttack: false, fullAvailable });

    expect(slot(economy.state, chooserEconomy(economy.state, "ready").fullAvailable)).toBe("armable");
    expect(slot(s, chooserEconomy(s, "ready").fullAvailable)).toBe("blocked");
  });

  test("STILL REFUSED — a genuinely mid-turn mech whose Full action is already spent", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "ready" })).state;
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "ready" })).state;
    const e = chooserEconomy(econ(s, "ready", ALICE).state, "ready");
    // The turn IS open — this is not the activation wall — but a Full needs the whole allotment.
    expect(e.turnOpen).toBe(true);
    expect(e.fullAvailable).toBe(false);
  });
});

/**
 * `projects/pre-activation-affordances.md` **2.5** — the generic `InspectorBody`'s action bar.
 *
 * That body serves `kind` ∈ object / deployable / drone / mine, and it rendered
 * {@link InspectorActionBar} behind the GM-inclusive `canControl` **alone**: Skirmish disabled only
 * on an empty candidate list, Activate never disabled at all. A drone's `controllerSlotId` derives
 * from its deployer, so a **player** can own one and press them — and the room's disposition
 * **rejects** exactly that caller, because a non-actor has no `perUnitState` entry and so can never
 * be `"ready"`. Latent rather than live today (no shipped drone carries a weapon), closed because
 * the client should not offer a button the server will refuse.
 */
describe("genericActionBarBlockReason — the generic body's action bar (2.5)", () => {
  /** A player-owned drone: a `Combatant` that is a character but never an actor. */
  function droneArena(): EncounterState {
    let s = emptyEncounter("e", "e");
    const drone: Combatant = {
      id: "drone",
      kind: "drone",
      name: "drone",
      base: { allegiance: "pc", maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 1 },
      current: { hp: 5, heat: 0 },
      statuses: [],
      pos: null,
      controllerSlotId: ALICE,
    };
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: drone })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: unit("ready", { controllerSlotId: ALICE }) })).state;
    return s;
  }

  const reason = (s: EncounterState, id: string, viewer: { actorId: string | null; isGm: boolean }) =>
    genericActionBarBlockReason({ state: s, combatant: s.combatants[id]!, actorId: viewer.actorId, isGm: viewer.isGm });

  test("a player pressing its OWN drone's buttons is told why, instead of getting a silent server reject", () => {
    const s = droneArena();
    // The premise the gate rests on, asserted rather than assumed: a drone is not an actor, so it
    // has no activation state at all and can never take the room's `ready ∧ controls` arm.
    expect(perUnitState(s)["drone"]).toBeUndefined();
    expect(reason(s, "drone", { actorId: ALICE, isGm: false })).not.toBeNull();
  });

  test("STILL LIVE — the GM's own view of that same drone (D2's documented wave-through escape)", () => {
    // The paired opposite, and the reason the gate is not just `economyLive`: a GM-attributed
    // press takes the room's wave-through arm and genuinely resolves. Greying it would remove a
    // GM adjudication capability that works today.
    const s = droneArena();
    expect(reason(s, "drone", { actorId: null, isGm: true })).toBeNull();
  });

  test("STILL LIVE — the `economyLive` arm is real, not decorative", () => {
    // No actor kind routes to the generic body today, so this arm is unreachable *there* — but it
    // is the shared vocabulary the bespoke bodies use, and pinning it here is what keeps the gate
    // from silently collapsing into a bare `isGm` if a kind ever becomes an actor. A ready mech the
    // viewer controls passes on `economyLive` alone, with `isGm` false.
    const s = droneArena();
    expect(reason(s, "ready", { actorId: ALICE, isGm: false })).toBeNull();
    // …and the same mech read by a viewer that does not control it is refused.
    expect(reason(s, "ready", { actorId: BOB, isGm: false })).not.toBeNull();
  });
});
