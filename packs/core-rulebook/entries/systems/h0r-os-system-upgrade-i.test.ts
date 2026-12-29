/**
 * Entry test — `ms_h0r_os_system_upgrade_i`'s Invade options.
 *
 * PUPPET SYSTEM: "Your target moves its maximum Speed in a direction of your choice. They can be
 * moved into hazardous areas and other obstacles, but are still affected by difficult terrain,
 * obstructions, and so on. This movement is involuntary, but provokes reactions and Engagement as
 * normal and doesn't count as Knockback, pushing, or pulling." (Ruling 9.)
 *
 * EJECT POWER CORES: "Your target becomes Jammed until the end of their next turn ... Characters
 * adjacent to your target take 2 energy damage. This can only be used 1/scene on each character."
 * (Ruling 7: per invader per target; everyone adjacent, the invader included.)
 *
 * Whiz carries the system through a real `spawnMech` and invades through the real referee.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, customTerrainCell, squareCell, type Cell, type Combatant, type EncounterState, type PilotData, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  statusCleanupSteps,
  forcedMoveTowardPromptId,
  gatherInvadeOptions,
  interpretEffect,
  MOVE_CHECKPOINT_CONSUMERS,
  moveCheckpointPromptId,
  OVERWATCH_CHECKPOINT_ID,
  refereeIntent,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  spawnNpc,
  type LoadedOverlay,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const SYSTEM = "ms_h0r_os_system_upgrade_i";
const VIRAL = "ms_viral_logic_suite";
const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  [SYSTEM]: loadEntry(SYSTEM),
  [VIRAL]: loadEntry(VIRAL),
  Banish: loadEntry("Banish"),
  Stasis: loadEntry("Stasis"),
  npcf_heavy_frame_goliath: loadEntry("npcf_heavy_frame_goliath"),
};
const PUPPET = `${SYSTEM}#puppet_system`;
const EJECT = `${SYSTEM}#eject_power_cores`;

const compendium = loadCoreCompendium();

function invader(id: string, systems: string[]): Combatant {
  const pilot: PilotData = {
    id: `p-${id}`,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 0, agi: 0, sys: 2, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: id, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
  const r = spawnMech({ combatantId: id, pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return { ...r.value, name: id };
}

/** Place each `[id, x, y]` with the GM's free placement. */
function placed(state: EncounterState, at: readonly (readonly [string, number, number])[]): EncounterState {
  let s = state;
  for (const [id, x, y] of at) s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(x, y) })).state;
  return s;
}

/** Whiz at (0,6); Ronin (hostile, Speed 4, E-Defense 8) at (0,0), with the row east of it open. */
function field(opts: { systems?: string[]; extra?: Combatant[]; at?: (readonly [string, number, number])[] } = {}): EncounterState {
  const ronin = combatant("Ronin", { allegiance: "npc", kind: "mech", edef: 8, speed: 4, maxHeat: 20 });
  return placed(arena(invader("Whiz", opts.systems ?? [SYSTEM]), ronin, ...(opts.extra ?? [])), [["Whiz", 0, 6], ["Ronin", 0, 0], ...(opts.at ?? [])]);
}

const invade = (choices: Record<string, string>, extra: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "Whiz",
  target: { kind: "unit", id: "Ronin" },
  accuracy: 0,
  tech: true,
  weapon: "act_invade",
  choices,
  ...extra,
});

/** Whiz's Puppet System on `target` (a d20 of 15 hits E-Defense 8), heading for `toward`. */
function puppet(state: EncounterState, toward: Cell, opts: { target?: string; choices?: Record<string, string> } = {}) {
  const intent = invade({ invade_option: PUPPET, ...opts.choices }, { reactionToward: toward, target: { kind: "unit", id: opts.target ?? "Ronin" } });
  return refereeIntent(state, intent, { actorId: "Whiz", dice: scriptedDiceSource([15]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
}

function puppeted(state: EncounterState, toward: Cell, target = "Ronin"): EncounterState {
  const plan = puppet(state, toward, { target });
  if (plan.rejection) throw new Error(plan.rejection.message);
  if (plan.needsDecision) throw new Error(`halted on ${plan.needsDecision.promptId}`);
  return plan.finalState;
}

const posOf = (state: EncounterState, id: string) => state.combatants[id]!.pos;
const EAST = squareCell(1, 0);

describe("H0R_OS System Upgrade I — Puppet System", () => {
  test("the invader picks the direction on the board", () => {
    const r = resolve({ state: field(), intent: invade({ invade_option: PUPPET }), input: diceInputSource(scriptedDiceSource([15])), actorId: "Whiz", effects: { interactive: true, overlay: OVERLAY } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r).toMatchObject({ who: "Whiz", answerKind: "direction", promptId: forcedMoveTowardPromptId("Whiz") });
  });

  test("Ronin walks its full Speed of 4 along the heading; the picked cell sets only the heading", () => {
    expect(posOf(puppeted(field(), EAST), "Ronin")).toEqual(squareCell(4, 0));
  });

  test("difficult terrain costs: a 2-cost space on the line leaves Ronin at 3", () => {
    const state = unwrap(applyEncounter(field(), { type: "set_terrain", actorId: "gm", cell: squareCell(2, 0), terrain: customTerrainCell({ moveCost: 2 }) })).state;
    expect(posOf(puppeted(state, EAST), "Ronin")).toEqual(squareCell(3, 0));
  });

  test("an obstruction stops it", () => {
    const state = unwrap(applyEncounter(field(), { type: "set_terrain", actorId: "gm", cell: squareCell(3, 0), terrain: customTerrainCell({ blocksMovement: true }) })).state;
    expect(posOf(puppeted(state, EAST), "Ronin")).toEqual(squareCell(2, 0));
  });

  test("becoming Engaged ends it: a hostile of equal Size beside the line stops Ronin where it engages", () => {
    const state = field({ extra: [combatant("Brute", { allegiance: "pc" })], at: [["Brute", 3, 1]] });
    expect(posOf(puppeted(state, EAST), "Ronin")).toEqual(squareCell(2, 0));
  });

  test("it provokes Overwatch: a watcher threatening Ronin's start is asked first, and its decline lets the walk finish", () => {
    const LANCE: WeaponProfile = {
      id: "mw_test_lance", name: "Lance", mount: "Main", type: "Melee",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 3 }],
    } as WeaponProfile;
    // Reactions exist only in sequenced combat, so Whiz invades on its own turn.
    const fielded = field({ extra: [combatant("Gunner", { allegiance: "pc", weapons: [LANCE] })], at: [["Gunner", 0, 2]] });
    const state = unwrap(applyEncounter(fielded, { type: "activate_unit", actorId: "gm", combatantId: "Whiz" })).state;
    const prompt = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "Gunner");
    const halted = puppet(state, EAST);
    expect(halted.needsDecision).toMatchObject({ who: "Gunner", promptId: prompt });
    expect(posOf(halted.finalState, "Ronin")).toEqual(squareCell(0, 0));
    const answered = puppet(state, EAST, { choices: { [prompt]: "decline" } });
    expect(answered.needsDecision).toBeUndefined();
    expect(posOf(answered.finalState, "Ronin")).toEqual(squareCell(4, 0));
  });

  test("push immunity doesn't stop it: Whiz moves a real Size 3 Goliath, which a Size 1 push can't", () => {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
    const goliathClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_goliath")!;
    const goliath = unwrap(spawnNpc({ combatantId: "Goliath", npcClass: goliathClass, tier: 1, compendium: new Compendium([pack]) }));
    const state = placed(arena(invader("Whiz", [SYSTEM]), goliath), [["Whiz", 0, 12], ["Goliath", 4, 4]]);
    const push = interpretEffect([{ op: "forced_move", dist: 2, target: "target", toward: "chosen" }], {
      state, actors: { self: "Whiz", attacker: "Whiz", target: "Goliath" }, dice: scriptedDiceSource([]), overlay: OVERLAY, toward: squareCell(5, 4),
    });
    expect(push.steps).toEqual([]);
    const plan = refereeIntent(state, invade({ invade_option: PUPPET }, { reactionToward: squareCell(5, 4), target: { kind: "unit", id: "Goliath" } }), { actorId: "Whiz", dice: scriptedDiceSource([20]), overlay: OVERLAY, checkpointConsumers: [] });
    if (plan.rejection) throw new Error(plan.rejection.message);
    expect(posOf(plan.finalState, "Goliath")).toEqual(squareCell(4 + goliath.base.speed, 4));
  });

  test("Stasis's immunity to involuntary movement stops it", () => {
    const stasised = field({});
    const frozen = { ...stasised, combatants: { ...stasised.combatants, Ronin: { ...stasised.combatants.Ronin!, statuses: [{ name: "Stasis", expiry: { kind: "turn" as const, edge: "end" as const, who: "target" as const } }] } } };
    const puppetAtom = loadEntry(SYSTEM).effects.find((e) => e.kind === "invade_option" && e.key === "puppet_system");
    if (puppetAtom?.kind !== "invade_option") throw new Error("no puppet_system option");
    const r = interpretEffect(puppetAtom.effect, { state: frozen, actors: { self: "Whiz", attacker: "Whiz", target: "Ronin" }, dice: scriptedDiceSource([]), overlay: OVERLAY, toward: EAST });
    expect(r.steps).toEqual([]);
    expect(r.warnings).toContain("Ronin: IMMUNE — can't be moved involuntarily; move not applied.");
  });

  test("the walk is involuntary: a Banished Ronin takes only the Invade's own 2 Heat", () => {
    const state = field({ systems: [SYSTEM, VIRAL] });
    const banish = refereeIntent(state, invade({ invade_option: `${VIRAL}#banish` }), { actorId: "Whiz", dice: scriptedDiceSource([15]), overlay: OVERLAY, checkpointConsumers: [] });
    if (banish.rejection) throw new Error(banish.rejection.message);
    const banished = banish.finalState;
    expect(banished.combatants.Ronin!.statuses.map((s) => s.name)).toContain("Banish");
    const heat = banished.combatants.Ronin!.current.heat ?? 0;
    const after = puppeted(banished, EAST);
    expect(posOf(after, "Ronin")).toEqual(squareCell(4, 0));
    expect(after.combatants.Ronin!.current.heat ?? 0).toBe(heat + 2);
  });
});

describe("H0R_OS System Upgrade I — Eject Power Cores", () => {
  /** Whiz adjacent to Ronin at (0,1), Brute adjacent at (1,0), Gamma two away at (2,0). */
  function ejectField(): EncounterState {
    const extra = [combatant("Brute", { allegiance: "npc" }), combatant("Gamma", { allegiance: "npc" }), invader("Vex", [SYSTEM])];
    const at = [["Whiz", 0, 1], ["Brute", 1, 0], ["Gamma", 2, 0], ["Vex", 0, 9]] as const;
    return placed(field({ extra }), at);
  }

  function ejected(state: EncounterState, attacker = "Whiz"): EncounterState {
    const plan = refereeIntent(state, invade({ invade_option: EJECT }, { attacker }), { actorId: attacker, dice: scriptedDiceSource([15]), overlay: OVERLAY, checkpointConsumers: [] });
    if (plan.rejection) throw new Error(plan.rejection.message);
    return plan.finalState;
  }

  const hp = (state: EncounterState, id: string) => state.combatants[id]!.current.hp;

  test("Ronin is Jammed until the end of its next turn", () => {
    const state = ejected(ejectField());
    expect(state.combatants.Ronin!.statuses.find((s) => s.name === "Jammed")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "Ronin", turnOrdinal: 9 })).toContainEqual(expect.objectContaining({ target: "Ronin", status: "Jammed" }));
  });

  test("every character adjacent to Ronin takes 2 energy, the invader included; Ronin and a character two away don't", () => {
    const before = ejectField();
    const after = ejected(before);
    for (const id of ["Whiz", "Brute"]) expect(hp(before, id) - hp(after, id)).toBe(2);
    for (const id of ["Ronin", "Gamma"]) expect(hp(after, id)).toBe(hp(before, id));
  });

  /** The options Ronin's post-hit Invade menu offers `attacker`. */
  function offered(state: EncounterState, attacker: string): string[] {
    const r = resolve({ state, intent: invade({}, { attacker }), input: diceInputSource(scriptedDiceSource([15])), actorId: attacker, effects: { interactive: true, overlay: OVERLAY } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    return r.options.map((o) => o.id);
  }

  test("1/scene per invader per target: Whiz's second use on Ronin is filtered and refused, Vex is still offered it", () => {
    const once = ejected(ejectField());
    expect(offered(ejectField(), "Whiz")).toContain(EJECT);
    expect(offered(once, "Whiz")).not.toContain(EJECT);
    expect(offered(once, "Whiz")).toContain(PUPPET);
    const again = refereeIntent(once, invade({ invade_option: EJECT }), { actorId: "Whiz", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expect(again.rejection).toBeDefined();
    expect(offered(once, "Vex")).toContain(EJECT);
    // The use is a per-target scene cap on Whiz (event-engine-costs 6.3), not a marker on Ronin.
    expect(once.combatants.Whiz!.current.resources?.["consume_cap:scene:eject_power_cores@Ronin"]).toBe(1);
    expect(once.combatants.Ronin!.statuses.map((s) => s.name)).not.toContain("Eject Power Cores Used");
  });
});

describe("H0R_OS System Upgrade I — the wrong carrier", () => {
  test("a mech without the system is offered none of its options", () => {
    expect(gatherInvadeOptions(field(), "Whiz", OVERLAY).map((o) => o.id)).toEqual([PUPPET, EJECT]);
    expect(gatherInvadeOptions(field({ systems: [] }), "Whiz", OVERLAY)).toEqual([]);
  });

  test("its pre-answered Puppet System is refused before the dice", () => {
    const plan = refereeIntent(field({ systems: [] }), invade({ invade_option: PUPPET }, { reactionToward: EAST }), { actorId: "Whiz", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expect(plan.rejection?.message).toContain(`has no invade option "${PUPPET}"`);
  });
});
