/**
 * `npc-features-fielded-roster` Phase 11.1 — Rebound's reflected attack, built as the engine
 * resolves it (developer ruling Q5; rules shape Open fork F1).
 *
 * A REAL Ronin from the purchased v3 fixture, and a REAL PC Drake (Armor 3, Evasion 7 with Agility 1) spawned
 * through `spawnMech` off the core compendium, firing a real Assault Rifle through a real
 * `EncounterRoom`. The overlay entry is a test-local literal (the shipped `npcf_rebound_ronin` is
 * re-authored in 11.2):
 *
 *   Use → roll 1d6 → on 4+ { resist_pending_damage; forced_attack { weapon: "triggering",
 *   attacker: "attacker", target: "attacker", reactions: false, consume: false } }
 *
 * Dice, in draw order: the original attack's d20, its one accuracy d6 (the intent declares +1),
 * its damage die; the prompt round trip; Rebound's d6; then the reflection's own d20, accuracy d6
 * and damage die. The reflection is a fresh roll, not a replay of the original.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { squareCell, emptyEncounter, weaponInstanceKey, type Combatant, type DamageStep, type PilotData, type ResolvedStep, type ToHitStep } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnMech, spawnNpc, type EffectAtom, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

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

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const REBOUND_ID = "npcf_rebound_ronin";
const RIFLE = "mw_assault_rifle";
const FUEL_ROD = "mw_fuel_rod_gun";
const MELEE = "mw_tactical_melee_weapon";
const MISSILES = "mw_missile_rack";

const REFLECT: EffectAtom = { op: "forced_attack", weapon: "triggering", attacker: "attacker", target: "attacker", reactions: false, consume: false };

function reboundEntry(onHit: EffectAtom[]): OverlayEntry {
  return {
    id: REBOUND_ID,
    effects: [
      {
        kind: "triggered",
        on: "damage",
        optional: true,
        match: { family: "damage", ranged: true },
        effect: [{ op: "roll", count: 1, sides: 6, cmp: ">=", threshold: 4, on_hit: onHit }],
      },
    ],
  };
}

const OVERLAY = { ...SEED_OVERLAY, [REBOUND_ID]: reboundEntry([{ op: "resist_pending_damage" }, REFLECT]) };

function spawnRonin(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ronin");
  if (!cls) throw new Error("npcc_ronin not in the v3 fixture");
  const r = spawnNpc({ combatantId: "ronin", npcClass: cls, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(r.error);
  expect(r.value.base.npcFeatureEffectIds).toContain(REBOUND_ID);
  // Evasion 0 and Armor 0 pinned so the original attack always hits and its damage reads plainly.
  return { ...r.value, base: { ...r.value.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
}

const PILOT: PilotData = {
  id: "p1", callsign: "Anvil", name: "R. Kade", level: 2,
  mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
  skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
  mechs: [{
    id: "m1", name: "Bastion", frameId: "mf_drake", activeLoadoutIndex: 0,
    loadouts: [{
      id: "l1", name: "Default",
      mounts: [
        { type: "Main", slots: [{ weaponId: RIFLE }] },
        { type: "Main", slots: [{ weaponId: FUEL_ROD }] },
        { type: "Heavy", slots: [{ weaponId: MELEE }] },
      ],
    }],
  }],
  owner: "gm",
};

/** The same pilot flying a Drake with a Blast 1 Missile Rack. */
const AREA_PILOT: PilotData = {
  ...PILOT,
  mechs: [{ ...PILOT.mechs[0]!, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: MISSILES }] }] }] }],
};

function spawnDrake(at: { x: number; y: number }, pilotData: PilotData = PILOT): Combatant {
  const mech = unwrap(spawnMech({ combatantId: "drake", pilotData, mechIdx: 0, compendium: loadCoreCompendium() }));
  expect(mech.base.armor).toBe(3);
  expect(mech.base.evasion).toBe(7); // Drake 6 + Agility 1
  return { ...mech, pos: squareCell(at.x, at.y) };
}

function weaponKey(c: Combatant, id: string): string {
  const w = c.base.weapons?.find((x) => x.id === id);
  if (!w) throw new Error(`${id} not on ${c.id}'s loadout`);
  return weaponInstanceKey(w);
}

/** Set up the room, fire the Drake's `weapon` at the Ronin, answer Rebound's offer with `use`. */
function fire(opts: { dice: number[]; weapon: string; at?: { x: number; y: number }; pilot?: PilotData; aimCell?: boolean }) {
  const ronin = spawnRonin();
  const drake = spawnDrake(opts.at ?? { x: 3, y: 0 }, opts.pilot);
  const room = new EncounterRoom({ encounterId: "rebound", initial: emptyEncounter("rebound", "rebound"), dice: scriptedDiceSource(opts.dice), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of [ronin, drake]) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: drake.id } });
  room.handle(gmId, {
    type: "encounter_intent",
    intent: {
      type: "request_attack",
      attacker: drake.id,
      target: opts.aimCell ? { kind: "cell", cell: squareCell(0, 0) } : { kind: "unit", id: ronin.id },
      weapon: weaponKey(drake, opts.weapon),
      accuracy: 1,
    },
  });
  const offer = gm.last("encounter_prompt");
  if (offer !== undefined) {
    expect(offer.prompt.promptId).toBe(`${ronin.id}#0:${ronin.id}`);
    const answered = { ...offer.prompt.intent, choices: { [`${ronin.id}#0:${ronin.id}`]: "use" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered });
  }
  const change = gm.last("encounter_change");
  return { room, gm, ronin, drake, offer, lastPrompt: gm.last("encounter_prompt"), steps: (change?.resolution?.steps ?? []) as ResolvedStep[], warnings: change?.resolution?.warnings ?? [] };
}

const toHits = (steps: ResolvedStep[]) => steps.filter((s): s is ToHitStep => s.op === "to_hit");
const damageOn = (steps: ResolvedStep[], id: string) => steps.filter((s): s is DamageStep => s.op === "damage" && s.target === id);

describe("Phase 11.1 — Rebound's reflected attack", () => {
  test("4+ and the reflection hits: the Ronin resists, and the Drake takes its own rifle's damage through its own Armor", () => {
    // Original: d20 10, acc 3, dmg 5. Rebound 4. Reflection: d20 12, acc 2, dmg 6.
    const { room, ronin, drake, offer, lastPrompt, steps, warnings } = fire({ dice: [10, 3, 5, 4, 12, 2, 6], weapon: RIFLE });
    expect(offer).toBeDefined();
    // No reaction window on the reflection: the Drake is never offered Brace against its own shot.
    expect(lastPrompt?.prompt.promptId).toBe(offer!.prompt.promptId);
    const [original, reflected] = toHits(steps);
    expect(toHits(steps)).toHaveLength(2);
    expect(original!.target).toBe(ronin.id);
    expect(reflected!.attacker).toBe(drake.id);
    expect(reflected!.target).toBe(drake.id);
    // A fresh roll, with the same declared accuracy (+1 → one d6) as the original.
    expect(reflected!.d20).toBe(12);
    expect(reflected!.accuracy).toBe(2);
    expect(reflected!.statusAccuracy?.intent).toBe(1);
    expect(reflected!.vs).toBe("evasion");
    expect(reflected!.defense).toBe(drake.base.evasion);
    expect(reflected!.result).toBe("hit");

    const [onRonin] = damageOn(steps, ronin.id);
    expect(onRonin!.resisted).toBe(true);
    expect(onRonin!.final).toBe(3); // ceil(5 / 2)
    const [onDrake] = damageOn(steps, drake.id);
    expect(onDrake!.preMitigation).toBe(6);
    expect(onDrake!.armor).toBe(3);
    expect(onDrake!.final).toBe(3); // 6 − Armor 3, no Resistance
    // The reflection lands after the original's damage in the one resolution.
    expect(steps.indexOf(onDrake!)).toBeGreaterThan(steps.indexOf(onRonin!));

    expect(room.state.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp - 3);
    expect(room.state.combatants[drake.id]!.current.hp).toBe(drake.base.maxHp - 3);
    expect(steps.find((s) => s.op === "link")).toMatchObject({ op: "link", cause: "forced_attack", actor: drake.id, target: drake.id, repeat: true, weapon: { name: "Assault Rifle" } });
    // Only Rebound's reaction was spent.
    expect(room.state.activation.reactionUses[ronin.id]?.[REBOUND_ID]).toBe(1);
    expect(room.state.activation.reactionSlot[drake.id] ?? 1).toBe(1);
  });

  test("4+ and the reflection misses: the Ronin still resists; the Drake takes no HP damage", () => {
    // Reflection: d20 1, acc 1 → 1 + 1 + grit well under Evasion 7. The rifle's Reliable 2 floor
    // still applies to the miss and Armor 3 absorbs it.
    const { room, ronin, drake, steps } = fire({ dice: [10, 3, 5, 5, 1, 1], weapon: RIFLE });
    const reflected = toHits(steps)[1];
    expect(reflected).toBeDefined();
    expect(reflected!.target).toBe(drake.id);
    expect(reflected!.result).toBe("miss");
    expect(damageOn(steps, ronin.id)[0]!.resisted).toBe(true);
    const [floor] = damageOn(steps, drake.id);
    expect(floor!.preMitigation).toBe(2); // Reliable 2
    expect(floor!.armor).toBe(3);
    expect(floor!.final).toBe(0);
    expect(room.state.combatants[drake.id]!.current.hp).toBe(drake.base.maxHp);
  });

  test("1-3: no Resistance and no reflection", () => {
    // Exactly scripted: a reflection would draw a fourth die and exhaust the source.
    const { room, ronin, drake, offer, steps } = fire({ dice: [10, 3, 5, 3], weapon: RIFLE });
    expect(offer).toBeDefined();
    expect(toHits(steps)).toHaveLength(1);
    expect(damageOn(steps, ronin.id)[0]!.resisted).toBe(false);
    expect(damageOn(steps, drake.id)).toHaveLength(0);
    expect(room.state.combatants[drake.id]!.current.hp).toBe(drake.base.maxHp);
    expect(room.state.activation.reactionUses[ronin.id]?.[REBOUND_ID]).toBe(1);
  });

  test("a melee attack offers no Rebound, so nothing is reflected", () => {
    // Tactical Melee Weapon (1d6+2): d20 10, acc 3, dmg 4. No fourth die.
    const { room, ronin, drake, offer, steps } = fire({ dice: [10, 3, 4], weapon: MELEE, at: { x: 1, y: 0 } });
    expect(offer).toBeUndefined();
    expect(toHits(steps)).toHaveLength(1);
    expect(damageOn(steps, ronin.id)[0]!.final).toBe(6);
    expect(room.state.combatants[drake.id]!.current.hp).toBe(drake.base.maxHp);
    expect(room.state.activation.reactionUses[ronin.id]?.[REBOUND_ID]).toBeUndefined();
  });

  test("an area attack reflects only the attack against the Ronin, as one single-target attack", () => {
    // Missile Rack (1d3+1 explosive, Blast 1) aimed at the Ronin's cell. The fan-out pre-rolls its
    // shared damage (2, and 3 for a crit), then the Ronin's d20 10 and acc 3. Rebound 4. The
    // reflection: d20 12, acc 2, its own damage die 3.
    const { room, ronin, drake, steps } = fire({ dice: [2, 3, 10, 3, 4, 12, 2, 3], weapon: MISSILES, pilot: AREA_PILOT, aimCell: true });
    const hits = toHits(steps);
    expect(hits.map((h) => `${h.attacker}>${h.target}`)).toEqual([`${drake.id}>${ronin.id}`, `${drake.id}>${drake.id}`]);
    expect(damageOn(steps, ronin.id)).toHaveLength(1);
    const [onDrake] = damageOn(steps, drake.id);
    expect(onDrake!.preMitigation).toBe(4);
    expect(onDrake!.final).toBe(1); // 3 + 1 − Armor 3
    expect(room.state.combatants[drake.id]!.current.hp).toBe(drake.base.maxHp - 1);
  });

  test("the reflection spends no Limited use", () => {
    // Fuel Rod Gun (1d3+2 energy, Limited 3, range 3): original d20 10, acc 3, dmg 2. Rebound 6.
    // Reflection d20 12, acc 2, dmg 1.
    const { room, drake, steps } = fire({ dice: [10, 3, 2, 6, 12, 2, 1], weapon: FUEL_ROD, at: { x: 2, y: 0 } });
    expect(toHits(steps)).toHaveLength(2);
    const key = weaponKey(drake, FUEL_ROD);
    const limitedSteps = steps.filter((s) => s.op === "affordance_use_set");
    expect(limitedSteps).toHaveLength(1); // the original shot only
    const before = drake.current.affordanceState?.[key]?.uses ?? 0;
    expect(room.state.combatants[drake.id]!.current.affordanceState?.[key]?.uses).toBe(before + 1);
  });
});
