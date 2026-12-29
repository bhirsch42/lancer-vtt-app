/**
 * `set_controller` tests. Covers the
 * GM-only manual-tier reassignment command: writing `controllerSlotId` (on `Combatant`) and
 * optionally `allegiance` (on `CombatantBase`) together, the lossless symmetric inverse
 * (including the "never touched allegiance" case), the permission gate, and the unknown-id
 * reject.
 *
 * Mirrors `setDisclosure.test.ts`'s shape (same GM-only, self-restoring-inverse family).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter } from "./reducer";
import { canIssueEncounter } from "../permissions";
import { unwrap } from "@lancer-vtt/shared";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import { controlsCombatant, hasFullView, type Combatant, type EncounterState, type Side } from "./types";
import type { SetControllerCommand } from "./commands";

const GM = "gm";
const PLAYER = "p-1";
const OTHER_PLAYER = "p-2";

function mech(id: string, controllerSlotId: string | null = null, allegiance: Side = "pc"): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      allegiance,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return s;
}

function setController(id: string, controllerSlotId: string | null, allegiance?: Side): SetControllerCommand {
  return { type: "set_controller", actorId: GM, combatantId: id, controllerSlotId, allegiance };
}

describe("set_controller — reassigning controllerSlotId", () => {
  test("hands a GM-owned combatant to a player slot", () => {
    const s = arena(mech("A", null));
    const { state } = unwrap(applyEncounter(s, setController("A", PLAYER)));
    expect(state.combatants.A!.controllerSlotId).toBe(PLAYER);
  });

  test("reassigns from one player slot to another", () => {
    const s = arena(mech("A", PLAYER));
    const { state } = unwrap(applyEncounter(s, setController("A", OTHER_PLAYER)));
    expect(state.combatants.A!.controllerSlotId).toBe(OTHER_PLAYER);
  });

  test("null hands a player-controlled combatant back to the GM", () => {
    const s = arena(mech("A", PLAYER));
    const { state } = unwrap(applyEncounter(s, setController("A", null)));
    expect(state.combatants.A!.controllerSlotId).toBe(null);
  });

  test("unknown combatant id is rejected", () => {
    const s = arena(mech("A"));
    expect(() => unwrap(applyEncounter(s, setController("ZZZ", PLAYER)))).toThrow();
  });
});

describe("set_controller — the allegiance half", () => {
  test("setting controller AND allegiance together writes both", () => {
    const s = arena(mech("A", null, "npc"));
    const { state } = unwrap(applyEncounter(s, setController("A", PLAYER, "pc")));
    expect(state.combatants.A!.controllerSlotId).toBe(PLAYER);
    expect(state.combatants.A!.base.allegiance).toBe("pc");
  });

  test("omitted allegiance leaves the combatant's current side untouched", () => {
    const s = arena(mech("A", null, "npc"));
    const { state } = unwrap(applyEncounter(s, setController("A", PLAYER)));
    expect(state.combatants.A!.controllerSlotId).toBe(PLAYER);
    expect(state.combatants.A!.base.allegiance).toBe("npc");
  });

  test("enum guard: an unknown allegiance is rejected", () => {
    const s = arena(mech("A"));
    const bad = { type: "set_controller", actorId: GM, combatantId: "A", controllerSlotId: PLAYER, allegiance: "faction" } as unknown as SetControllerCommand;
    expect(() => unwrap(applyEncounter(s, bad))).toThrow();
  });
});

describe("set_controller — lossless symmetric inverse round-trip", () => {
  test("apply → invert restores both prior values exactly (controller only)", () => {
    const s = arena(mech("A", null, "pc"));
    const forward = unwrap(applyEncounter(s, setController("A", PLAYER)));
    expect(forward.inverse.type).toBe("set_controller");
    expect(forward.inverse).toEqual(setController("A", null));
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("apply → invert restores both prior values exactly (controller + allegiance together)", () => {
    const s = arena(mech("A", null, "npc"));
    const forward = unwrap(applyEncounter(s, setController("A", PLAYER, "pc")));
    expect(forward.inverse).toEqual(setController("A", null, "npc"));
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("the never-touched-allegiance case: an omitted allegiance inverts to an omitted allegiance, not the prior value stamped explicitly", () => {
    const s = arena(mech("A", null, "npc"));
    const forward = unwrap(applyEncounter(s, setController("A", PLAYER)));
    // The inverse must NOT carry `allegiance` at all — the forward command never touched
    // it, so the inverse mustn't either (mirrors set_disclosure's "never set" discipline).
    expect(forward.inverse).toEqual(setController("A", null));
    expect((forward.inverse as SetControllerCommand).allegiance).toBeUndefined();
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("undo then redo round-trips both ways via the history", () => {
    const h = new EncounterHistory({ state: arena(mech("A", null, "npc")) });
    const before = h.state;
    h.applyCommand(setController("A", PLAYER, "pc"), GM);
    expect(h.state.combatants.A!.controllerSlotId).toBe(PLAYER);
    expect(h.state.combatants.A!.base.allegiance).toBe("pc");

    h.undo(GM);
    expect(h.state).toEqual(before);

    h.redo(GM);
    expect(h.state.combatants.A!.controllerSlotId).toBe(PLAYER);
    expect(h.state.combatants.A!.base.allegiance).toBe("pc");
  });
});

describe("set_controller — a drone's allegiance is a spawn snapshot, not live-tracked (invariant #1, unit-control-assignment 1.4)", () => {
  // Mirrors `spawnDrone`'s own shape (packages/rules/src/encounter/spawn.ts): a
  // drone's `base.allegiance` is stamped ONCE at spawn from the deploying player's
  // `controllerSlotId` (set slot → "pc", null → "npc") — never re-derived by
  // `sideOf`, which just reads `base.allegiance` back.
  function drone(id: string, controllerSlotId: string | null, allegiance: Side): Combatant {
    return {
      id,
      kind: "drone",
      name: id,
      base: {
        maxHp: 5,
        armor: 0,
        evasion: 10,
        edef: 8,
        speed: 0,
        size: 0.5,
        allegiance,
      },
      current: { hp: 5 },
      statuses: [],
      controllerSlotId,
    };
  }

  test("reassigning a drone's controller WITHOUT allegiance leaves its spawn-stamped allegiance stale — the reducer never auto-re-derives it", () => {
    // Spawned under PLAYER's control, allegiance stamped "pc" to match.
    const s = arena(drone("D", PLAYER, "pc"));
    // The GM hands it to a different player, but doesn't correct the side.
    const { state } = unwrap(applyEncounter(s, setController("D", OTHER_PLAYER)));
    expect(state.combatants.D!.controllerSlotId).toBe(OTHER_PLAYER);
    // Allegiance did NOT follow the reassignment — it's a snapshot, now stale on
    // purpose (mirrors the command's documented "omitted allegiance means leave
    // it alone" discipline, which the lossless inverse depends on).
    expect(state.combatants.D!.base.allegiance).toBe("pc");
  });

  test("the GM corrects a stale drone allegiance by supplying it explicitly in the SAME set_controller command", () => {
    const s = arena(drone("D", PLAYER, "pc"));
    // Hand back to the GM AND flip the side, in one command.
    const { state } = unwrap(applyEncounter(s, setController("D", null, "npc")));
    expect(state.combatants.D!.controllerSlotId).toBe(null);
    expect(state.combatants.D!.base.allegiance).toBe("npc");
  });

  test("apply → invert restores the drone's ORIGINAL (now-stale) allegiance too — the inverse never re-derives it either", () => {
    const s = arena(drone("D", PLAYER, "pc"));
    const forward = unwrap(applyEncounter(s, setController("D", OTHER_PLAYER)));
    expect(forward.state.combatants.D!.base.allegiance).toBe("pc"); // stale, unchanged
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });
});

describe("set_controller — GM-only at the permission gate", () => {
  test("a GM may issue it", () => {
    const s = arena(mech("A"));
    expect(canIssueEncounter({ command: setController("A", PLAYER), actorId: GM, role: "gm", state: s })).toBe(true);
  });

  test("a player is denied, even for a combatant it already controls", () => {
    const s = arena(mech("A", PLAYER));
    expect(
      canIssueEncounter({ command: setController("A", PLAYER), actorId: PLAYER, role: "player", state: s }),
    ).toBe(false);
  });

  test("a player is denied when reassigning to itself", () => {
    const s = arena(mech("A", null));
    expect(
      canIssueEncounter({ command: setController("A", PLAYER), actorId: PLAYER, role: "player", state: s }),
    ).toBe(false);
  });

  test("an actor with no slot (undefined role) is denied", () => {
    const s = arena(mech("A"));
    expect(
      canIssueEncounter({ command: setController("A", PLAYER), actorId: "stray", role: undefined, state: s }),
    ).toBe(false);
  });
});

/**
 * Shared control — the co-controller list. The carrier is a scalar **owner of record** plus an
 * additive **co-driver list**, not a single flat list; these pin the reducer half (the write, the
 * normalization, and the lossless inverse under the omitted-field discipline). The gate
 * half cannot be proven at this tier — it needs two genuinely-verified player identities,
 * so it lives in `backend/src/ownershipGate.integration.test.ts` over real ws.
 */
function withCo(id: string, controllerSlotId: string | null, co: string[]): Combatant {
  return { ...mech(id, controllerSlotId), coControllerSlotIds: co };
}

function setCo(
  id: string,
  controllerSlotId: string | null,
  coControllerSlotIds?: string[],
): SetControllerCommand {
  return {
    type: "set_controller",
    actorId: GM,
    combatantId: id,
    controllerSlotId,
    ...(coControllerSlotIds === undefined ? {} : { coControllerSlotIds }),
  };
}

describe("set_controller — the co-controller list (C1)", () => {
  test("grants a co-driver alongside the owner of record", () => {
    const s = arena(mech("A", PLAYER));
    const r = unwrap(applyEncounter(s, setCo("A", PLAYER, [OTHER_PLAYER])));
    expect(r.state.combatants.A!.controllerSlotId).toBe(PLAYER);
    expect(r.state.combatants.A!.coControllerSlotIds).toEqual([OTHER_PLAYER]);
  });

  test("controlsCombatant sees the owner AND every co-driver, and nobody else", () => {
    const s = arena(withCo("A", PLAYER, [OTHER_PLAYER]));
    const c = s.combatants.A!;
    expect(controlsCombatant(c, PLAYER)).toBe(true);
    expect(controlsCombatant(c, OTHER_PLAYER)).toBe(true);
    expect(controlsCombatant(c, "p-3")).toBe(false);
  });

  /**
   * A shape that is legal and useful rather than a bug to guard against: RAW's
   * player-nominated allied NPC (Core p.60) is exactly "the GM owns it of record, the
   * players drive it." It is also what keeps `pcCountFor` counting distinct owners rather
   * than inflating party size per co-driver.
   */
  test("a GM-owned unit with a non-empty co-list is legal — not rejected", () => {
    const s = arena(mech("A", null));
    const r = unwrap(applyEncounter(s, setCo("A", null, [PLAYER, OTHER_PLAYER])));
    expect(r.state.combatants.A!.controllerSlotId).toBeNull();
    expect(r.state.combatants.A!.coControllerSlotIds).toEqual([PLAYER, OTHER_PLAYER]);
    expect(controlsCombatant(r.state.combatants.A!, PLAYER)).toBe(true);
  });

  // Normalization is the reducer's job, so `controllersOf` can never see a
  // duplicate and `controlsCombatant` can never double-count.
  test("normalizes: dedupes the co-list", () => {
    const s = arena(mech("A", null));
    const r = unwrap(applyEncounter(s, setCo("A", null, [PLAYER, OTHER_PLAYER, PLAYER])));
    expect(r.state.combatants.A!.coControllerSlotIds).toEqual([PLAYER, OTHER_PLAYER]);
  });

  test("normalizes: drops the owner of record from the co-list", () => {
    const s = arena(mech("A", null));
    const r = unwrap(applyEncounter(s, setCo("A", PLAYER, [PLAYER, OTHER_PLAYER])));
    expect(r.state.combatants.A!.controllerSlotId).toBe(PLAYER);
    expect(r.state.combatants.A!.coControllerSlotIds).toEqual([OTHER_PLAYER]);
  });

  // Normalization keys on the command's NEW owner, not the combatant's old one — a single
  // command can move both in one breath, and the invariant is about the resulting state.
  test("normalizes against the NEW owner when one command moves both", () => {
    const s = arena(withCo("A", PLAYER, [OTHER_PLAYER]));
    const r = unwrap(applyEncounter(s, setCo("A", OTHER_PLAYER, [PLAYER, OTHER_PLAYER])));
    expect(r.state.combatants.A!.controllerSlotId).toBe(OTHER_PLAYER);
    expect(r.state.combatants.A!.coControllerSlotIds).toEqual([PLAYER]);
  });

  // No implicit clearing. Omitted means omitted, exactly as `allegiance` behaves.
  test("reassigning the owner does NOT silently drop the co-list", () => {
    const s = arena(withCo("A", PLAYER, [OTHER_PLAYER]));
    const r = unwrap(applyEncounter(s, setCo("A", null)));
    expect(r.state.combatants.A!.controllerSlotId).toBeNull();
    expect(r.state.combatants.A!.coControllerSlotIds).toEqual([OTHER_PLAYER]);
  });

  test("an explicit empty list clears the co-list — distinct from omitting the field", () => {
    const s = arena(withCo("A", PLAYER, [OTHER_PLAYER]));
    const r = unwrap(applyEncounter(s, setCo("A", PLAYER, [])));
    expect(r.state.combatants.A!.coControllerSlotIds).toEqual([]);
    expect(controlsCombatant(r.state.combatants.A!, OTHER_PLAYER)).toBe(false);
  });

  test("the inverse omits the co-list when the forward command never touched it", () => {
    const s = arena(withCo("A", PLAYER, [OTHER_PLAYER]));
    const forward = unwrap(applyEncounter(s, setCo("A", null)));
    expect((forward.inverse as SetControllerCommand).coControllerSlotIds).toBeUndefined();
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("the inverse losslessly restores a replaced co-list", () => {
    const s = arena(withCo("A", PLAYER, [OTHER_PLAYER]));
    const forward = unwrap(applyEncounter(s, setCo("A", PLAYER, ["p-3", "p-4"])));
    expect(forward.state.combatants.A!.coControllerSlotIds).toEqual(["p-3", "p-4"]);
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  /**
   * The wrinkle `allegiance`'s inverse discipline does not have. A combatant that never
   * had a co-list reads `undefined`, and for an OPTIONAL field "restore undefined" and
   * "leave alone" are spelled the same way — by omitting it. Omitting would therefore
   * leave the granted co-list standing, so the inverse carries an explicit `[]` instead.
   * This is the case a naive copy of `allegiance`'s pattern gets wrong.
   */
  test("granting a co-list where there was none inverts to an explicit empty list", () => {
    const s = arena(mech("A", PLAYER));
    expect(s.combatants.A!.coControllerSlotIds).toBeUndefined();
    const forward = unwrap(applyEncounter(s, setCo("A", PLAYER, [OTHER_PLAYER])));
    expect((forward.inverse as SetControllerCommand).coControllerSlotIds).toEqual([]);
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(controlsCombatant(back.state.combatants.A!, OTHER_PLAYER)).toBe(false);
  });

  test("undo then redo round-trips a co-list grant via the history", () => {
    const h = new EncounterHistory({ state: arena(mech("A", PLAYER)) });
    h.applyCommand(setCo("A", PLAYER, [OTHER_PLAYER]), GM);
    expect(controlsCombatant(h.state.combatants.A!, OTHER_PLAYER)).toBe(true);

    h.undo(GM);
    expect(controlsCombatant(h.state.combatants.A!, OTHER_PLAYER)).toBe(false);

    h.redo(GM);
    expect(controlsCombatant(h.state.combatants.A!, OTHER_PLAYER)).toBe(true);
  });

  test("stays GM-only — a co-driver cannot re-grant control of its own shared unit", () => {
    const s = arena(withCo("A", PLAYER, [OTHER_PLAYER]));
    expect(
      canIssueEncounter({
        command: setCo("A", PLAYER, [OTHER_PLAYER, "p-3"]),
        actorId: OTHER_PLAYER,
        role: "player",
        state: s,
      }),
    ).toBe(false);
  });

  /**
   * The spawn forge-proof. With a scalar controller "does S control it" and "will S own it"
   * coincide; under co-control they diverge, and a spawn gate asks the latter — otherwise a
   * player could create a unit owned by ANOTHER slot just by listing itself as a co-driver.
   */
  test("the add_combatant forge-proof checks OWNERSHIP, not co-control membership", () => {
    const s = arena();
    const forged = withCo("B", OTHER_PLAYER, [PLAYER]);
    expect(
      canIssueEncounter({
        command: { type: "add_combatant", actorId: PLAYER, combatant: forged },
        actorId: PLAYER,
        role: "player",
        state: s,
      }),
    ).toBe(false);
    // The control: the same player spawning a unit it genuinely owns still passes.
    expect(
      canIssueEncounter({
        command: { type: "add_combatant", actorId: PLAYER, combatant: withCo("B", PLAYER, [OTHER_PLAYER]) },
        actorId: PLAYER,
        role: "player",
        state: s,
      }),
    ).toBe(true);
  });
});

/**
 * The visibility grant — `visibilityGrantSlotIds`, `decisions/0179` (developer ruling point
 * 6, 2026-09-19): **visibility is not derived from control.** These pin the reducer half —
 * the write, the deliberately-asymmetric normalization (deduped, owner NOT dropped), and the
 * lossless inverse under the same omitted-field discipline the co-list uses.
 *
 * The *effect* of the grant — a view-only grantee seeing a concealed or masked unit, and a
 * control-only grantee seeing NEITHER — is pinned one layer up in `projection.test.ts`'s
 * `hasFullView` block, because that is where the predicate is actually consulted.
 */
function withView(id: string, controllerSlotId: string | null, view: string[]): Combatant {
  return { ...mech(id, controllerSlotId), visibilityGrantSlotIds: view };
}

function setView(
  id: string,
  controllerSlotId: string | null,
  visibilityGrantSlotIds?: string[],
): SetControllerCommand {
  return {
    type: "set_controller",
    actorId: GM,
    combatantId: id,
    controllerSlotId,
    ...(visibilityGrantSlotIds === undefined ? {} : { visibilityGrantSlotIds }),
  };
}

describe("set_controller — the visibility grant list (G.1, decisions/0179)", () => {
  test("grants a view without touching the co-list or the owner of record", () => {
    const s = arena(mech("A", null));
    const r = unwrap(applyEncounter(s, setView("A", null, [PLAYER])));
    expect(r.state.combatants.A!.visibilityGrantSlotIds).toEqual([PLAYER]);
    expect(r.state.combatants.A!.controllerSlotId).toBeNull();
    // The decoupling, at the carrier: a view grant confers no control.
    expect(r.state.combatants.A!.coControllerSlotIds).toBeUndefined();
    expect(controlsCombatant(r.state.combatants.A!, PLAYER)).toBe(false);
    expect(hasFullView(r.state.combatants.A!, PLAYER)).toBe(true);
  });

  test("the two lists are independent — a control grant confers no view, in the same state", () => {
    const s = arena(mech("A", null));
    const r = unwrap(
      applyEncounter(s, {
        type: "set_controller",
        actorId: GM,
        combatantId: "A",
        controllerSlotId: null,
        coControllerSlotIds: [PLAYER],
        visibilityGrantSlotIds: [OTHER_PLAYER],
      }),
    );
    const c = r.state.combatants.A!;
    expect(controlsCombatant(c, PLAYER)).toBe(true);
    expect(hasFullView(c, PLAYER)).toBe(false);
    expect(controlsCombatant(c, OTHER_PLAYER)).toBe(false);
    expect(hasFullView(c, OTHER_PLAYER)).toBe(true);
  });

  test("normalizes: dedupes the view list", () => {
    const s = arena(mech("A", null));
    const r = unwrap(applyEncounter(s, setView("A", null, [PLAYER, OTHER_PLAYER, PLAYER])));
    expect(r.state.combatants.A!.visibilityGrantSlotIds).toEqual([PLAYER, OTHER_PLAYER]);
  });

  /**
   * The one place this list's normalization deliberately DIFFERS from the co-list's (G-D2).
   * The co-list drops the owner of record because a co-driver entry naming the owner is a
   * double-count; the view list keeps it, because the owner already sees via `hasFullView`'s
   * other branch (so the entry is harmless) and dropping it would silently strip a player's
   * view the instant a later `set_controller` re-homed the unit away from them.
   */
  test("normalizes: does NOT drop the owner of record from the view list — and that matters on a re-home", () => {
    const s = arena(mech("A", PLAYER));
    const granted = unwrap(applyEncounter(s, setView("A", PLAYER, [PLAYER, OTHER_PLAYER])));
    expect(granted.state.combatants.A!.visibilityGrantSlotIds).toEqual([PLAYER, OTHER_PLAYER]);
    // Re-home away from PLAYER without touching the lists: PLAYER keeps the view it was
    // explicitly granted, which a co-list-style owner-drop would have thrown away.
    const rehomed = unwrap(applyEncounter(granted.state, setView("A", OTHER_PLAYER)));
    expect(hasFullView(rehomed.state.combatants.A!, PLAYER)).toBe(true);
  });

  test("re-homing the owner does NOT silently drop the view list", () => {
    const s = arena(withView("A", PLAYER, [OTHER_PLAYER]));
    const r = unwrap(applyEncounter(s, setView("A", null)));
    expect(r.state.combatants.A!.visibilityGrantSlotIds).toEqual([OTHER_PLAYER]);
  });

  test("an explicit empty list revokes every view grant — distinct from omitting the field", () => {
    const s = arena(withView("A", null, [PLAYER, OTHER_PLAYER]));
    const r = unwrap(applyEncounter(s, setView("A", null, [])));
    expect(r.state.combatants.A!.visibilityGrantSlotIds).toEqual([]);
    expect(hasFullView(r.state.combatants.A!, PLAYER)).toBe(false);
  });

  test("the inverse omits the view list when the forward command never touched it", () => {
    const s = arena(withView("A", PLAYER, [OTHER_PLAYER]));
    const forward = unwrap(applyEncounter(s, setView("A", null)));
    expect((forward.inverse as SetControllerCommand).visibilityGrantSlotIds).toBeUndefined();
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("the inverse losslessly restores a replaced view list", () => {
    const s = arena(withView("A", PLAYER, [OTHER_PLAYER]));
    const forward = unwrap(applyEncounter(s, setView("A", PLAYER, ["p-3", "p-4"])));
    expect(forward.state.combatants.A!.visibilityGrantSlotIds).toEqual(["p-3", "p-4"]);
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  /**
   * The co-list's wrinkle, verbatim: for an OPTIONAL field "restore undefined" and "leave
   * alone" are both spelled by omitting it, so granting a view where there was none must
   * invert to an explicit `[]` — otherwise the grant survives its own undo.
   */
  test("granting a view where there was none inverts to an explicit empty list", () => {
    const s = arena(mech("A", null));
    expect(s.combatants.A!.visibilityGrantSlotIds).toBeUndefined();
    const forward = unwrap(applyEncounter(s, setView("A", null, [PLAYER])));
    expect((forward.inverse as SetControllerCommand).visibilityGrantSlotIds).toEqual([]);
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(hasFullView(back.state.combatants.A!, PLAYER)).toBe(false);
  });

  /**
   * The prior state carries BOTH lists already, deliberately: the `undefined → []`
   * approximation the two inverses make (pinned in its own test just above, and in the
   * co-list's) means a combatant that never had a list comes back carrying an explicit empty
   * one, so a deep round-trip equality has to start from a state where both lists exist.
   */
  test("a full round trip: owner + co-list + view list in ONE command, inverted losslessly", () => {
    const s = arena({ ...withCo("A", PLAYER, ["p-3"]), visibilityGrantSlotIds: ["p-4"] });
    const forward = unwrap(
      applyEncounter(s, {
        type: "set_controller",
        actorId: GM,
        combatantId: "A",
        controllerSlotId: OTHER_PLAYER,
        allegiance: "npc",
        coControllerSlotIds: [PLAYER],
        visibilityGrantSlotIds: [PLAYER, OTHER_PLAYER],
      }),
    );
    const c = forward.state.combatants.A!;
    expect(c.controllerSlotId).toBe(OTHER_PLAYER);
    expect(c.base.allegiance).toBe("npc");
    expect(c.coControllerSlotIds).toEqual([PLAYER]);
    expect(c.visibilityGrantSlotIds).toEqual([PLAYER, OTHER_PLAYER]);
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state).toEqual(s);
  });

  test("undo then redo round-trips a view grant via the history", () => {
    const h = new EncounterHistory({ state: arena(mech("A", null)) });
    h.applyCommand(setView("A", null, [PLAYER]), GM);
    expect(hasFullView(h.state.combatants.A!, PLAYER)).toBe(true);

    h.undo(GM);
    expect(hasFullView(h.state.combatants.A!, PLAYER)).toBe(false);

    h.redo(GM);
    expect(hasFullView(h.state.combatants.A!, PLAYER)).toBe(true);
  });

  test("stays GM-only — a view grantee cannot re-grant a view of the unit it can see", () => {
    const s = arena(withView("A", null, [PLAYER]));
    expect(
      canIssueEncounter({
        command: setView("A", null, [PLAYER, OTHER_PLAYER]),
        actorId: PLAYER,
        role: "player",
        state: s,
      }),
    ).toBe(false);
  });
});
