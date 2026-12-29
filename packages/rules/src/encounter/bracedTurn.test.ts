/**
 * Brace's price on the bracer's next turn (ll1-readiness 1.4). RAW Core p.73: "you cannot take
 * reactions until the end of your next turn and on that turn, you can only take one quick action –
 * you cannot OVERCHARGE, move normally, take full actions, or take free actions."
 *
 * Driven through the real reducer: `b` carries a `Braced` stamped on turn 0 (as the Brace reaction
 * stamps it), then activates. The walls are `checkBudget` (Full, free, a second Quick),
 * `checkOverchargeLegality`, the `boost` reducer and `move_token`. The controls are an unbraced
 * mech, and a `Braced` stamped on the turn in progress (an Overwatch Braced against mid-move),
 * which limits the bracer's following turn, not this one.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, boostBlocker, emptyEncounter, squareCell, type Combatant, type EncounterState, type StatusInstance } from "@lancer-vtt/domain";
import type { EncounterIntent } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { checkBudget, intentCost } from "./economy/cost";
import { checkOverchargeLegality } from "./economy/selfActions";

const braced = (appliedTurn: number): StatusInstance => ({ name: "Braced", expiry: { kind: "turn", edge: "end", who: "target" }, source: "b", appliedTurn });

function mech(id: string, statuses: StatusInstance[] = [], x = 0): Combatant {
  return {
    id,
    kind: "mech",
    name: id === "b" ? "Bracer" : id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: squareCell(x, 0),
  };
}

/** `b` activates with `statuses`; the first activation of the encounter runs at `turnOrdinal` 1. */
function bTurn(statuses: StatusInstance[]): EncounterState {
  let s = emptyEncounter("e", "e");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", [], 5) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("b", statuses) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "b" })).state;
}

const hide: EncounterIntent = { type: "request_hide", actor: "b" };
const search: EncounterIntent = { type: "request_search", actor: "b", target: "a" };
const stabilize: EncounterIntent = { type: "request_stabilize", actor: "b", primary: "cool" };
const overcharge: EncounterIntent = { type: "request_overcharge", actor: "b" };
const verdict = (s: EncounterState, intent: EncounterIntent) => checkBudget(s, intentCost(intent, undefined, s));

describe("Brace: the bracer's next turn allows one Quick action and nothing else", () => {
  test("the braced turn is real: the activation ran on a later turn than the stamp", () => {
    const s = bTurn([braced(0)]);
    expect(s.activation.turnOrdinal).not.toBe(0);
    expect(s.activation.turn.phase === "acting" && s.activation.turn.actor).toBe("b");
  });

  test("one Quick action is allowed", () => {
    expect(verdict(bTurn([braced(0)]), hide).ok).toBe(true);
  });

  test("a second Quick action is refused, and says why", () => {
    let s = bTurn([braced(0)]);
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1 })).state;
    const v = verdict(s, search);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("Bracer Braced last turn, so this turn it can take only one Quick action (RAW p.73) — it has already taken it");
  });

  test("a Full action is refused", () => {
    const v = verdict(bTurn([braced(0)]), stabilize);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no Full actions");
  });

  test("Overcharge (a free action) is refused at both walls", () => {
    const s = bTurn([braced(0)]);
    const v = verdict(s, overcharge);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no free actions, Protocols or Overcharge");
    const oc = checkOverchargeLegality(s, { type: "request_overcharge", actor: "b" });
    expect(oc.ok).toBe(false);
  });

  test("no standard move: the turn mints 0 move, a move_token is refused with the reason, and Boost is refused", () => {
    const s = bTurn([braced(0)]);
    expect(s.activation.turn.phase === "acting" && s.activation.turn.budget.move).toBe(0);
    const moved = applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "b", to: squareCell(1, 0) });
    expect(moved.ok).toBe(false);
    if (!moved.ok) expect(moved.error.message).toContain("Braced last turn and can't move normally");
    expect(boostBlocker(s, s.combatants.b!)?.kind).toBe("braced");
  });

  test("control: an unbraced mech takes a Full action, Overcharges, moves and Boosts", () => {
    const s = bTurn([]);
    expect(verdict(s, stabilize).ok).toBe(true);
    expect(verdict(s, overcharge).ok).toBe(true);
    expect(s.activation.turn.phase === "acting" && s.activation.turn.budget.move).toBe(4);
    expect(boostBlocker(s, s.combatants.b!)).toBeNull();
  });

  test("control: a Braced stamped on THIS turn (Overwatch Braced mid-move) does not limit this turn", () => {
    let s = bTurn([]);
    // A GM-applied Braced takes the RAW default, stamped with the live turn (`rawStatusDefaults`).
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: "gm", combatantId: "b", status: "Braced" })).state;
    expect(s.combatants.b!.statuses.find((x) => x.name === "Braced")?.appliedTurn).toBe(s.activation.turnOrdinal);
    expect(verdict(s, stabilize).ok).toBe(true);
    expect(boostBlocker(s, s.combatants.b!)).toBeNull();
  });
});
