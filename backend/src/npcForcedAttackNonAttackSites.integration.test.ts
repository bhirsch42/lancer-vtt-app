/**
 * `npc-features-fielded-roster` 13.3a — Aggression fires and swings at every NON-ATTACK damage site,
 * and on an Overwatch shot mid-move.
 *
 * The non-attack sites reach `on:"damage"` through the trigger bus (`fireDamageTakenInto`,
 * `decisions/0175`). Each emitter now reports its post-mitigation amount (`DamageReport.final`),
 * which becomes the bus event's `dealt` fact, so a `match: { dealt: true }` clause fires there; the
 * `forced_attack` it queues is resolved by `resolveForcedAttacks` and folded into the same
 * `damage_trigger` entry. One test per emitter: GM damage, burn, dangerous terrain, a mine, a
 * bulldoze run-over, a Trample hit (on a move and on a Charge), plus the absorbed-hit control and the GM-damage Brace halt.
 *
 * **The clause is the SHIPPED `npcf_aggression_berserker`** read from the built sidecar:
 * `match: { dealt: true }`, the latch gate, then `choose_random` over the characters adjacent to
 * the Berserker → a Chain Axe `forced_attack`. Its carrier is a REAL Berserker spawned from the
 * purchased v3 fixture.
 *
 * **Dice.** Each board puts exactly one character adjacent to the Berserker after the damage, so
 * the pick draws no die. The Chain Axe then draws one d20 (+1 vs Evasion 5; flat 7 kinetic). Every
 * script ends in `99`s, a tripwire for a draw nobody planned.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { customTerrainCell, emptyEncounter, freshActivation, resourceCapKey, squareCell, TERRAFORMING_STATUS, type Cell, type Combatant, type ResolvedStep, type ToHitStep } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, spawnMine, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

/** An echoed prompt intent with recorded answers — assigned through a variable, as the room re-submits it. */
function withChoices(intent: EncounterIntent, choices: Record<string, string>): EncounterIntent {
  const prior = "choices" in intent ? intent.choices : undefined;
  const answered = { ...intent, choices: { ...prior, ...choices } };
  return answered;
}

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

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const AGGRESSION_ID = "npcf_aggression_berserker";
/** Aggression's round cap counter on the Berserker (`event-engine-costs` 6.2). */
const LATCH = resourceCapKey("aggression");
const latched = (room: EncounterRoom): boolean => (room.state.combatants.bers!.current.resources?.[LATCH] ?? 0) > 0;

/** The SHIPPED Aggression entry, through the real `parseOverlayEntry` gate, so a change to the entry reaches these sites. */
function shippedEntry(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${id}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped sidecar entry "${id}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

const AGGRESSION = shippedEntry(AGGRESSION_ID);

const OVERLAY = { ...SEED_OVERLAY, [AGGRESSION_ID]: AGGRESSION };

/** A real tier-1 Berserker (HP 12, Armor 1, Chain Axe), GM-controlled. */
function berserker(pos: Cell, extra?: { burn?: number }): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker");
  if (!cls) throw new Error("npcc_berserker not in the v3 fixture");
  const r = spawnNpc({ combatantId: "bers", npcClass: cls, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(r.error);
  expect(r.value.base.npcFeatureEffectIds).toContain(AGGRESSION_ID);
  return { ...r.value, pos, current: { ...r.value.current, ...(extra?.burn !== undefined ? { burn: extra.burn } : {}) } };
}

/** An allied NPC, Evasion 5, the one character in reach of the swing. */
function ally(pos: Cell): Combatant {
  return {
    id: "ally",
    kind: "npc",
    name: "ally",
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

/** A player mech (bob's), Evasion 5. */
function pcMech(id: string, pos: Cell, extra?: { size?: number; speed?: number; statuses?: Combatant["statuses"]; weapons?: NonNullable<Combatant["base"]["weapons"]> }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    controllerSlotId: "bob",
    pos,
    base: {
      allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: extra?.speed ?? 4, size: extra?.size ?? 1, attackBonus: 0, saveTarget: 11, maxStructure: 4, maxStress: 4,
      ...(extra?.weapons !== undefined ? { weapons: extra.weapons } : {}),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: extra?.statuses ?? [],
  };
}

function arena(args: { encounterId: string; dice: number[]; cs: Combatant[]; mapRadius?: number; overlay?: Record<string, OverlayEntry> }) {
  const { encounterId, dice, cs, mapRadius, overlay = OVERLAY } = args;
  const room = new EncounterRoom({
    encounterId,
    initial: { ...emptyEncounter(encounterId, encounterId, "2d-square"), ...(mapRadius !== undefined ? { mapRadius } : {}) },
    roleOf,
    dice: scriptedDiceSource(dice),
    overlay,
  });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const bob = new FakeSocket();
  const bobId = room.join(bob, "bob");
  const command = (c: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...c } as never });
  for (const c of cs) command({ type: "add_combatant", combatant: c });
  return { room, gm, bob, gmId, bobId, command };
}

/** The retained log's `damage_trigger` entries from `from` on. */
function damageTriggers(room: EncounterRoom, from: number) {
  return room.retainedLog().slice(from).filter((e) => e.kind === "damage_trigger");
}

const swings = (steps: readonly ResolvedStep[]) => steps.filter((s): s is ToHitStep => s.op === "to_hit").map((t) => [t.attacker, t.target]);

/** The shared assertion: one `damage_trigger` entry, carrying the latch and the Berserker's Chain Axe swing at `victim`. */
function expectSwingAt(args: { room: EncounterRoom; logBefore: number; victim: string }): void {
  const { room, logBefore, victim } = args;
  const fires = damageTriggers(room, logBefore);
  expect(fires).toHaveLength(1);
  expect(swings(fires[0]!.steps)).toEqual([["bers", victim]]);
  expect(fires[0]!.steps.some((s) => s.op === "damage" && s.target === victim && s.final === 7)).toBe(true);
  expect(latched(room)).toBe(true);
}

describe("GM-adjudicated damage (refereeGmDamage)", () => {
  test("5 kinetic into Armor 1 deals 4: Aggression fires on the bus and the Chain Axe swings at the ally, on a COMMS card", () => {
    const { room, gm, gmId } = arena({ encounterId: "aggr-gm", dice: [10, 99, 99], cs: [berserker(squareCell(0, 0)), ally(squareCell(1, 0))] });
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "bers", amount: 5, damageType: "kinetic" } });

    expect(room.state.combatants.bers!.current.hp).toBe(8);
    expect(room.state.combatants.ally!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "ally" });
    const card = [...gm.received].reverse().find((m) => m.type === "encounter_change" && m.resolution?.kind === "damage_trigger") as Extract<EncounterServerMessage, { type: "encounter_change" }> | undefined;
    expect(((card?.resolution?.steps ?? []) as ResolvedStep[]).find((s) => s.op === "link")).toMatchObject({ op: "link", cause: "forced_attack", actor: "bers", target: "ally", weapon: { name: "Chain Axe" } });
  });

  test("control: 1 kinetic into Armor 1 deals 0 — no latch, no swing (the swing die would read 99)", () => {
    const { room, gmId } = arena({ encounterId: "aggr-gm-absorbed", dice: [99, 99], cs: [berserker(squareCell(0, 0)), ally(squareCell(1, 0))] });
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "bers", amount: 1, damageType: "kinetic" } });

    expect(damageTriggers(room, logBefore)).toHaveLength(0);
    expect(latched(room)).toBe(false);
    expect(room.state.combatants.ally!.current.hp).toBe(20);
  });

  test("the swing at a PC halts on its Brace offer; the answered re-submit replays the swing and lands it", () => {
    const { room, gm, gmId, command } = arena({ encounterId: "aggr-gm-brace", dice: [10, 99, 99], cs: [berserker(squareCell(0, 0)), pcMech("pc1", squareCell(1, 0))] });
    // Reactions are offered only while a turn is in progress (`gatherReaction`).
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "bers" });
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "bers", amount: 5, damageType: "kinetic" } });

    const prompt = gm.last("encounter_prompt");
    expect(prompt?.prompt.promptId).toBe("brace:pc1");
    expect(room.state.combatants.bers!.current.hp).toBe(12); // nothing applied at the halt

    room.handle(gmId, { type: "encounter_intent", intent: withChoices(prompt!.prompt.intent, { "brace:pc1": "decline" }) });

    expect(room.state.combatants.bers!.current.hp).toBe(8);
    expect(room.state.combatants.pc1!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "pc1" });
  });
});

describe("a failed burn tick (refereeCommand.tickBurnInto)", () => {
  test("2 marked burn at the Berserker's end of turn: the tick fails, the burn lands, and the Chain Axe swings", () => {
    // Draws: the ENGINEERING check (1 fails), then the swing's d20.
    const { room, gmId, command } = arena({ encounterId: "aggr-burn", dice: [1, 10, 99, 99], cs: [berserker(squareCell(0, 0), { burn: 2 }), ally(squareCell(1, 0))] });
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "bers" });
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "bers" } });

    expect(room.state.combatants.bers!.current.hp).toBe(10);
    expect(room.state.combatants.ally!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "ally" });
  });
});

describe("dangerous terrain (moveFollowups.tickDangerousTerrainInto)", () => {
  test("the Berserker walks into lava, fails ENGINEERING, and swings at the ally beside it", () => {
    const LAVA = squareCell(1, 0);
    // Draws: the ENGINEERING check, then the swing's d20.
    const { room, gmId, command } = arena({ encounterId: "aggr-terrain", dice: [1, 10, 99, 99], cs: [berserker(squareCell(0, 0)), ally(squareCell(2, 0))] });
    command({ type: "set_terrain", cell: LAVA, terrain: customTerrainCell({ dangerous: true, hazard: "kinetic" }) });
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "bers" });
    const hpBefore = room.state.combatants.bers!.current.hp;
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "bers", to: LAVA } });

    expect(room.state.combatants.bers!.pos).toEqual(LAVA);
    expect(room.state.combatants.bers!.current.hp).toBeLessThan(hpBefore);
    expect(room.state.combatants.ally!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "ally" });
  });
});

describe("a mine's proximity burst (moveFollowups.triggerMinesInto)", () => {
  test("the Berserker walks up to a mine, fails the save, takes the burst, and swings at the ally beside it", () => {
    const mine = { ...unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 })), pos: squareCell(3, 0) };
    // Draws: the burst's 1d6 (6), the Berserker's SYSTEMS save (1 fails), then the swing's d20.
    const { room, gmId, command } = arena({ encounterId: "aggr-mine", dice: [6, 1, 10, 99, 99], cs: [berserker(squareCell(0, 0)), ally(squareCell(1, 1)), mine] });
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "bers" });
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "bers", to: squareCell(2, 0) } });

    expect(room.state.combatants.mine1).toBeUndefined();
    expect(room.state.combatants.bers!.current.hp).toBe(7);
    expect(room.state.combatants.ally!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "ally" });
  });
});

describe("a bulldoze run-over (moveFollowups.bulldozeInto)", () => {
  test("a Terraforming rig drives over the Berserker; knocked clear, it swings at the ally beside its landing", () => {
    // A size-4 rig from (0,0) to (8,0) sweeps (6,1); the knockback lands the Berserker on (4,3),
    // beside the ally at (5,4), which stands outside the swept band and out of the rig's reach at the start (no Overwatch offer). Draws: the run-over's 2d6
    // (3+3 = 6, 5 after Armor), then the swing's d20.
    const rig = pcMech("rig", squareCell(0, 0), { size: 4, speed: 12, statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }] });
    const { room, bobId, command } = arena({ encounterId: "aggr-bulldoze", dice: [3, 3, 10, 99, 99], cs: [rig, berserker(squareCell(6, 1)), ally(squareCell(5, 4))], mapRadius: 20 });
    command({ type: "set_activation", activation: freshActivation("pc") });
    command({ type: "activate_unit", combatantId: "rig" });
    const logBefore = room.retainedLog().length;

    room.handle(bobId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(8, 0) } });

    expect(room.state.combatants.bers!.pos).toEqual(squareCell(4, 3));
    expect(room.state.combatants.bers!.current.hp).toBe(7);
    expect(room.state.combatants.ally!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "ally" });
  });
});

describe("an Overwatch shot mid-move (the shot is its own request_attack through refereeIntent)", () => {
  test("a PC's Overwatch damages the moving Berserker, which swings back at the PC inside the Overwatch resolution", () => {
    const axe: NonNullable<Combatant["base"]["weapons"]>[number] = {
      id: "mw_test_axe", name: "Axe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0,
    };
    // Draws: the Overwatch d20 (20 vs Evasion; a crit is fine), its damage, then the swing's d20.
    const bers = berserker(squareCell(0, 0));
    const { room, gm, gmId, bobId, command } = arena({ encounterId: "aggr-overwatch", dice: [10, 5, 10, 99, 99], cs: [{ ...bers, base: { ...bers.base, evasion: 0 } }, pcMech("pc1", squareCell(1, 1), { weapons: [axe] })] });
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "bers" });

    // The Berserker leaves pc1's threat: the move halts on pc1's Overwatch offer.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "bers", to: squareCell(-3, 0) } });
    const offer = gm.last("encounter_prompt");
    expect(offer?.prompt.promptId).toContain("overwatch");
    // pc1 takes the shot: its own reaction attack, resolved before the move re-submits.
    room.handle(bobId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "pc1", target: { kind: "unit", id: "bers" }, weapon: "mw_test_axe", accuracy: 0, reaction: true } });

    // pc1 spent its one reaction on the Overwatch, so the swing back offers no Brace and lands.
    const shot = [...gm.received].reverse().find((m) => m.type === "encounter_change" && m.resolution !== undefined && (m.resolution.steps as ResolvedStep[]).some((s) => s.op === "to_hit"));
    const steps = (shot as Extract<EncounterServerMessage, { type: "encounter_change" }>).resolution!.steps as ResolvedStep[];
    expect(swings(steps)).toEqual([
      ["pc1", "bers"],
      ["bers", "pc1"],
    ]);
    expect(room.state.combatants.bers!.current.hp).toBe(8);
    expect(room.state.combatants.pc1!.current.hp).toBe(13);
    expect(latched(room)).toBe(true);
  });
});

describe("a Trample hit (moveFollowups.trampleInto)", () => {
  const TRAMPLE_ID = "npcf_trample_cataphract";
  const CHARGE_ID = "npcf_charge_cataphract";
  const TRAMPLE_OVERLAY = { ...OVERLAY, [TRAMPLE_ID]: shippedEntry(TRAMPLE_ID), [CHARGE_ID]: shippedEntry(CHARGE_ID) };

  /** A real tier-1 Cataphract (Trample: 2 kinetic per crossed character), with the optional Charge. */
  function cataphract(pos: Cell): Combatant {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
    const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
    if (!cls) throw new Error("npcc_cataphract not in the v3 fixture");
    const r = spawnNpc({ combatantId: "cat", npcClass: cls, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [CHARGE_ID] });
    if (!r.ok) throw new Error(r.error);
    expect(r.value.base.npcFeatureEffectIds).toContain(TRAMPLE_ID);
    return { ...r.value, pos };
  }

  test("a request_move through the Berserker: Trample's 2 kinetic into Armor 1 deals 1, and the Chain Axe swings at the ally", () => {
    const { room, gmId, command } = arena({ encounterId: "aggr-trample", dice: [10, 99, 99], cs: [cataphract(squareCell(0, 0)), berserker(squareCell(2, 0)), ally(squareCell(2, 1))], mapRadius: 20, overlay: TRAMPLE_OVERLAY });
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "cat" });
    expect(room.state.combatants.cat!.statuses.some((s) => s.name === "Trampling")).toBe(true);
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "cat", to: squareCell(4, 0), path: [0, 1, 2, 3, 4].map((x) => squareCell(x, 0)) } });

    expect(room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    expect(room.state.combatants.bers!.current.hp).toBe(11);
    expect(room.state.combatants.ally!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "ally" });
  });

  test("a Charge through the Berserker (an activation's own move) swings the Chain Axe the same way", () => {
    const { room, gm, gmId, command } = arena({ encounterId: "aggr-trample-charge", dice: [10, 99, 99], cs: [cataphract(squareCell(0, 0)), berserker(squareCell(2, 0)), ally(squareCell(2, 1))], mapRadius: 20, overlay: TRAMPLE_OVERLAY });
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "cat" });
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "cat", action: `${CHARGE_ID}:0` } });
    const prompt = gm.last("encounter_prompt")!;
    expect(prompt.prompt.answerKind).toBe("direction");
    const echoed = prompt.prompt.intent;
    if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);
    room.handle(gmId, { type: "encounter_intent", intent: { ...echoed, toward: squareCell(4, 0) } });

    expect(room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    expect(room.state.combatants.bers!.current.hp).toBe(11);
    expect(room.state.combatants.ally!.current.hp).toBe(13);
    expectSwingAt({ room, logBefore, victim: "ally" });
  });
});
