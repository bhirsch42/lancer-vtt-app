/**
 * Headless proof for the GM control-assignment builders.
 *
 * Mirrors `disclosure.test.ts`'s discipline: every builder is proven by applying it through the
 * **real** `applyEncounter` reducer, not by asserting on the object literal it returns. A
 * builder test that only checks its own output shape proves the builder agrees with itself; the
 * question that matters is whether the server would accept it and what state results.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, controlsCombatant, hasFullView, type Combatant } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { setOwnerCommand, toggleGrantsCommand, grantsOf, assignmentStrandsUnit, controllersOf } from "./controlAssignment";

const GM = "gm";

function mech(id: string, owner: string | null, opts: { co?: string[]; view?: string[]; allegiance?: "pc" | "npc" } = {}): Combatant {
  const { co, view, allegiance = "pc" } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId: owner,
    ...(co === undefined ? {} : { coControllerSlotIds: co }),
    ...(view === undefined ? {} : { visibilityGrantSlotIds: view }),
  };
}

function arena(c: Combatant) {
  return unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: GM, combatant: c })).state;
}

describe("setOwnerCommand — reassign the owner of record", () => {
  test("hands a GM-owned unit to a player, through the real reducer", () => {
    const s = arena(mech("m1", null));
    const r = unwrap(applyEncounter(s, setOwnerCommand({ actorId: GM, combatantId: "m1", controllerSlotId: "alice" })));
    expect(r.state.combatants.m1!.controllerSlotId).toBe("alice");
    expect(controlsCombatant(r.state.combatants.m1!, "alice")).toBe(true);
  });

  test("hands it back to the GM", () => {
    const s = arena(mech("m1", "alice"));
    const r = unwrap(applyEncounter(s, setOwnerCommand({ actorId: GM, combatantId: "m1", controllerSlotId: null })));
    expect(r.state.combatants.m1!.controllerSlotId).toBeNull();
  });

  // The default that makes the panel honest: moving one seat is not disbanding the crew.
  test("leaves the co-drivers standing — a change of owner is not a disband", () => {
    const s = arena(mech("m1", "alice", { co: ["bob"] }));
    const r = unwrap(applyEncounter(s, setOwnerCommand({ actorId: GM, combatantId: "m1", controllerSlotId: "carol" })));
    expect(r.state.combatants.m1!.controllerSlotId).toBe("carol");
    expect(r.state.combatants.m1!.coControllerSlotIds).toEqual(["bob"]);
  });

  test("can flip the side in the same command, so a handed-over unit is not stranded", () => {
    const s = arena(mech("m1", null, { allegiance: "npc" }));
    const r = unwrap(
      applyEncounter(s, setOwnerCommand({ actorId: GM, combatantId: "m1", controllerSlotId: "alice", allegiance: "pc" })),
    );
    expect(r.state.combatants.m1!.controllerSlotId).toBe("alice");
    expect(r.state.combatants.m1!.base.allegiance).toBe("pc");
  });
});

describe("toggleGrantsCommand — CTRL and EYES, through the real reducer", () => {
  const toggle = (s: ReturnType<typeof arena>, id: string, grant: { slotId: string; axis: "both" | "control" | "view" }) =>
    unwrap(applyEncounter(s, toggleGrantsCommand({ actorId: GM, combatant: s.combatants[id]!, ...grant }))).state;

  test("the name chip grants BOTH on a GM-owned hostile, and moves neither owner nor side", () => {
    const s = arena(mech("foe", null, { allegiance: "npc" }));
    const after = toggle(s, "foe", { slotId: "alice", axis: "both" }).combatants.foe!;
    expect(controlsCombatant(after, "alice")).toBe(true);
    expect(hasFullView(after, "alice")).toBe(true);
    expect(after.controllerSlotId).toBeNull();
    expect(after.base.allegiance).toBe("npc");
  });

  test("the name chip revokes both when both are on", () => {
    const s = arena(mech("foe", null, { co: ["alice"], view: ["alice"], allegiance: "npc" }));
    const after = toggle(s, "foe", { slotId: "alice", axis: "both" }).combatants.foe!;
    expect(grantsOf(after, "alice")).toEqual({ control: false, view: false });
  });

  test("the name chip completes a half grant rather than revoking it", () => {
    const s = arena(mech("foe", null, { co: ["alice"], allegiance: "npc" }));
    const after = toggle(s, "foe", { slotId: "alice", axis: "both" }).combatants.foe!;
    expect(grantsOf(after, "alice")).toEqual({ control: true, view: true });
  });

  // `decisions/0179`: control and visibility are independent. Each chip moves only its own list.
  test("CTRL alone grants control without view — the decoupling the ruling requires", () => {
    const s = arena(mech("foe", null, { allegiance: "npc" }));
    const cmd = toggleGrantsCommand({ actorId: GM, combatant: s.combatants.foe!, slotId: "alice", axis: "control" });
    expect(cmd.visibilityGrantSlotIds).toBeUndefined(); // "leave alone" on the wire
    const after = unwrap(applyEncounter(s, cmd)).state.combatants.foe!;
    expect(controlsCombatant(after, "alice")).toBe(true);
    expect(hasFullView(after, "alice")).toBe(false);
  });

  test("EYES alone revokes view and leaves control standing", () => {
    const s = arena(mech("foe", null, { co: ["alice"], view: ["alice"], allegiance: "npc" }));
    const cmd = toggleGrantsCommand({ actorId: GM, combatant: s.combatants.foe!, slotId: "alice", axis: "view" });
    expect(cmd.coControllerSlotIds).toBeUndefined();
    const after = unwrap(applyEncounter(s, cmd)).state.combatants.foe!;
    expect(grantsOf(after, "alice")).toEqual({ control: true, view: false });
  });

  test("a grant to one slot leaves another slot's grants alone", () => {
    const s = arena(mech("foe", null, { co: ["bob"], view: ["bob"], allegiance: "npc" }));
    const after = toggle(s, "foe", { slotId: "alice", axis: "both" }).combatants.foe!;
    expect(controllersOf(after)).toEqual(["bob", "alice"]);
    expect(grantsOf(after, "bob")).toEqual({ control: true, view: true });
  });

  test("granting on a player-owned unit leaves the owner of record in place", () => {
    const s = arena(mech("m1", "alice"));
    const after = toggle(s, "m1", { slotId: "bob", axis: "both" }).combatants.m1!;
    expect(after.controllerSlotId).toBe("alice");
    expect(controllersOf(after)).toEqual(["alice", "bob"]);
  });

  test("round-trips: toggling the same axis twice returns to the starting lists", () => {
    const s = arena(mech("m1", "alice", { co: ["bob"], view: [] }));
    const once = toggle(s, "m1", { slotId: "carol", axis: "control" });
    const off = toggle(once, "m1", { slotId: "carol", axis: "control" }).combatants.m1!;
    expect(off.coControllerSlotIds).toEqual(["bob"]);
  });

  // The builders deliberately do not pre-normalize — that invariant has one home, the reducer.
  test("a CTRL grant to the OWNER is normalized away by the reducer, not the builder", () => {
    const s = arena(mech("m1", "alice"));
    const cmd = toggleGrantsCommand({ actorId: GM, combatant: s.combatants.m1!, slotId: "alice", axis: "control" });
    expect(cmd.coControllerSlotIds).toEqual(["alice"]); // the builder passes it through verbatim
    const r = unwrap(applyEncounter(s, cmd));
    expect(r.state.combatants.m1!.coControllerSlotIds).toEqual([]); // the reducer drops it
    expect(controlsCombatant(r.state.combatants.m1!, "alice")).toBe(true); // still the owner
  });

  test("every grant is undoable — the inverse restores both prior lists exactly", () => {
    const s = arena(mech("foe", null, { co: ["bob"], allegiance: "npc" }));
    const forward = unwrap(applyEncounter(s, toggleGrantsCommand({ actorId: GM, combatant: s.combatants.foe!, slotId: "alice", axis: "both" })));
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state.combatants.foe!.coControllerSlotIds).toEqual(["bob"]);
    expect(back.state.combatants.foe!.visibilityGrantSlotIds ?? []).toEqual([]);
    expect(controlsCombatant(back.state.combatants.foe!, "alice")).toBe(false);
    expect(hasFullView(back.state.combatants.foe!, "alice")).toBe(false);
  });
});

describe("assignmentStrandsUnit — the browser twin of the CLI's --side guard", () => {
  test("true when handing an npc-side unit to a player: it would never get a turn on their side", () => {
    expect(assignmentStrandsUnit({ combatant: mech("m1", null, { allegiance: "npc" }), slotId: "alice" })).toBe(true);
  });

  test("false when the unit is already pc-side", () => {
    expect(assignmentStrandsUnit({ combatant: mech("m1", null, { allegiance: "pc" }), slotId: "alice" })).toBe(false);
  });

  // Handing a unit back to the GM is never incoherent regardless of its side — the same
  // carve-out the CLI guard makes for `--gm`.
  test("false when handing back to the GM, whatever the side", () => {
    expect(assignmentStrandsUnit({ combatant: mech("m1", "alice", { allegiance: "npc" }), slotId: null })).toBe(false);
  });
});
