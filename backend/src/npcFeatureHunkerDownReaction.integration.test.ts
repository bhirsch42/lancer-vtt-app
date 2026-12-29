/**
 * The `npc-features-fielded-roster` Phase 7.3 demo — a REAL Assault spawned from the purchased
 * v3 fixture, carrying a test-local overlay entry keyed on its own real feature id
 * (`npcf_hunker_down_assault`, confirmed against the actual fixture bytes: `type: "Reaction"`,
 * `base: true`, `origin: "npcc_assault"` — rides `npcFeatureEffectIds`, never `equippedSystems`).
 * The real Phase 7.4 entry is authored later, in packs/; this test proves the Phase 7.3 ENGINE
 * mechanism against real carrier data first, mirroring
 * `npcFeatureReboundReaction.integration.test.ts`'s own precedent for Rebound.
 *
 * The entry shape is RAW verbatim (the fixture's own `trigger`/`detail` strings): "[rules text omitted]
 * " → "Gain Resistance to all damage from the attack" —
 * `on: "attack", match: { hit: true }, optional: true` on the attack outcome
 * (`toHitReactionRegistry.ts`'s `compileHitOffers`), a genuinely different window from Rebound's
 * damage-window trigger: RAW's own timing is "damage hasn't been rolled yet," so the decider fires
 * BEFORE any `damage` step exists at all — this test's whole point (Q3(a)'s pin).
 *
 * Driven through a real `EncounterRoom`'s full prompt round trip: the attack pauses on the offer
 * right after the `to_hit` step (no `damage` step in the log yet — the room hasn't even rolled
 * the weapon's dice), the answered re-submit resolves the whole attack from scratch and either
 * halves the hit or doesn't, and the reaction (BOTH the global slot and the NAMED per-feature
 * `reactionUses` cap, keyed by the feature id) is spent either way. A missed attack never even
 * offers it — the `match: { hit: true }` gate.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type DamageStep, type ResolvedStep, type ToHitStep } from "@lancer-vtt/domain";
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

const HUNKER_DOWN_ID = "npcf_hunker_down_assault";

/**
 * No `effect` interpretation happens at this window at all (`compileHitOffers`'s own doc) — RAW's
 * whole grant surfaces directly as the outcome's `resistant` bit, so `effect: []` is honestly
 * empty rather than a stand-in for unauthored content.
 */
const HUNKER_DOWN_ENTRY: OverlayEntry = {
  id: HUNKER_DOWN_ID,
  effects: [{ kind: "triggered", on: "attack", optional: true, match: { family: "attack", hit: true }, effect: [] }],
};
const OVERLAY_WITH_HUNKER_DOWN = { ...SEED_OVERLAY, [HUNKER_DOWN_ID]: HUNKER_DOWN_ENTRY };

/** Spawn the REAL Assault class off the purchased v3 fixture at tier 1. */
function spawnRealAssault(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const assaultClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_assault");
  if (!assaultClass) throw new Error("npcc_assault not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: assaultClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_assault: ${r.error}`);
  return r.value;
}

/** A mech with NO weapons at all — the unarmed-strike fallback (a flat 1d6, `npcFeatureReboundReaction`'s own precedent), which keeps the dice budget to one d20 + one d6 per attack. `pc`-side by default (a hostile attacking the npc-side Assault). */
function unarmedHostile(id: string, pos: ReturnType<typeof squareCell>, allegiance: "pc" | "npc" = "pc"): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { allegiance, maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

/** Confirms the spawned Assault real-ships Hunker Down off the correct vector (shared by every builder below). */
function assertRealHunkerDownCarrier(raw: Combatant, combatantId: string): void {
  expect(raw.base.npcFeatureEffectIds?.includes(HUNKER_DOWN_ID)).toBe(true); // non-vacuity: Hunker Down really ships as a Reaction riding npcFeatureEffectIds
  expect(raw.base.equippedSystems?.some((s) => s.id === HUNKER_DOWN_ID)).toBeFalsy(); // and never double-gathers via equippedSystems
  const rawState = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: raw }));
  expect(rawState.state.combatants[combatantId]!.base.npcFeatureEffectIds).toContain(HUNKER_DOWN_ID);
}

/** Spawn the Assault, pin evasion/armor for deterministic hits/halving, place it at the origin. */
function buildAssault(combatantId: string): Combatant {
  const raw = spawnRealAssault(combatantId);
  assertRealHunkerDownCarrier(raw, combatantId);
  return { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
}

/** Spawn the Assault with its REAL (un-zeroed) evasion (8) — the miss test's own fixture, since a zeroed-evasion target never misses a `d20 >= 0` attack. */
function buildAssaultRealEvasion(combatantId: string): Combatant {
  const raw = spawnRealAssault(combatantId);
  assertRealHunkerDownCarrier(raw, combatantId);
  return { ...raw, pos: squareCell(0, 0) };
}

describe("Phase 7.3 demo — Hunker Down: the to-hit-window reaction offer + the resistant bridge into the damage step", () => {
  test("a hit pauses on the Hunker Down offer BEFORE any damage step exists; ACCEPT resists (halved damage) and spends the reaction", () => {
    const assault = buildAssault("assault-resist");
    const hostile = unarmedHostile("hostile-a", squareCell(1, 0));
    const room = new EncounterRoom({
      encounterId: "hunker-resist",
      initial: emptyEncounter("hunker-resist", "hunker-resist"),
      dice: scriptedDiceSource([10, 5]), // d20=10 (hit vs evasion 0), unarmed dmg d6=5.
      overlay: OVERLAY_WITH_HUNKER_DOWN,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [assault, hostile]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    // Reactions fire only during sequenced combat — start the hostile's turn.
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostile.id } });

    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: assault.id }, accuracy: 0 },
    });

    const prompt = gm.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.who).toBe(assault.id); // the target answers — the outcome reactions' own degenerate case, mirroring Rebound's.
    expect(prompt!.prompt.promptId).toBe(`${assault.id}#0:${assault.id}`);
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["use", "decline"]);
    expect(room.state.combatants[assault.id]!.current.hp).toBe(assault.base.maxHp); // no state change yet — nothing has applied.

    const answered = { ...prompt!.prompt.intent, choices: { [`${assault.id}#0:${assault.id}`]: "use" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    // Q3(a)'s pin, part 1: the offer was thrown before any `damage` step existed in the step
    // list — proven structurally (the whole intent re-resolves from scratch once answered), and
    // witnessed here by the `to_hit` step still preceding the `damage` step in emission order.
    const toHitIdx = steps.findIndex((s): s is ToHitStep => s.op === "to_hit");
    const damageIdx = steps.findIndex((s): s is DamageStep => s.op === "damage");
    expect(toHitIdx).toBeGreaterThanOrEqual(0);
    expect(damageIdx).toBeGreaterThan(toHitIdx);

    const damage = steps[damageIdx] as DamageStep;
    // Q3(a)'s pin, part 2: the resisted hit's `damage` step carries `resisted: true` from the
    // bridged flag.
    expect(damage.resisted).toBe(true);
    expect(damage.preMitigation).toBe(5); // the scripted 1d6 draw, unmodified.
    expect(damage.final).toBe(3); // ceil((5 - armor 0) / 2) = 3, rounded UP.

    expect(room.state.combatants[assault.id]!.current.hp).toBe(assault.base.maxHp - 3);
    // The reaction was spent — BOTH the global slot AND the NAMED per-feature cap.
    expect(room.state.activation.reactionSlot[assault.id]).toBe(0);
    expect(room.state.activation.reactionUses[assault.id]?.[HUNKER_DOWN_ID]).toBe(1);
  });

  test("DECLINE resists nothing and spends no reaction", () => {
    const assault = buildAssault("assault-decline");
    const hostile = unarmedHostile("hostile-b", squareCell(1, 0));
    const room = new EncounterRoom({
      encounterId: "hunker-decline",
      initial: emptyEncounter("hunker-decline", "hunker-decline"),
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY_WITH_HUNKER_DOWN,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [assault, hostile]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostile.id } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: assault.id }, accuracy: 0 },
    });

    const prompt = gm.last("encounter_prompt")!;
    const answered = { ...prompt.prompt.intent, choices: { [`${assault.id}#0:${assault.id}`]: "decline" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered });

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.resisted).toBe(false);
    expect(damage.final).toBe(5); // unmitigated (armor 0, no resistance) — full damage.
    expect(room.state.combatants[assault.id]!.current.hp).toBe(assault.base.maxHp - 5);
    expect(room.state.activation.reactionSlot[assault.id] ?? 1).toBe(1); // untouched
    expect(room.state.activation.reactionUses[assault.id]?.[HUNKER_DOWN_ID]).toBeUndefined();
  });

  test("a MISS never offers Hunker Down at all — RAW's own hit-only trigger, the match: { hit: true } gate", () => {
    const assault = buildAssaultRealEvasion("assault-miss"); // real evasion 8 — a zeroed-evasion target never misses a d20 >= 1 attack.
    const hostile = unarmedHostile("hostile-c", squareCell(1, 0));
    const room = new EncounterRoom({
      encounterId: "hunker-miss",
      initial: emptyEncounter("hunker-miss", "hunker-miss"),
      // A missed to-hit vs the Assault's own real evasion (8) — no offer, no dmg draw.
      dice: scriptedDiceSource([1]),
      overlay: OVERLAY_WITH_HUNKER_DOWN,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [assault, hostile]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostile.id } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: assault.id }, accuracy: 0 },
    });

    expect(gm.last("encounter_prompt")).toBeUndefined(); // resolved immediately — no offer compiled at all.
    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const toHit = steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("miss");
    expect(steps.some((s) => s.op === "damage")).toBe(false); // no Reliable floor on this weaponless attacker.
    expect(room.state.activation.reactionSlot[assault.id] ?? 1).toBe(1); // never touched
  });

  test("a second hit the SAME round is not offered again — the 1/round reaction budget", () => {
    const assault = buildAssault("assault-budget");
    const hostileA = unarmedHostile("hostile-d", squareCell(1, 0));
    const hostileB = unarmedHostile("hostile-e", squareCell(0, 1));
    // A throwaway npc-side filler: turn order alternates side-by-side per single activation
    // (`EndTurnCommand`'s own doc), so ending hostileA's (pc) turn hands the npc side its turn
    // next — this unit takes and immediately ends it, uneventfully, so hostileB (pc) gets a
    // second pc-side turn in the SAME round without touching Assault's own turn at all.
    const filler = unarmedHostile("npc-filler", squareCell(5, 5), "npc");
    const room = new EncounterRoom({
      encounterId: "hunker-budget",
      initial: emptyEncounter("hunker-budget", "hunker-budget"),
      dice: scriptedDiceSource([10, 5, 10, 4]), // first attack: hit + dmg; second attack: hit + dmg (a d6 face distinct from the first) — no Hunker Down draw the second time (no offer compiled at all).
      overlay: OVERLAY_WITH_HUNKER_DOWN,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [assault, hostileA, hostileB, filler]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostileA.id } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostileA.id, target: { kind: "unit", id: assault.id }, accuracy: 0 },
    });
    const prompt1 = gm.last("encounter_prompt")!;
    const answered1 = { ...prompt1.prompt.intent, choices: { [`${assault.id}#0:${assault.id}`]: "use" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered1 });
    expect(room.state.activation.reactionUses[assault.id]?.[HUNKER_DOWN_ID]).toBe(1);
    const hpAfterFirst = room.state.combatants[assault.id]!.current.hp;
    // This socket already carries the first attack's own prompt — `.last()` would just re-find
    // THAT one if no new prompt were sent, silently passing a `.toBeUndefined()` assertion for
    // the wrong reason (`CLAUDE.md`'s "assert feed silence by comparing... total length" trap,
    // same shape). Count prompts instead, so a genuinely new one is what the assertion detects.
    const promptCountBefore = gm.received.filter((m) => m.type === "encounter_prompt").length;

    // Same round — hostileA ends, the filler takes and ends the npc side's turn (Assault's own
    // turn never starts), then hostileB gets its own pc-side turn. `reactionUses` survives all of
    // this untouched — only `end_round` clears it.
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: hostileA.id } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: filler.id } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: filler.id } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: hostileB.id } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: hostileB.id, target: { kind: "unit", id: assault.id }, accuracy: 0 },
    });

    const promptCountAfter = gm.received.filter((m) => m.type === "encounter_prompt").length;
    expect(promptCountAfter).toBe(promptCountBefore); // no NEW offer compiled at all — the named cap is already spent this round.
    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    const damage = steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.resisted).toBe(false); // full damage — Hunker Down never offered a second time.
    expect(room.state.combatants[assault.id]!.current.hp).toBe(hpAfterFirst - damage.final);
    expect(room.state.activation.reactionUses[assault.id]?.[HUNKER_DOWN_ID]).toBe(1); // unchanged — still just the one spend.
  });
});
