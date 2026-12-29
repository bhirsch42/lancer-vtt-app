/**
 * `npc-features-fielded-roster` Phase 17.3 and 17.4 — the Goliath's two engine-only traits, on a
 * REAL tier-1 Goliath spawned off the purchased v3 fixture (Size 3, `npcf_heavy_frame_goliath` and
 * `npcf_guardian_goliath` riding `base.npcFeatureEffectIds`), driven through a real
 * `EncounterRoom` except where noted.
 *
 * RAW (Core p.300):
 *   - Heavy Frame: "[rules text omitted] by smaller
 *     characters." Open fork F5 (adopted): only an effect whose ACTING character is smaller is
 *     blocked. No acting character, an object, or an equal-or-larger character applies.
 *   - Guardian: "Allied characters can use the Goliath for hard cover."
 *
 * Both overlay entries are TEST-LOCAL literals (17.5's tick authors them under the pack-writer
 * window), run through the real schema gate (`parseOverlayEntry`) first so the zod twin of each
 * new facet is exercised, not only the TS type.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, type Combatant, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  interpretEffect,
  parseOverlayEntry,
  resolve,
  diceInputSource,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  type LoadedOverlay,
  type NpcClassBlock,
  type OverlayEntry,
} from "@lancer-vtt/rules";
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
  prompts() {
    return this.received.filter((m): m is Extract<EncounterServerMessage, { type: "encounter_prompt" }> => m.type === "encounter_prompt");
  }
  /**
   * The broadcast carrying the primary resolution. Later spatial-recompute entries carry none, except
   * a grapple ended by broken adjacency, which posts its own `grapple_end` card (grapple-move-feel).
   */
  resolution() {
    const hit = [...this.received].reverse().find((m) => m.type === "encounter_change" && m.resolution !== undefined && m.resolution.kind !== "grapple_end") as
      | Extract<EncounterServerMessage, { type: "encounter_change" }>
      | undefined;
    return hit?.resolution;
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const EARTHSHAKER_JSON = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "overlay", "npcf_earthshaker_shells_bombard.json");
const HEAVY_FRAME_ID = "npcf_heavy_frame_goliath";
const GUARDIAN_ID = "npcf_guardian_goliath";
const IMPALE_ID = "npcf_impale_cataphract";
const UNTIL_REMOVED = { kind: "until_removed" } as const;

function gated(raw: unknown): OverlayEntry {
  const r = parseOverlayEntry(raw);
  if (!r.success) throw new Error(`schema gate refused a test-local entry: ${JSON.stringify(r.error)}`);
  return r.data;
}

/** The clause 17.5 authors for Heavy Frame. */
const HEAVY_FRAME = gated({
  id: HEAVY_FRAME_ID,
  effects: [{ kind: "modifier", mod: { immunity: [{ kind: "forced_move", from: "smaller_character" }, { kind: "status", name: "Prone", from: "smaller_character" }] } }],
});
/** The clause 17.5 authors for Guardian. */
const GUARDIAN = gated({ id: GUARDIAN_ID, effects: [{ kind: "modifier", mod: { coverToAllies: "hard" } }] });
/** 15.2's Impale clause, as `npcImpalePickAndDrag.integration.test.ts` carries it. */
const IMPALE: OverlayEntry = {
  id: IMPALE_ID,
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        { op: "move_self_toward_target", dist: 8, toward: "chosen", upTo: true },
        {
          op: "choose_from_area",
          prompt: "impale_target",
          in: { shape: "disk", size: 1, origin: "site", select: "character", passed_through: true },
          as: "target",
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              cause: "impale",
              accuracy: -1,
              on_fail: [
                { op: "add_status", status: "Grappled", target: "target", partner: "self", until: UNTIL_REMOVED },
                { op: "add_status", status: "Grappled", target: "self", partner: "target", until: UNTIL_REMOVED },
                { op: "place_adjacent", target: "target", to: "self" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const WITH_TRAITS: LoadedOverlay = { ...SEED_OVERLAY, [HEAVY_FRAME_ID]: HEAVY_FRAME, [GUARDIAN_ID]: GUARDIAN, [IMPALE_ID]: IMPALE };
const WITHOUT_TRAITS: LoadedOverlay = { ...SEED_OVERLAY, [IMPALE_ID]: IMPALE };

function spawnReal(classId: string, combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId);
  if (!npcClass) throw new Error(`${classId} not found in the v3 fixture`);
  const r = spawnNpc({ combatantId, npcClass, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(`spawnNpc failed for ${classId}: ${r.error}`);
  return r.value;
}

/** A real Goliath anchored at `(x, y)`: a Size-3 footprint covering x-1..x+1, y-1..y+1. */
function goliath(x: number, y: number): Combatant {
  const g = spawnReal("npcc_goliath", "goliath");
  expect(g.base.size).toBe(3);
  expect(g.base.npcFeatureEffectIds).toEqual(expect.arrayContaining([HEAVY_FRAME_ID, GUARDIAN_ID]));
  return { ...g, pos: squareCell(x, y) };
}

const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 0, sides: 0, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };
const KNOCKBACK_RIFLE: WeaponProfile = { ...RIFLE, id: "w_kb", name: "Knockback Rifle", tags: [{ id: "tg_knockback", val: 2 }] };

/** A hand-built mech of the given Size and side, carrying the two test rifles. */
function mech(id: string, opts: { x: number; y: number; size?: number; side?: "pc" | "npc" }): Combatant {
  return {
    id,
    kind: opts.side === "npc" ? "npc" : "mech",
    name: id,
    base: {
      allegiance: opts.side ?? "pc",
      maxHp: 30, maxHeat: 8, armor: 0, evasion: 5, edef: 8, speed: 4, size: opts.size ?? 1, attackBonus: 0, saveTarget: 10,
      weapons: [RIFLE, KNOCKBACK_RIFLE],
    },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(opts.x, opts.y),
  };
}

type Arena = { room: EncounterRoom; gm: FakeSocket; gmId: string };

function arena(combatants: Combatant[], dice: number[], overlay: LoadedOverlay = WITH_TRAITS): Arena {
  const room = new EncounterRoom({ encounterId: "goliath", initial: emptyEncounter("goliath", "goliath", "2d-square"), dice: scriptedDiceSource(dice), overlay });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of combatants) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  return { room, gm, gmId };
}

const pos = (a: Arena, id: string) => a.room.state.combatants[id]!.pos;
const statusNames = (a: Arena, id: string) => a.room.state.combatants[id]!.statuses.map((s) => s.name);
const warnings = (a: Arena) => (a.gm.resolution() as { warnings?: string[] } | undefined)?.warnings ?? [];
const heavyFrameWarnings = (a: Arena) => warnings(a).filter((w) => w.includes(HEAVY_FRAME_ID));

describe("Heavy Frame (17.3): a real Goliath can't be pushed, pulled or knocked Prone by a smaller character", () => {
  test("a rules-legal Size-1 Ram never reaches the veto: the Ram size gate refuses it first (RAW Ram is 'the same Size or smaller')", () => {
    const a = arena([goliath(5, 1), mech("small", { x: 3, y: 1 })], [20]);
    a.room.handle(a.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "small", target: { kind: "unit", id: "goliath" }, weapon: "act_ram", accuracy: 0, choices: { ram_push: "push" } } });
    expect(a.gm.last("encounter_command_rejected")?.category).toBe("illegal");
    expect(statusNames(a, "goliath")).not.toContain("Prone");
  });

  test("a GM-forced Size-1 Ram hits, but the Goliath is neither knocked Prone nor pushed, and the resolution names Heavy Frame for each", () => {
    const a = arena([goliath(5, 1), mech("small", { x: 3, y: 1 })], [15]);
    a.room.handle(a.gmId, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "small", target: { kind: "unit", id: "goliath" }, weapon: "act_ram", accuracy: 0, choices: { ram_push: "push" } } } });
    const steps = a.gm.resolution()!.steps as ResolvedStep[];
    expect(steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(steps.some((s) => s.op === "status_add" || s.op === "forced_move")).toBe(false);
    expect(statusNames(a, "goliath")).not.toContain("Prone");
    expect(pos(a, "goliath")).toEqual(squareCell(5, 1));
    expect(heavyFrameWarnings(a)).toEqual([
      `Goliath: can't be knocked Prone by a smaller character (${HEAVY_FRAME_ID}) — small is Size 1, Goliath is Size 3; not applied.`,
      `Goliath: can't be moved by a smaller character (${HEAVY_FRAME_ID}) — small is Size 1, Goliath is Size 3; not applied.`,
    ]);
  });

  test("a Size-3 Ram knocks the Goliath Prone and pushes it 1 space, with no Heavy Frame warning", () => {
    const a = arena([goliath(5, 1), mech("big", { x: 2, y: 1, size: 3 })], [20]);
    a.room.handle(a.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "big", target: { kind: "unit", id: "goliath" }, weapon: "act_ram", accuracy: 0, choices: { ram_push: "push" } } });
    expect(a.gm.last("encounter_command_rejected")).toBeUndefined();
    expect(statusNames(a, "goliath")).toContain("Prone");
    expect(pos(a, "goliath")).toEqual(squareCell(6, 1));
    expect(heavyFrameWarnings(a)).toEqual([]);
  });

  test("non-vacuity: without the Heavy Frame entry the same forced Size-1 Ram knocks the Goliath Prone and pushes it", () => {
    const a = arena([goliath(5, 1), mech("small", { x: 3, y: 1 })], [20], WITHOUT_TRAITS);
    a.room.handle(a.gmId, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "small", target: { kind: "unit", id: "goliath" }, weapon: "act_ram", accuracy: 0, choices: { ram_push: "push" } } } });
    expect(statusNames(a, "goliath")).toContain("Prone");
    expect(pos(a, "goliath")).toEqual(squareCell(6, 1));
  });

  test("Knockback 2 from a Size-1 shooter lands the damage but not the push; from a Size-3 shooter it pushes 2", () => {
    const small = arena([goliath(8, 1), mech("small", { x: 0, y: 1 })], [20]);
    small.room.handle(small.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "small", target: { kind: "unit", id: "goliath" }, weapon: "w_kb", accuracy: 0 } });
    expect(small.gm.last("encounter_command_rejected")).toBeUndefined();
    expect(small.room.state.combatants.goliath!.current.hp).toBeLessThan(small.room.state.combatants.goliath!.base.maxHp);
    expect(pos(small, "goliath")).toEqual(squareCell(8, 1));
    expect(heavyFrameWarnings(small)).toHaveLength(1);

    const big = arena([goliath(8, 1), mech("big", { x: 1, y: 1, size: 3 })], [20]);
    big.room.handle(big.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "big", target: { kind: "unit", id: "goliath" }, weapon: "w_kb", accuracy: 0 } });
    expect(pos(big, "goliath")).toEqual(squareCell(10, 1));
    expect(heavyFrameWarnings(big)).toEqual([]);
  });

  test("Impale: a real Size-1 Cataphract tramples through the Goliath, which fails its save and is Grappled, but is not pulled; the grapple then ends on broken adjacency", () => {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
    const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract")!;
    const cataphract = unwrap(spawnNpc({ combatantId: "boss", npcClass: cls, tier: 1, compendium: new Compendium([pack]) }));
    expect(cataphract.base.size).toBe(1);
    // A PC Goliath stand-in is not needed: Impale picks "a character", allies included.
    const a = arena([{ ...cataphract, name: "Prince", pos: squareCell(0, 1), statuses: [{ name: "Trampling", expiry: UNTIL_REMOVED }] }, goliath(5, 1)], [1, 1]);
    a.room.handle(a.gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: a.gmId, activation: freshActivation("npc") } });
    a.room.handle(a.gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: a.gmId, combatantId: "boss" } });
    a.room.handle(a.gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "boss", action: `${IMPALE_ID}:0` } });
    const echoed = a.gm.prompts().at(-1)!.prompt.intent;
    if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);
    a.room.handle(a.gmId, { type: "encounter_intent", intent: { ...echoed, toward: squareCell(8, 1) } });

    const ops = (a.gm.resolution()!.steps as { op: string; target?: string; actor?: string }[]).map((s) => `${s.op}:${s.target ?? s.actor ?? ""}`);
    expect(ops).toEqual(["forced_move:boss", "save:goliath", "status_add:goliath", "status_add:boss", "discharge_set:boss"]);
    expect(pos(a, "boss")).toEqual(squareCell(8, 1));
    expect(pos(a, "goliath")).toEqual(squareCell(5, 1));
    expect(heavyFrameWarnings(a)).toEqual([`Goliath: can't be pulled by a smaller character (${HEAVY_FRAME_ID}) — Prince is Size 1, Goliath is Size 3; not applied.`]);
    // The post-resolution grapple recompute sees the pair apart and ends the bind on both sides.
    expect(statusNames(a, "goliath")).not.toContain("Grappled");
    expect(statusNames(a, "boss")).not.toContain("Grappled");
    expect(a.gm.received.some((m) => m.type === "encounter_change" && m.resolution?.kind === "grapple_end")).toBe(true);
  });

  test("Earthshaker Shells: an ALLIED Bombard (Size 1 at tier 1 in v3) still can't knock the Goliath Prone — the rule is Size, not side; a Size-1 hostile in the same burst is knocked Prone", () => {
    const earthshaker = gated(JSON.parse(readFileSync(EARTHSHAKER_JSON, "utf8")));
    const bombard = { ...spawnReal("npcc_bombard", "bombard"), pos: squareCell(0, 1), statuses: [{ name: "Earthshaker Loaded", expiry: UNTIL_REMOVED }] };
    expect(bombard.base.size).toBe(1);
    expect(bombard.base.allegiance).toBe("npc");
    const shoot = (overlay: LoadedOverlay) => {
      const state = arena([bombard, mech("tgt", { x: 12, y: 1 }), mech("rim", { x: 12, y: 4 }), goliath(16, 1)], []).room.state;
      // Caught in the Burst 3, in id order: goliath, rim, tgt. Each fails (1) its Hull save; then the
      // Blast 2 fan-out rolls a d20 and the cannon's one Difficulty d6 per target it catches.
      const r = resolve({ state, intent: { type: "request_attack", attacker: "bombard", target: { kind: "unit", id: "tgt" }, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([1, 1, 1, 10, 3, 10, 3])), actorId: "gm", effects: { interactive: false, overlay: { ...overlay, [earthshaker.id]: earthshaker } } });
      if (!("steps" in r)) throw new Error("expected a resolution");
      return r;
    };
    const r = shoot(WITH_TRAITS);
    const saves = r.steps.filter((s) => s.op === "save").map((s) => (s as { actor: string }).actor);
    expect(saves).toContain("goliath");
    const proned = r.steps.filter((s): s is Extract<ResolvedStep, { op: "status_add" }> => s.op === "status_add" && s.status === "Prone").map((s) => s.target);
    expect(proned).not.toContain("goliath");
    expect(proned).toContain("tgt");
    expect(r.warnings).toContain(`Goliath: can't be knocked Prone by a smaller character (${HEAVY_FRAME_ID}) — ${bombard.name} is Size 1, Goliath is Size 3; not applied.`);

    const control = shoot(WITHOUT_TRAITS);
    expect(control.steps.some((s) => s.op === "status_add" && s.status === "Prone" && s.target === "goliath")).toBe(true);
  });
});

describe("Heavy Frame (17.3), rules tier: a push with no acting character, or from an object, applies (Open fork F5)", () => {
  const hazard: Combatant = {
    id: "vent", kind: "object", name: "Steam Vent", pos: squareCell(3, 1),
    base: { allegiance: "npc", maxHp: 10, maxHeat: 0, armor: 0, evasion: 5, edef: 5, speed: 0, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0 }, statuses: [],
  };
  const state = () => arena([goliath(5, 1), hazard, mech("small", { x: 0, y: 1 })], []).room.state;
  const push = (actors: { self?: string; target: string; attacker?: string }, awayFrom: "attacker" | "site") =>
    interpretEffect([{ op: "forced_move", dist: 2, target: "target", away_from: awayFrom }], {
      state: state(),
      actors,
      dice: scriptedDiceSource([]),
      overlay: WITH_TRAITS,
      site: squareCell(3, 1),
    });

  test("an object's push moves the Goliath", () => {
    const r = push({ self: "vent", attacker: "vent", target: "goliath" }, "attacker");
    expect(r.steps).toEqual([expect.objectContaining({ op: "forced_move", target: "goliath", to: squareCell(7, 1) })]);
    expect(r.warnings).toEqual([]);
  });

  test("a push with no acting combatant at all (away from a site) moves the Goliath", () => {
    const r = push({ target: "goliath" }, "site");
    expect(r.steps).toEqual([expect.objectContaining({ op: "forced_move", target: "goliath", to: squareCell(7, 1) })]);
  });

  test("control: the same push owned by a Size-1 character is vetoed", () => {
    const r = push({ self: "small", attacker: "small", target: "goliath" }, "site");
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes(HEAVY_FRAME_ID))).toBe(true);
  });
});

describe("Guardian (17.4): a real Goliath is hard cover for its allies only", () => {
  // The Goliath covers x 4..6, y 0..2. Attackers stand at (0,1); the covered unit stands at (7,1),
  // adjacent to the Goliath's far side. The rifle is flat 2 damage, so a shot draws a d20 plus the
  // cover Difficulty d6s.
  const shotFrom = (a: Arena, attacker: string, target: string) => {
    a.room.handle(a.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "w_rifle", accuracy: 0, choices: { [`brace:${target}`]: "decline" } } });
    expect(a.gm.last("encounter_command_rejected")).toBeUndefined();
    return (a.gm.resolution()!.steps as ResolvedStep[]).find((s) => s.op === "to_hit") as Extract<ResolvedStep, { op: "to_hit" }>;
  };

  test("an NPC ally behind the Goliath has hard cover (-2 accuracy) against a PC's shot", () => {
    const a = arena([goliath(5, 1), mech("pc", { x: 0, y: 1 }), mech("ally", { x: 7, y: 1, side: "npc" })], [15, 3, 3]);
    expect(shotFrom(a, "pc", "ally").statusAccuracy?.cover).toBe(-2);
  });

  test("non-vacuity: without the Guardian entry the same ally has no cover", () => {
    const a = arena([goliath(5, 1), mech("pc", { x: 0, y: 1 }), mech("ally", { x: 7, y: 1, side: "npc" })], [15], WITHOUT_TRAITS);
    expect(shotFrom(a, "pc", "ally").statusAccuracy?.cover).toBeUndefined();
  });

  test("a PC behind the Goliath has no cover from it against an NPC's shot", () => {
    const a = arena([goliath(5, 1), mech("npcShooter", { x: 0, y: 1, side: "npc" }), mech("pc", { x: 7, y: 1 })], [15]);
    expect(shotFrom(a, "npcShooter", "pc").statusAccuracy?.cover).toBeUndefined();
  });

  test("the Goliath gets no cover from itself", () => {
    const a = arena([goliath(5, 1), mech("pc", { x: 0, y: 1 })], [15]);
    expect(shotFrom(a, "pc", "goliath").statusAccuracy?.cover).toBeUndefined();
  });

  test("an ally two spaces behind the Goliath (not adjacent) gets soft cover, not hard: the ordinary hard-cover adjacency rule", () => {
    const a = arena([goliath(5, 1), mech("pc", { x: 0, y: 1 }), mech("ally", { x: 8, y: 1, side: "npc" })], [15, 3]);
    expect(shotFrom(a, "pc", "ally").statusAccuracy?.cover).toBe(-1);
  });
});
