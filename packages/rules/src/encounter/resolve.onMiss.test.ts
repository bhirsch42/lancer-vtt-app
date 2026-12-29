/**
 * `on_miss` trigger-bus fire tests — the dormant-trigger dishonesty's `on_miss` half. Mirrors
 * `resolveEffects.test.ts`'s
 * on_hit/on_crit North Star shape exactly (same `mech`/`arena`/`resolved` fixtures,
 * same attacker-centric gather), proving the SAME `FireContext` shape reaches an
 * authored `on_miss` clause on a genuine miss, and that a hit never fires it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/** A weapon whose overlay entry carries an `on_miss` triggered clause (attacker-owned — Reliable-less, no floor damage). */
const ON_MISS_WEAPON_ENTRY: OverlayEntry = {
  id: "mw_test_on_miss",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: false },
      effect: [{ op: "add_status", status: "Bolster", target: "self" }],
    },
  ],
};

const ON_MISS_WEAPON: WeaponProfile = {
  id: ON_MISS_WEAPON_ENTRY.id,
  name: "Test On-Miss Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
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

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: ON_MISS_WEAPON_ENTRY.id,
  accuracy: 0,
  ...over,
});

const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ON_MISS_WEAPON_ENTRY.id]: ON_MISS_WEAPON_ENTRY } };

describe("on_miss trigger fire (LL0 DSL Primitives III, P1)", () => {
  test("a MISS fires the on_miss trigger bus — the attacker's weapon-borne handler lands on the attacker", () => {
    const s = arena(mech("A", {}, [ON_MISS_WEAPON]), mech("B", { evasion: 20}));
    // d20=1 → total 3 < 20 evasion → miss.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "status_add"]);
    expect(r.steps.find((x) => x.op === "status_add")).toEqual({ op: "status_add", target: "A", status: "Bolster", source: "A" });
  });

  test("a HIT does NOT fire on_miss (the two points are mutually exclusive per resolution)", () => {
    const s = arena(mech("A", {}, [ON_MISS_WEAPON]), mech("B", { evasion: 0}));
    // d20=15 → total 17 >= 0 evasion → hit; damage d6=3.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
  });

  test("on_miss gathers the attacker's frozen PILOT-EFFECT-borne handlers too, not just weapon-borne", () => {
    const FX_PILOT_ON_MISS: OverlayEntry = {
      id: "fx_test_pilot_on_miss",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "add_status", status: "Exposed", target: "self" }] }],
    };
    const overlay = { ...SEED_OVERLAY, [FX_PILOT_ON_MISS.id]: FX_PILOT_ON_MISS };
    // A plain weapon (no on-hit/on-miss rider of its own) — isolates the pilot-effect gather.
    const plain: WeaponProfile = { id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const s = arena(mech("A", { pilotEffectIds: [FX_PILOT_ON_MISS.id] }, [plain]), mech("B", { evasion: 20}));
    const r = resolved(
      resolve({
        state: s,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_plain", accuracy: 0 },
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: { overlay },
      }),
    );
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "status_add"]);
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ target: "A", status: "Exposed" });
  });

  // ── the DEFENDER-side gather widening (t_ace:1's Acrobatics — "any time an attack
  // misses YOU, you may fly…" is DEFENDER-owned, not attacker-owned) ──

  test("on_miss ALSO gathers the DEFENDER's own status-borne handler — a defender-owned reaction fires when IT is missed", () => {
    const DEFENDER_ON_MISS_STATUS: OverlayEntry = {
      id: "Test Ace Reaction",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
    };
    const overlay = { ...SEED_OVERLAY, [DEFENDER_ON_MISS_STATUS.id]: DEFENDER_ON_MISS_STATUS };
    const plain: WeaponProfile = { id: "mw_plain2", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const b = mech("B", { evasion: 20});
    b.statuses = [{ name: DEFENDER_ON_MISS_STATUS.id, expiry: { kind: "until_removed" } }];
    const s = arena(mech("A", {}, [plain]), b);
    const r = resolved(
      resolve({
        state: s,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_plain2", accuracy: 0 },
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: { overlay },
      }),
    );
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "status_add"]);
    // `self` resolves to the DEFENDER (B), not the attacker — the handler's `source` is `target.id`.
    expect(r.steps.find((x) => x.op === "status_add")).toEqual({ op: "status_add", target: "B", status: "Bolster", source: "B" });
  });

  test("on_miss gathers the DEFENDER's frozen PILOT-EFFECT-borne handlers too (t_ace:1's own carrier vector)", () => {
    const FX_DEFENDER_PILOT: OverlayEntry = {
      id: "fx_test_defender_on_miss",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "add_status", status: "Exposed", target: "self" }] }],
    };
    const overlay = { ...SEED_OVERLAY, [FX_DEFENDER_PILOT.id]: FX_DEFENDER_PILOT };
    const plain: WeaponProfile = { id: "mw_plain3", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const s = arena(mech("A", {}, [plain]), mech("B", { evasion: 20, pilotEffectIds: [FX_DEFENDER_PILOT.id] }));
    const r = resolved(
      resolve({
        state: s,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_plain3", accuracy: 0 },
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: { overlay },
      }),
    );
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "status_add"]);
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ target: "B", status: "Exposed", source: "B" });
  });

  test("a HIT does NOT fire the defender's on_miss handler either (mutually exclusive, same as the attacker-side control)", () => {
    const FX_DEFENDER_PILOT: OverlayEntry = {
      id: "fx_test_defender_on_miss_hit_control",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "add_status", status: "Exposed", target: "self" }] }],
    };
    const overlay = { ...SEED_OVERLAY, [FX_DEFENDER_PILOT.id]: FX_DEFENDER_PILOT };
    const plain: WeaponProfile = { id: "mw_plain4", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const s = arena(mech("A", {}, [plain]), mech("B", { evasion: 0, pilotEffectIds: [FX_DEFENDER_PILOT.id] }));
    // d20=15 → total 17 >= 0 evasion → hit; damage d6=3.
    const r = resolved(
      resolve({
        state: s,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_plain4", accuracy: 0 },
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: { overlay },
      }),
    );
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
  });
});
