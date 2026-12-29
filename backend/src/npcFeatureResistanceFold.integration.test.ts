/**
 * The Phase 2 demo (`npc-features-fielded-roster` Phase 2, `decisions/0171`, Gap B) — a REAL
 * Cataphract spawned from the purchased v3 fixture, carrying a test-local overlay entry keyed
 * `npcf_point_defense_shield_cataphract` (the real class's own System-typed feature id — it
 * already rides `equippedSystems`/`SYSTEM_VECTOR`, unchanged by this phase) with
 * `modifier { resistance: "all", condition: is_closest_hostile(attacker, self, unique: true) }`,
 * hit through a real room `request_attack` by two different hostiles at different ranges.
 *
 * This is the developer's own measurement, reversed (`session-02-quick-ref.md`, quoted in the
 * tracker's "Capture" section): "Point-Defense Shield is Resistance against the closest hostile
 * and it does nothing — measured, a hit for 6 took him 15 → 9 with `"resisted": false`." Before
 * Phase 2, `foldedResistance` read `foldSelf` → `gatherModifiers` (STATUS_VECTOR only) with a
 * `PredicateContext` that never carried a real attacker — so even a status-borne Resistance
 * could never be attacker-conditional, and a System/pilot-effect-borne one could never fold at
 * all. Both gaps close together here: `gatherModifiersAt` (loader.ts) widens the fold to every
 * carrier vector, and the three `damageApply.ts` read sites thread the REAL attacker.
 *
 * Hit by the CLOSEST hostile: the `damage` step reads `resisted: true` and HP drops by half
 * (`ceil` after armor — `resolve/damage.ts`'s `mitigate`, "golden rule II: always round up").
 * Hit by a FARTHER hostile (with the closer one still on the field): `resisted: false`, full
 * damage — proving the condition is genuinely attacker-relative, not a blanket grant.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, hexCell, type Combatant, type DamageStep, type ResolvedStep } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage, unwrap } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket that records every decoded message it's sent (mirrors npcEncounter.integration.test.ts). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const FIXTURES = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

const PDS_ID = "npcf_point_defense_shield_cataphract";

/**
 * A test-local overlay entry keyed on the real Cataphract System feature id — the Phase 2 shape
 * (`decisions/0171`): "Resistance to all damage from the closest hostile character; no effect on
 * a tie." PDS is already `type: "System"` in the purchased data (Phase 1's "Headline correction"),
 * so this entry needs no Gap A carrier change — the gap it closes is purely Gap B's attacker-blind,
 * status-only fold.
 */
const PDS_ENTRY: OverlayEntry = {
  id: PDS_ID,
  effects: [
    {
      kind: "modifier",
      condition: { op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true },
      mod: { resistance: "all" },
    },
  ],
};
const OVERLAY_WITH_PDS = { ...SEED_OVERLAY, [PDS_ID]: PDS_ENTRY };

/** Spawn the REAL Cataphract class off the purchased v3 fixture at tier 1. */
function spawnRealCataphract(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cataphractClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return r.value;
}

/** A bare hostile mech with no weapons — the fallback-1d6-strike shape `npcEncounter.integration.test.ts` uses. */
function hostileMech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

/** Build the room's three combatants: the PDS-carrying Cataphract plus two hostiles at different ranges. */
function buildScene(): { cataphract: Combatant; closest: Combatant; farther: Combatant } {
  const raw = spawnRealCataphract("prince");
  expect(raw.base.equippedSystems?.some((s) => s.id === PDS_ID)).toBe(true); // non-vacuity: PDS really ships on this class
  // verifyEntryCarrier's npc_feature arm (npc-features-fielded-roster fold session C) now
  // ACCEPTS a System-typed npcf_* id carried via equippedSystems alone, rather than
  // false-negatively demanding npcFeatureEffectIds (the reachabilityKindOf prefix-only
  // classification's blind spot — see entryReachability.ts).
  const rawState = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: raw }));
  expect(verifyEntryCarrier({ state: rawState.state, combatantId: "prince", entryId: PDS_ID })).toEqual({ ok: true, kind: "npc_feature" });
  // Pin evasion/armor to known values so the hit and the mitigation arithmetic are fully
  // deterministic, independent of the fixture's own tier-1 numbers.
  const cataphract: Combatant = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: hexCell(0, 0, 0) };
  const closest = hostileMech("closest-hostile", hexCell(1, 0, -1)); // distance 1
  const farther = hostileMech("farther-hostile", hexCell(3, 0, -3)); // distance 3
  return { cataphract, closest, farther };
}

describe("Gap B demo — Point-Defense Shield resists the closest hostile and only the closest hostile", () => {
  test("hit by the CLOSEST hostile: resisted: true, damage halved (ceil, golden rule II)", () => {
    const { cataphract, closest, farther } = buildScene();
    const room = new EncounterRoom({
      encounterId: "gap-b-demo-closest",
      initial: emptyEncounter("gap-b-demo-closest", "gap-b-demo-closest", "2d-hex"),
      dice: scriptedDiceSource([10, 5]), // d20=10 (hit vs evasion 0, non-crit), fallback 1d6=5 (odd — halving is visible).
      overlay: OVERLAY_WITH_PDS,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [cataphract, closest, farther]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }

    const startHp = cataphract.base.maxHp;
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: closest.id, target: { kind: "unit", id: cataphract.id }, accuracy: 0 },
    });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(true);
    expect(damage!.preMitigation).toBe(5); // the scripted 1d6 draw, unmodified.
    expect(damage!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3, rounded UP.

    const after = room.state.combatants[cataphract.id]!.current.hp;
    expect(after).toBe(startHp - 3);
  });

  test("hit by a FARTHER hostile (the closer one still on the field): resisted: false, full damage", () => {
    const { cataphract, closest, farther } = buildScene();
    const room = new EncounterRoom({
      encounterId: "gap-b-demo-farther",
      initial: emptyEncounter("gap-b-demo-farther", "gap-b-demo-farther", "2d-hex"),
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY_WITH_PDS,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [cataphract, closest, farther]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }

    const startHp = cataphract.base.maxHp;
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: farther.id, target: { kind: "unit", id: cataphract.id }, accuracy: 0 },
    });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.preMitigation).toBe(5);
    expect(damage!.final).toBe(5); // unmitigated (armor 0, no resistance) — full damage.

    const after = room.state.combatants[cataphract.id]!.current.hp;
    expect(after).toBe(startHp - 5);
  });
});

/**
 * The `range_to` entry test (`npc-features-fielded-roster` Phase 2.5, driver ruling): a REAL
 * Bombard (`npcc_bombard`) spawned from the purchased v3 fixture, carrying a test-local overlay
 * entry keyed `npcf_siege_armor_bombard` — the real class's own **Trait**-typed feature id (per
 * the v3 fixture bytes: `type: "Trait"`, `origin: "npcc_bombard"`), which rides
 * `npcFeatureEffectIds`/`PILOT_EFFECT_VECTOR` (Gap A), never `equippedSystems` — with
 * `modifier { resistance: "all", match: attack, condition: range_to(attacker, self, min: 4) }` (RAW: "[rules text omitted]
 * "), hit through a real room
 * `request_attack` from two different ranges.
 *
 * The fixture Bombard's own armor is 0 (`spawnNpc` at tier 1), so the halving arithmetic is
 * `ceil(preMitigation / 2)` with no Armor subtraction first — confirmed against the real spawn
 * before authoring the assertion, not assumed.
 */
describe("Gap A + Gap B composed — Siege Armor resists an attack from beyond range 3 and only from beyond range 3", () => {
  const SIEGE_ARMOR_ID = "npcf_siege_armor_bombard";
  const SIEGE_ARMOR_ENTRY: OverlayEntry = {
    id: SIEGE_ARMOR_ID,
    effects: [
      {
        kind: "modifier",
        match: { family: "attack" },
        condition: { op: "range_to", who: "attacker", relativeTo: "self", min: 4 },
        mod: { resistance: "all" },
      },
    ],
  };
  const OVERLAY_WITH_SIEGE_ARMOR = { ...SEED_OVERLAY, [SIEGE_ARMOR_ID]: SIEGE_ARMOR_ENTRY };

  /** Spawn the REAL Bombard class off the purchased v3 fixture at tier 1. */
  function spawnRealBombard(combatantId: string): Combatant {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
    const compendium = new Compendium([pack]);
    const bombardClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_bombard");
    if (!bombardClass) throw new Error("npcc_bombard not found in the v3 fixture — fixture regression");
    const r = spawnNpc({ combatantId, npcClass: bombardClass, tier: 1, compendium });
    if (!r.ok) throw new Error(`spawnNpc failed for npcc_bombard: ${r.error}`);
    return r.value;
  }

  /** Build the room's two combatants: the Siege-Armor-carrying Bombard plus one hostile at a given range. */
  function buildScene(attackerDistance: number): { bombard: Combatant; attacker: Combatant } {
    const raw = spawnRealBombard("bombard");
    expect(raw.base.npcFeatureEffectIds?.includes(SIEGE_ARMOR_ID)).toBe(true); // non-vacuity: Siege Armor really ships as a Trait riding npcFeatureEffectIds on this class
    expect(raw.base.equippedSystems?.some((s) => s.id === SIEGE_ARMOR_ID)).toBeFalsy(); // and never double-gathers via equippedSystems
    // Pin evasion/armor to known values so the hit and the mitigation arithmetic are fully
    // deterministic, independent of the fixture's own tier-1 numbers (armor is already 0 on the
    // real spawn, confirmed by probe — this override only pins evasion for a guaranteed hit).
    const bombard: Combatant = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: hexCell(0, 0, 0) };
    const attacker = hostileMech("attacker", hexCell(attackerDistance, 0, -attackerDistance));
    return { bombard, attacker };
  }

  test("hit from BEYOND range 3 (range 5): resisted: true, damage halved (ceil, golden rule II)", () => {
    const { bombard, attacker } = buildScene(5);
    const room = new EncounterRoom({
      encounterId: "gap-b-siege-armor-beyond",
      initial: emptyEncounter("gap-b-siege-armor-beyond", "gap-b-siege-armor-beyond", "2d-hex"),
      dice: scriptedDiceSource([10, 5]), // d20=10 (hit vs evasion 0, non-crit), fallback 1d6=5 (odd — halving is visible).
      overlay: OVERLAY_WITH_SIEGE_ARMOR,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [bombard, attacker]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }

    const startHp = bombard.base.maxHp;
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: bombard.id }, accuracy: 0 },
    });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(true);
    expect(damage!.preMitigation).toBe(5); // the scripted 1d6 draw, unmodified.
    expect(damage!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3, rounded UP.

    const after = room.state.combatants[bombard.id]!.current.hp;
    expect(after).toBe(startHp - 3);
  });

  test("hit AT range 3 (RAW's own boundary — 'beyond range 3' excludes exactly 3): resisted: false, full damage", () => {
    const { bombard, attacker } = buildScene(3);
    const room = new EncounterRoom({
      encounterId: "gap-b-siege-armor-at-3",
      initial: emptyEncounter("gap-b-siege-armor-at-3", "gap-b-siege-armor-at-3", "2d-hex"),
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY_WITH_SIEGE_ARMOR,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [bombard, attacker]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }

    const startHp = bombard.base.maxHp;
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: bombard.id }, accuracy: 0 },
    });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.preMitigation).toBe(5);
    expect(damage!.final).toBe(5); // unmitigated (armor 0, no resistance) — full damage.

    const after = room.state.combatants[bombard.id]!.current.hp;
    expect(after).toBe(startHp - 5);
  });
});
