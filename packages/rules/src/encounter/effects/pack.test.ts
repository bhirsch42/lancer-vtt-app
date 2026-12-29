import { describe, expect, test } from "bun:test";
import { and, choice, modifier, not, onAttack, onHit, onStartTurn, onEndTurn, or, push, saveUnlessAlly, status, turnEnd, turnStart, UNTIL_REMOVED } from "./pack";
import { parseOverlayEntry } from "./schema";

describe("Layer-1 pack helpers build plain AST", () => {
  const ammo = choice("ammo", { thumper: "Thumper", mag: "Mag" });

  test("choice: choose lists every option in order, is() reads it back", () => {
    expect(ammo.choose({ mag: [push(1)] })).toEqual({
      op: "choose",
      prompt: "ammo",
      options: [
        { id: "thumper", label: "Thumper", effect: [] },
        { id: "mag", label: "Mag", effect: [{ op: "forced_move", target: "target", dist: 1, away_from: "attacker" }] },
      ],
    });
    expect(ammo.is("mag")).toEqual({ op: "chose", key: "ammo", value: "mag" });
    // @ts-expect-error — a misspelled option id is a compile error
    ammo.is("thumpr");
    // @ts-expect-error — so is one in choose()'s effects
    ammo.choose({ thumpr: [] });
  });

  test("status: add/remove/isOn default to self", () => {
    const s = status("Marked");
    expect(s.add()).toEqual({ op: "add_status", status: "Marked", target: "self" });
    expect(s.add("target", UNTIL_REMOVED)).toEqual({ op: "add_status", status: "Marked", target: "target", until: { kind: "until_removed" } });
    expect(s.remove()).toEqual({ op: "remove_status", status: "Marked", target: "self" });
    expect(and(s.isOn(), not(s.isOn("target")))).toEqual({
      op: "and",
      preds: [
        { op: "has_status", status: "Marked", who: "self" },
        { op: "not", pred: { op: "has_status", status: "Marked", who: "target" } },
      ],
    });
  });

  test("clauses: modifier/onAttack/onHit add the attack family and omit unset gates", () => {
    expect(modifier({ overrideDamageType: "energy" })).toEqual({ kind: "modifier", mod: { overrideDamageType: "energy" } });
    expect(modifier({ overrideDamageType: "energy" }, { when: ammo.is("mag"), match: { ranged: true } })).toEqual({
      kind: "modifier",
      condition: { op: "chose", key: "ammo", value: "mag" },
      match: { family: "attack", ranged: true },
      mod: { overrideDamageType: "energy" },
    });
    expect(onAttack({ phase: "declared" }, [], { name: "x", requiresOptIn: true })).toEqual({
      kind: "triggered",
      on: "attack",
      match: { family: "attack", phase: "declared" },
      name: "x",
      requiresOptIn: true,
      effect: [],
    });
    expect(onHit([push(2)], { match: { ranged: true } }).match).toEqual({ family: "attack", ranged: true, hit: true });
  });

  test("a helper-built entry passes the schema gate", () => {
    const entry = { id: "x", effects: [onAttack({ phase: "declared" }, [ammo.choose()]), onHit([push(1)], { when: ammo.is("thumper") })] };
    expect(parseOverlayEntry(entry).success).toBe(true);
  });
});

// ── npcs helpers ──

describe("npcs helpers build plain AST", () => {
  test("or: the sibling of and", () => {
    expect(or(status("A").isOn(), status("B").isOn("target"))).toEqual({
      op: "or",
      preds: [
        { op: "has_status", status: "A", who: "self" },
        { op: "has_status", status: "B", who: "target" },
      ],
    });
  });

  test("onStartTurn/onEndTurn: the family name carries the edge; unset condition omitted", () => {
    const flying = status("Flying");
    expect(onStartTurn([flying.add()])).toEqual({
      kind: "triggered",
      on: "start_turn",
      effect: [{ op: "add_status", status: "Flying", target: "self" }],
    });
    expect(onEndTurn([], { when: not(flying.isOn()), name: "x" })).toEqual({
      kind: "triggered",
      on: "end_turn",
      condition: { op: "not", pred: { op: "has_status", status: "Flying", who: "self" } },
      name: "x",
      effect: [],
    });
    expect(parseOverlayEntry({ id: "x", effects: [onStartTurn([flying.add()])] }).success).toBe(true);
  });
});

// ── gear helpers ──

describe("gear pack helpers", () => {
  test("turnEnd/turnStart build the turn-edge expiry", () => {
    expect(turnEnd("target")).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(turnStart("source")).toEqual({ kind: "turn", edge: "start", who: "source" });
  });

  test("saveUnlessAlly: the effect lands outright on an ally, on a failed save on a hostile", () => {
    const stun = [status("Stunned").add("target", turnEnd("target"))];
    const atom = saveUnlessAlly("engineering", stun);
    expect(atom).toEqual({
      op: "if",
      cond: { op: "hostile_to", who: "target", relativeTo: "self" },
      then: [{ op: "force_save", actor: "target", stat: "engineering", on_fail: stun }],
      else: stun,
    });
    expect(parseOverlayEntry({ id: "x", effects: [{ kind: "action", activation: "quick", effect: [atom] }] }).success).toBe(true);
  });
});
