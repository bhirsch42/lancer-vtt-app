/**
 * `on_miss` **spatial** decision round-trip — the DEFENDER's
 * carrier vector (t_ace:1's Acrobatics shape, mirrors `resolve.onMiss.test.ts`'s "on_miss gathers
 * the DEFENDER's frozen PILOT-EFFECT-borne handlers" fixture) firing a `move_self_toward_target
 * {toward:"chosen"}` reaction: no pre-recorded direction exists (unlike `resolveActivate`'s
 * `intent.toward`, submitted up front), so the resolver must halt with a SPATIAL `needs_decision`
 * (`answerKind: "direction"`) rather than the discrete `options:{id,label}[]` shape every other
 * decision uses, and the answered re-submit (`intent.reactionToward`) must land back in
 * `EffectContext.toward` for the re-run to complete deterministically.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved, type NeedsDecision } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/** The defender-owned pilot-effect fixture (Ace's carrier vector): on a miss, fly toward a chosen cell. */
const FX_ACE_STYLE_ACROBATICS: OverlayEntry = {
  id: "fx_test_ace_style_acrobatics",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: false },
      effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }],
    },
  ],
};

const PLAIN_WEAPON: WeaponProfile = {
  id: "mw_plain_toward",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type PlacedMechArgs = {
  id: string;
  pos: Combatant["pos"];
  over?: Partial<Combatant["base"]>;
  weapons?: WeaponProfile[];
};

function mech(args: PlacedMechArgs): Combatant {
  const { id, pos, over = {}, weapons = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function needsDecision(r: ReturnType<typeof resolve>): NeedsDecision {
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

/** A miss vs B's evasion 20 (d20=1). */
const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: PLAIN_WEAPON.id,
  accuracy: 0,
  ...over,
});

const EFFECTS = (interactive: boolean): EffectsConfig => ({
  overlay: { ...SEED_OVERLAY, [FX_ACE_STYLE_ACROBATICS.id]: FX_ACE_STYLE_ACROBATICS },
  interactive,
});

function buildArena(): EncounterState {
  return arena(
    mech({ id: "A", pos: squareCell(10, 10), weapons: [PLAIN_WEAPON] }),
    mech({ id: "B", pos: squareCell(0, 0), over: { evasion: 20, pilotEffectIds: [FX_ACE_STYLE_ACROBATICS.id] } }),
  );
}

describe("on_miss spatial decision (fire-context-map-click Phase 1) — Ace's Acrobatics carrier vector", () => {
  test("interactive + no recorded reactionToward — halts with a SPATIAL needs_decision (who = the DEFENDER, not the attacker)", () => {
    const s = buildArena();
    const r = needsDecision(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r.who).toBe("B");
    expect(r.promptId).toBe("move_toward:B");
    expect(r.answerKind).toBe("direction");
    expect(r.options).toEqual([]);
  });

  test("non-interactive (the CLI/replay default) — the SAME miss resolves with the pre-Phase-1 silent no-op, never halts", () => {
    const s = buildArena();
    const r = resolved(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(false) }),
    );
    const moved = r.steps.find((x) => x.op === "forced_move");
    // `to: null` ⇒ travelled distance 0, not the authored `dist:3`.
    expect(moved).toEqual({ op: "forced_move", target: "B", from: squareCell(0, 0), to: null, distance: 0 });
    expect(r.warnings.some((w) => w.includes("move_self_toward_target"))).toBe(true);
  });

  test("the answered re-submit (intent.reactionToward) lands in ctx.toward and completes — B flies toward the recorded cell", () => {
    const s = buildArena();
    const answered = ATTACK({ reactionToward: squareCell(3, 0) });
    const r = resolved(
      resolve({ state: s, intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    const moved = r.steps.find((x) => x.op === "forced_move");
    // Straight line from (0,0) toward (3,0), dist 3, nothing in the way — lands exactly on it.
    expect(moved).toEqual({ op: "forced_move", target: "B", from: squareCell(0, 0), to: squareCell(3, 0), distance: 3 });
  });

  test("replay determinism — resolving the SAME answered intent twice against a fresh arena yields byte-identical steps", () => {
    const answered = ATTACK({ reactionToward: squareCell(3, 0) });
    const r1 = resolved(
      resolve({ state: buildArena(), intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    const r2 = resolved(
      resolve({ state: buildArena(), intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r2.steps).toEqual(r1.steps);
  });

  test("a HIT never fires the reaction (mutually exclusive with on_miss, same as every other on_miss fixture)", () => {
    const s = arena(
      mech({ id: "A", pos: squareCell(10, 10), weapons: [PLAIN_WEAPON] }),
      mech({ id: "B", pos: squareCell(0, 0), over: { evasion: 0, pilotEffectIds: [FX_ACE_STYLE_ACROBATICS.id] } }),
    );
    // d20=15 → total 17 >= 0 evasion → HIT; damage d6=3.
    const r = resolved(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });
});
