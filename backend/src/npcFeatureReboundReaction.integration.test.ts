/**
 * The `npc-features-fielded-roster` Phase 7.1+7.2 demo — a REAL Ronin spawned from the purchased
 * v3 fixture, carrying a test-local overlay entry keyed on its own real feature id
 * (`npcf_rebound_ronin`, confirmed against the actual fixture bytes: `type: "Reaction"`,
 * `base: true`, `origin: "npcc_ronin"` — rides `npcFeatureEffectIds`, never `equippedSystems`).
 * The real Phase 7.4 entry (the loud "attacker repeats the attack against themselves" warning
 * atom) is authored later, in packs/; this test proves the Phase 7.1/7.2 ENGINE mechanism against
 * real carrier data first, mirroring `npcFeatureResistanceFold.integration.test.ts`'s own
 * precedent for PDS/Siege Armor.
 *
 * The entry shape is RAW verbatim (the fixture's own `detail` string): "[rules text omitted]
 * " — `on: "damage", optional: true, match: { family:
 * "damage", ranged: true }` (Phase 7.2's own new `DamageEvent` fact — RAW's "you take damage from
 * a ranged attack" trigger) → `roll 1d6, on 4+ resist_pending_damage` (Phase 7.1's own new atom,
 * composing under `roll` rather than pre-extracted — the whole reason the atom exists instead of
 * reusing the `reduce_pending_damage`-style pre-extraction).
 *
 * Driven through a real `EncounterRoom`'s full prompt round trip: the attack pauses on the offer
 * (post-dice, before mitigation — the SAME interception window Brace uses), the answered
 * re-submit resolves the roll and either halves the hit or doesn't, and the reaction (BOTH the
 * global slot and the NAMED per-feature `reactionUses` cap, keyed by the feature id per Q3(b)) is
 * spent either way. A melee attack never even offers it — the `match: { ranged: true }` gate.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type DamageStep, type ResolvedStep } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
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

const REBOUND_ID = "npcf_rebound_ronin";

/**
 * The resist half only — RAW's "the attacker must repeat the attack against themselves" clause is
 * GM-adjudicated (Q3(c), a loud warning atom + the `reflect_attack_on_attacker` demand), authored
 * in the real Phase 7.4 entry, not here.
 */
const REBOUND_ENTRY: OverlayEntry = {
  id: REBOUND_ID,
  effects: [
    {
      kind: "triggered",
      on: "damage",
      optional: true,
      match: { family: "damage", ranged: true },
      effect: [{ op: "roll", count: 1, sides: 6, cmp: ">=", threshold: 4, on_hit: [{ op: "resist_pending_damage" }] }],
    },
  ],
};
const OVERLAY_WITH_REBOUND = { ...SEED_OVERLAY, [REBOUND_ID]: REBOUND_ENTRY };

/** Spawn the REAL Ronin class off the purchased v3 fixture at tier 1. */
function spawnRealRonin(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const roninClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ronin");
  if (!roninClass) throw new Error("npcc_ronin not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: roninClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_ronin: ${r.error}`);
  return r.value;
}

/** A hostile mech carrying a genuinely RANGED weapon (range 10) — Rebound's own RAW trigger gate. */
function rangedHostile(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [{ id: "mw_test_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos: squareCell(3, 0), // within range 10 of the Ronin at the origin.
  };
}

/** A hostile mech with NO weapons at all — the unarmed-strike fallback, which is melee (`isRangedAttack(undefined) === false`). */
function meleeHostile(id: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos: squareCell(1, 0), // adjacent, for the unarmed strike's own reach.
  };
}

/** Spawn the Ronin, pin evasion/armor for deterministic hits/halving, place it at the origin, confirm it real-ships Rebound off the correct vector. */
function buildRonin(combatantId: string): Combatant {
  const raw = spawnRealRonin(combatantId);
  expect(raw.base.npcFeatureEffectIds?.includes(REBOUND_ID)).toBe(true); // non-vacuity: Rebound really ships as a Reaction riding npcFeatureEffectIds
  expect(raw.base.equippedSystems?.some((s) => s.id === REBOUND_ID)).toBeFalsy(); // and never double-gathers via equippedSystems
  const rawState = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: raw }));
  expect(rawState.state.combatants[combatantId]!.base.npcFeatureEffectIds).toContain(REBOUND_ID);
  return { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
}

describe("Phase 7.1+7.2 demo — Rebound: the npc-feature-vector reaction offer + resist_pending_damage composing under roll", () => {
  test("a ranged hit pauses on the Rebound offer; ACCEPT + a 4+ roll resists (halved damage) and spends the reaction", () => {
    const ronin = buildRonin("ronin-resist");
    const hostile = rangedHostile("hostile-a");
    const room = new EncounterRoom({
      encounterId: "rebound-resist",
      initial: emptyEncounter("rebound-resist", "rebound-resist"),
      dice: scriptedDiceSource([10, 5, 4]), // d20=10 (hit vs evasion 0), dmg d6=5, Rebound's own d6=4 (resists).
      overlay: OVERLAY_WITH_REBOUND,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [ronin, hostile]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    // Reactions fire only during sequenced combat — start the hostile's turn.
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostile.id } });

    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0 },
    });

    const prompt = gm.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.who).toBe(ronin.id); // the target answers — Brace's own degenerate case, mirrored.
    expect(prompt!.prompt.promptId).toBe(`${ronin.id}#0:${ronin.id}`);
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["use", "decline"]);
    expect(room.state.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp); // no state change yet

    const answered = { ...prompt!.prompt.intent, choices: { [`${ronin.id}#0:${ronin.id}`]: "use" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(true);
    expect(damage!.preMitigation).toBe(5); // the scripted 1d6 draw, unmodified.
    expect(damage!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3, rounded UP.

    expect(room.state.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp - 3);
    // The reaction was spent — BOTH the global slot AND the NAMED per-feature cap, keyed by the
    // feature id (Q3(b)'s whole point — `Handler.name` = the feature id).
    expect(room.state.activation.reactionSlot[ronin.id]).toBe(0);
    expect(room.state.activation.reactionUses[ronin.id]?.[REBOUND_ID]).toBe(1);
  });

  test("ACCEPT + a sub-4 roll does not resist, but the reaction is still spent", () => {
    const ronin = buildRonin("ronin-fail");
    const hostile = rangedHostile("hostile-b");
    const room = new EncounterRoom({
      encounterId: "rebound-fail",
      initial: emptyEncounter("rebound-fail", "rebound-fail"),
      dice: scriptedDiceSource([10, 5, 2]), // Rebound's own d6=2 — fails to resist.
      overlay: OVERLAY_WITH_REBOUND,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [ronin, hostile]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostile.id } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0 },
    });

    const prompt = gm.last("encounter_prompt")!;
    const answered = { ...prompt.prompt.intent, choices: { [`${ronin.id}#0:${ronin.id}`]: "use" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5); // unmitigated (armor 0, no resistance) — full damage.
    expect(room.state.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp - 5);
    // Spent regardless of the roll's outcome — using the reaction is what costs it, not resisting.
    expect(room.state.activation.reactionSlot[ronin.id]).toBe(0);
    expect(room.state.activation.reactionUses[ronin.id]?.[REBOUND_ID]).toBe(1);
  });

  test("DECLINE resists nothing and spends no reaction", () => {
    const ronin = buildRonin("ronin-decline");
    const hostile = rangedHostile("hostile-c");
    const room = new EncounterRoom({
      encounterId: "rebound-decline",
      initial: emptyEncounter("rebound-decline", "rebound-decline"),
      dice: scriptedDiceSource([10, 5, 99, 99]), // trailing 99s are a re-draw tripwire — Rebound's own d6 must never be drawn.
      overlay: OVERLAY_WITH_REBOUND,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [ronin, hostile]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostile.id } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0 },
    });

    const prompt = gm.last("encounter_prompt")!;
    const answered = { ...prompt.prompt.intent, choices: { [`${ronin.id}#0:${ronin.id}`]: "decline" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5);
    expect(room.state.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp - 5);
    expect(room.state.activation.reactionSlot[ronin.id] ?? 1).toBe(1); // untouched
    expect(room.state.activation.reactionUses[ronin.id]?.[REBOUND_ID]).toBeUndefined();
  });

  test("a MELEE attack never offers Rebound at all — RAW's own ranged-only trigger, the match: { ranged: true } gate", () => {
    const ronin = buildRonin("ronin-melee");
    const hostile = meleeHostile("hostile-d");
    const room = new EncounterRoom({
      encounterId: "rebound-melee",
      initial: emptyEncounter("rebound-melee", "rebound-melee"),
      dice: scriptedDiceSource([10, 5]), // no third draw scripted — a Rebound offer would exhaust the dice source.
      overlay: OVERLAY_WITH_REBOUND,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [ronin, hostile]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostile.id } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0 },
    });

    expect(gm.last("encounter_prompt")).toBeUndefined(); // resolved immediately — no offer compiled at all.
    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5);
    expect(room.state.activation.reactionSlot[ronin.id] ?? 1).toBe(1); // never touched
  });
});
