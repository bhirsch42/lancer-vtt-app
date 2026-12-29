/**
 * **The modifier fold's two new attack-family event facts — `cover` and `actionId`**
 * (`npc-features-fielded-roster` Phase 8.1).
 *
 * Before this phase a `modifier` clause folded during an attack saw no weapon identity and no
 * cover answer at all: `attackPredicateContext` (`effects/modifiers.ts`) built its `AttackEvent`
 * from flat kwargs that carried neither, so "this modifier applies only when firing THIS weapon"
 * and "…only when the target is not in cover" were both inexpressible — the first silently
 * over-applied to every attack the carrier made, the second had nothing to gate on. Both are now
 * `AttackMatch` fields, and the S2.5 cover fold runs before the S3 modifier fold so the degree
 * exists by the time the fold reads it.
 *
 * **Every test here drives the REAL `resolve()`** — a real overlay, a real square-grid arena with
 * real terrain, real scripted dice — never a hand-built `PredicateContext` or a direct
 * `foldModifiers` call. A hand-built context would prove the evaluator's arm and nothing about
 * whether the production fold ever supplies the fact, which is exactly the gap this phase closed.
 * The observable is the `to_hit` step's `statusAccuracy.attacker`: `2` when the gated modifier
 * folded, `0` when it did not.
 *
 * The schema half of the same widening (a `modifier` clause carrying these `match` fields through
 * the REAL `parseOverlayEntry` zod gate, which a typed `OverlayEntry` literal never asks) lives in
 * `effects/schema.test.ts` — see `pack-authoring.md`'s Phase 7 ledger row for why a hand-built
 * fixture proves nothing there.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type AttackMatch, type OverlayEntry } from "./effects";

const GM = "gm";

/** A plain Range-10 rifle — single-target ranged, so the cover fold actually applies to it. */
const RIFLE: WeaponProfile = {
  id: "w_facts_rifle",
  name: "Facts Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** A second ranged weapon on the SAME carrier — the discriminator for the `actionId` gate. */
const CARBINE: WeaponProfile = {
  id: "w_facts_carbine",
  name: "Facts Carbine",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** Args for {@link placed} — an args object, not positionals (`CODE_STYLE.md`'s oxlint max-params-3). */
type PlacedArgs = { id: string; pos: Cell; weapons?: WeaponProfile[]; over?: Partial<Combatant["base"]> };

/** A placed Size-1 mech, `attackBonus: 0` so the d20 face IS the pre-accuracy to-hit total. */
function placed(args: PlacedArgs): Combatant {
  const { id, pos, weapons = [], over = {} } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A square arena with the given combatants + terrain (`{cell, cover}` pairs) — `resolve.cover.test.ts`'s own shape. */
function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  }
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHit(r: Resolved): ToHitStep {
  const s = r.steps.find((x): x is ToHitStep => x.op === "to_hit");
  if (!s) throw new Error("no to_hit step");
  return s;
}

const ATTACK = (weapon: string): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
});

/** A mech system carrying one gated `attackerAccuracy: 2` modifier — the fold observable. */
function gatedSystem(id: string, match: AttackMatch): OverlayEntry {
  return { id, effects: [{ kind: "modifier", match, mod: { attackerAccuracy: 2 } }] };
}

function carrier(entryId: string, weapons: WeaponProfile[]): Combatant {
  return placed({
    id: "A",
    pos: squareCell(0, 0),
    weapons,
    over: { equippedSystems: [{ id: entryId, instanceId: "system:0", name: entryId }] },
  });
}

// ── match.cover ────────────────────────────────────────────────────────────────────────────

describe("AttackMatch.cover reaches the S3 modifier fold through a real resolve()", () => {
  const ENTRY = gatedSystem("ms_facts_cover_none", { family: "attack", cover: "none" });
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };

  test("cover: 'none' — the modifier FOLDS when the target stands in the open", () => {
    const s = arena([carrier(ENTRY.id, [RIFLE]), placed({ id: "B", pos: squareCell(2, 0) })]);
    // netAcc = +2 (the gated modifier) + 0 (no cover) ⇒ two accuracy d6 drawn, keep highest.
    // d20=12, [3,5] ⇒ +5 ⇒ total 17 ≥ evasion 8 ⇒ hit, not a crit (17 < 20) ⇒ one damage d6.
    const r = resolved(resolve({ state: s, intent: ATTACK(RIFLE.id), input: diceInputSource(scriptedDiceSource([12, 3, 5, 4])), effects: EFFECTS }));
    const t = toHit(r);
    expect(t.statusAccuracy?.attacker).toBe(2);
    expect(t.cover).toBeUndefined(); // "none" is recorded as an absent field on the step
    expect(t.accuracy).toBe(5);
  });

  test("cover: 'none' — the SAME clause does NOT fold when a soft-cover cell sits on the line (the discriminating negative)", () => {
    // (1,0) is on the straight line between A(0,0) and B(2,0) — `resolve.cover.test.ts`'s geometry.
    const s = arena([carrier(ENTRY.id, [RIFLE]), placed({ id: "B", pos: squareCell(2, 0) })], [{ cell: squareCell(1, 0), cover: "soft" }]);
    // netAcc = 0 (the modifier did NOT fold) + −1 (soft cover) ⇒ ONE difficulty d6 drawn.
    // d20=18, die 5 ⇒ −5 ⇒ total 13 ≥ 8 ⇒ still a hit, so the damage die is still drawn and the
    // only difference between the two cases is the modifier, not the branch taken.
    const r = resolved(resolve({ state: s, intent: ATTACK(RIFLE.id), input: diceInputSource(scriptedDiceSource([18, 5, 4])), effects: EFFECTS }));
    const t = toHit(r);
    expect(t.statusAccuracy?.attacker).toBe(0);
    // The cover fold really did run and really did see soft cover — without this the negative
    // above would also pass if cover were simply never computed.
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
  });
});

describe("AttackMatch.cover carries the real DEGREE, not just presence/absence", () => {
  const ENTRY = gatedSystem("ms_facts_cover_any", { family: "attack", cover: ["soft", "hard"] });
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };

  test("cover: ['soft','hard'] — the modifier FOLDS in soft cover (the any-of array form)", () => {
    const s = arena([carrier(ENTRY.id, [RIFLE]), placed({ id: "B", pos: squareCell(2, 0) })], [{ cell: squareCell(1, 0), cover: "soft" }]);
    // netAcc = +2 (folded) + −1 (soft cover) = +1 ⇒ one accuracy d6 (5) ⇒ d20=12 + 5 = 17 ≥ 8 hit.
    const r = resolved(resolve({ state: s, intent: ATTACK(RIFLE.id), input: diceInputSource(scriptedDiceSource([12, 5, 4])), effects: EFFECTS }));
    const t = toHit(r);
    expect(t.statusAccuracy?.attacker).toBe(2);
    expect(t.cover).toBe("soft");
  });

  test("cover: ['soft','hard'] — the SAME clause does NOT fold with no cover in play", () => {
    const s = arena([carrier(ENTRY.id, [RIFLE]), placed({ id: "B", pos: squareCell(2, 0) })]);
    // netAcc = 0 ⇒ no accuracy die at all. d20=12 ≥ 8 ⇒ hit ⇒ one damage d6.
    const r = resolved(resolve({ state: s, intent: ATTACK(RIFLE.id), input: diceInputSource(scriptedDiceSource([12, 4])), effects: EFFECTS }));
    const t = toHit(r);
    expect(t.statusAccuracy?.attacker).toBe(0);
    expect(t.accuracy).toBe(0);
  });
});

// ── match.actionId ─────────────────────────────────────────────────────────────────────────

describe("AttackMatch.actionId reaches the S3 modifier fold through a real resolve()", () => {
  // For an ordinary weapon attack `attackHandlerId` falls back to the resolved base weapon's own
  // id, so the authorable value for a plain weapon is that id (a granted tech action would author
  // the composite `"<itemId>:<actionIndex>"` instead).
  const ENTRY = gatedSystem("ms_facts_action_id", { family: "attack", actionId: RIFLE.id });
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };

  test("the modifier FOLDS for the named weapon", () => {
    const s = arena([carrier(ENTRY.id, [RIFLE, CARBINE]), placed({ id: "B", pos: squareCell(2, 0) })]);
    const r = resolved(resolve({ state: s, intent: ATTACK(RIFLE.id), input: diceInputSource(scriptedDiceSource([12, 3, 5, 4])), effects: EFFECTS }));
    expect(toHit(r).statusAccuracy?.attacker).toBe(2);
  });

  test("the SAME clause does NOT fold for the OTHER weapon on the SAME carrier — the over-grant this field closes", () => {
    const s = arena([carrier(ENTRY.id, [RIFLE, CARBINE]), placed({ id: "B", pos: squareCell(2, 0) })]);
    // netAcc = 0 ⇒ no accuracy die drawn at all; an exhausted-dice throw here would itself be the
    // signal that the modifier folded when it should not have.
    const r = resolved(resolve({ state: s, intent: ATTACK(CARBINE.id), input: diceInputSource(scriptedDiceSource([12, 4])), effects: EFFECTS }));
    expect(toHit(r).statusAccuracy?.attacker).toBe(0);
  });
});
