/**
 * Covering Fire's reaction shot on the real Beakman (`t_heavy_gunner:1`, Core p.97): "you may
 * attack them as a reaction with a HEAVY ranged weapon for half damage, Heat, or Burn". lancer-data
 * files it as its own 1/round reaction, not Overwatch.
 *
 * The shot used to run Overwatch's gates: the Anti-Materiel Rifle (Beakman's only Heavy ranged
 * weapon, Ordnance) was refused as "never used for Overwatch" and the Thermal Rifle was measured
 * against its Threat, a non-Heavy adjacent shot at the marked target was halved, and the shot
 * spent Overwatch. `reactionShotGrant` (`packages/rules/src/encounter/economy/reactionShot.ts`)
 * now names the shot for the gates, the cost and the room's halving stamp alike.
 *
 * Beakman is Warbler's live build (2026-09-23 roster), spawned through the real adapter; the core
 * rulebook sidecar is loaded as it ships. The target is an enemy `npc` unit (no Brace halt).
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { customTerrainCell, emptyEncounter, freshActivation, squareCell, worldFor, type Cell, type Combatant, type PilotData } from "@lancer-vtt/domain";
import {
  loadSidecarChain,
  mergeOverlays,
  MOVE_CHECKPOINT_CONSUMERS,
  moveCheckpointPromptId,
  parseSidecar,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  type LoadedOverlay,
  type MoveCheckpointConsumer,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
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
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
  }
}

const CORE = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");

/** The core-rulebook sidecar exactly as it ships, merged over the seed. */
function coreOverlay(): LoadedOverlay {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(CORE, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(CORE, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(CORE, "overlay", name), "utf8");
  }
  const parsed = parseSidecar(files);
  expect(parsed.rejected).toEqual([]);
  return mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));
}

/** Warbler (LL0) and Beakman as fielded: Thermal Rifle Main, two Thermal Pistols Flex, AMR Heavy. */
const WARBLER: PilotData = {
  id: "warbler",
  callsign: "Warbler",
  name: "Warbler",
  level: 0,
  mechSkills: { hull: 0, agi: 2, sys: 0, eng: 0 },
  skills: {},
  talents: { t_heavy_gunner: 1, t_spotter: 1, t_bonded: 1 },
  licenses: [],
  coreBonuses: [],
  gear: [],
  printedMechs: {},
  mechs: [
    {
      id: "beakman",
      name: "Beakman",
      frameId: "mf_standard_pattern_i_everest",
      activeLoadoutIndex: 0,
      loadouts: [
        {
          id: "primary",
          name: "Primary",
          mounts: [
            { type: "Main", slots: [{ weaponId: "mw_thermal_rifle" }] },
            { type: "Flex", slots: [{ weaponId: "mw_thermal_pistol" }, { weaponId: "mw_thermal_pistol" }] },
            { type: "Heavy", slots: [{ weaponId: "mw_anti_materiel_rifle" }] },
          ],
          systems: ["ms_personalizations", "ms_rapid_burst_jump_jet_system", "ms_stable_structure", "ms_eva_module"],
        },
      ],
    },
  ],
  owner: "gm",
};

/** Beakman as fielded, or (`withoutAmr`) with its Heavy mount left empty, or (`hammerbeat`) with Heavy Gunner rank 2. */
function beakman(withoutAmr = false, hammerbeat = false): { unit: Combatant; amr: string; rifle: string } {
  const mech = WARBLER.mechs[0]!;
  const loadout = mech.loadouts[0]!;
  const armed: PilotData = withoutAmr
    ? { ...WARBLER, mechs: [{ ...mech, loadouts: [{ ...loadout, mounts: loadout.mounts.filter((m) => m.type !== "Heavy") }] }] }
    : WARBLER;
  const pilotData: PilotData = hammerbeat ? { ...armed, talents: { ...armed.talents, t_heavy_gunner: 2 } } : armed;
  const unit = unwrap(spawnMech({ combatantId: "beak", pilotData, mechIdx: 0, compendium: loadCoreCompendium() }));
  const key = (id: string) => unit.base.weapons?.find((x) => x.id === id)?.instanceId ?? "";
  expect(unit.base.pilotEffectIds).toContain("t_heavy_gunner:1");
  return { unit, amr: key("mw_anti_materiel_rifle"), rifle: key("mw_thermal_rifle") };
}

/** An enemy target: npc-kind so no Brace halt, Evasion 0 so every scripted d20 hits. */
function foe(): Combatant {
  return {
    id: "foe",
    kind: "npc",
    name: "Foe",
    base: { allegiance: "npc", maxHp: 40, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: 40, heat: 0 },
    statuses: [],
  };
}

/** Beakman at (0,0) on its own turn, the foe at `foePos`. Every die rolls 2. */
function field(foePos: Cell, opts: { withoutAmr?: boolean; hammerbeat?: boolean; moveCheckpointConsumers?: readonly MoveCheckpointConsumer[] } = {}) {
  const { unit, amr, rifle } = beakman(opts.withoutAmr, opts.hammerbeat);
  const room = new EncounterRoom({
    encounterId: "cf-reaction",
    initial: emptyEncounter("cf-reaction", "cf-reaction"),
    dice: scriptedDiceSource(Array.from({ length: 40 }, () => 2)),
    overlay: coreOverlay(),
    ...(opts.moveCheckpointConsumers !== undefined ? { moveCheckpointConsumers: opts.moveCheckpointConsumers } : {}),
  });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const cmd = (command: object) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
  const intent = (i: EncounterIntent) => room.handle(gmId, { type: "encounter_intent", intent: i });
  for (const [c, pos] of [
    [{ ...unit, controllerSlotId: null }, squareCell(0, 0)],
    [foe(), foePos],
  ] as const) {
    const { pos: _unplaced, ...rest } = c;
    cmd({ type: "add_combatant", combatant: rest });
    cmd({ type: "place_token", combatantId: c.id, to: pos });
  }
  cmd({ type: "set_activation", activation: freshActivation("pc") });
  cmd({ type: "activate_unit", combatantId: "beak" });
  const cast = () => intent({ type: "request_activate", actor: "beak", action: "t_heavy_gunner:1", target: "foe" });
  const marked = () => room.state.combatants["foe"]!.statuses.some((s) => s.name === "Covering Fire Mark");
  return { room, gm, cmd, intent, cast, marked, amr, rifle };
}

/**
 * {@link field}, then Beakman casts Covering Fire on the foe, ends its turn, and the foe's turn
 * starts, so the reaction shot below is genuinely out of turn. The AMR's 2d6 rolls 4 (halved to
 * 2), the Thermal Rifle's 1d3+2 rolls 4.
 */
function arena(foePos: Cell, opts: Parameters<typeof field>[1] = {}) {
  const { room, gm, cmd, intent, cast, marked, amr, rifle } = field(foePos, opts);
  cast();
  expect(gm.count("encounter_command_rejected")).toBe(0);
  expect(marked()).toBe(true);
  cmd({ type: "end_turn", combatantId: "beak" });
  cmd({ type: "activate_unit", combatantId: "foe" });
  expect(room.state.activation.turn.phase === "acting" && room.state.activation.turn.actor).toBe("foe");
  const shoot = (weapon: string) => intent({ type: "request_attack", attacker: "beak", target: { kind: "unit", id: "foe" }, weapon, accuracy: 0, reaction: true });
  return { room, gm, intent, shoot, marked, amr, rifle };
}

const hpLost = (room: EncounterRoom) => 40 - room.state.combatants["foe"]!.current.hp;
const uses = (room: EncounterRoom) => room.state.activation.reactionUses["beak"] ?? {};

describe("Covering Fire's reaction shot on the real Beakman (t_heavy_gunner:1, Core p.97)", () => {
  test("the AMR at 6 is accepted as Covering Fire: Ordnance's Overwatch ban does not apply, the damage is halved, and it spends covering_fire, not Overwatch", () => {
    const { room, gm, shoot, amr } = arena(squareCell(6, 0));
    shoot(amr);
    expect(gm.last("encounter_command_rejected")?.reason).toBeUndefined();
    expect(hpLost(room)).toBe(2); // 2d6 = 4, halved
    expect(uses(room)).toEqual({ covering_fire: 1 });
    expect(gm.last("encounter_change")?.resolution?.about?.reaction).toBe("covering_fire");
  });

  test("the Thermal Rifle at 6 is refused, naming why it can't be the Covering Fire shot", () => {
    const { room, gm, shoot, rifle } = arena(squareCell(6, 0));
    shoot(rifle);
    expect(gm.last("encounter_command_rejected")?.reason).toContain("Thermal Rifle is not a Heavy ranged weapon");
    expect(hpLost(room)).toBe(0);
    expect(uses(room)).toEqual({});
  });

  test("the Thermal Rifle adjacent is an ordinary Overwatch: full damage, spends Overwatch", () => {
    const { room, gm, shoot, rifle } = arena(squareCell(1, 0));
    shoot(rifle);
    expect(gm.last("encounter_command_rejected")?.reason).toBeUndefined();
    expect(hpLost(room)).toBe(4); // 1d3+2 = 4, not halved
    expect(uses(room)).toEqual({ overwatch: 1 });
    expect(gm.last("encounter_change")?.resolution?.about?.reaction).toBe("overwatch");
  });

  test("the AMR adjacent is refused: Ordnance can't target a character in engagement (Core p.105)", () => {
    const { room, gm, shoot, amr } = arena(squareCell(1, 0));
    shoot(amr);
    expect(gm.last("encounter_command_rejected")?.reason).toContain("in engagement");
    expect(hpLost(room)).toBe(0);
  });
});

describe("Covering Fire's cast reach on the real Beakman (Core p.97: line of sight, Range of a Heavy ranged weapon, within 10)", () => {
  test("a target 15 away is refused: the AMR reaches 20, but the cast is capped at 10", () => {
    const { gm, cast, marked } = field(squareCell(15, 0));
    cast();
    expect(gm.last("encounter_command_rejected")?.reason).toBe("covering fire: Foe is 15 away — outside Range 10 (the longest Heavy ranged weapon's Range, at most 10)");
    expect(marked()).toBe(false);
  });

  test("a target 10 away is accepted", () => {
    const { gm, cast, marked } = field(squareCell(10, 0));
    cast();
    expect(gm.count("encounter_command_rejected")).toBe(0);
    expect(marked()).toBe(true);
  });

  test("a target 10 away behind sight-blocking terrain is refused by line of sight", () => {
    const { gm, cmd, cast, marked } = field(squareCell(10, 0));
    cmd({ type: "set_terrain", cell: squareCell(5, 0), terrain: customTerrainCell({ blocksSight: true }) });
    cast();
    expect(gm.last("encounter_command_rejected")?.reason).toBe("covering fire: Beakman has no line of sight to Foe");
    expect(marked()).toBe(false);
  });

  test("with no Heavy ranged weapon the cast is refused outright", () => {
    const { gm, cast, marked } = field(squareCell(2, 0), { withoutAmr: true });
    cast();
    expect(gm.last("encounter_command_rejected")?.reason).toBe("covering fire: Beakman has no working Heavy ranged weapon — the target must be within Range of one (Core p.97)");
    expect(marked()).toBe(false);
  });
});

const OFFER = moveCheckpointPromptId("authored_move_reaction", "beak");
const SHOT = moveCheckpointPromptId("covering_fire_split", "beak");

/**
 * A consumer that offers a reaction to any move STARTING at (6,3): a tripwire for "the rest of a
 * split move gathers again". The foe's move starts at (6,0), so it never offers there; the rest of
 * a move split at (6,3) starts there, so it would.
 */
const TRIPWIRE: MoveCheckpointConsumer = {
  id: "tripwire",
  compile: (ctx) =>
    worldFor(ctx.state).equals(ctx.declaredMove.from, squareCell(6, 3))
      ? [{ id: "tripwire", watcherId: "beak", who: () => "beak", promptId: () => moveCheckpointPromptId("tripwire", "beak"), prompt: () => "tripwire", options: [{ id: "decline", label: "Decline" }] }]
      : [],
};

describe("Covering Fire at a cell along the path (Core p.97 'at any point during their movement', landing-zone-full-automation Q5)", () => {
  /** The foe moves (6,0) → (6,4) on its own turn; the offer to Beakman lists the path cells. */
  function splitArena(opts: Parameters<typeof field>[1] = {}) {
    const a = arena(squareCell(6, 0), { moveCheckpointConsumers: [...MOVE_CHECKPOINT_CONSUMERS, TRIPWIRE], ...opts });
    const move = (choices?: Record<string, string>) => a.intent({ type: "request_move", combatantId: "foe", to: squareCell(6, 4), ...(choices !== undefined ? { choices } : {}) });
    const pos = () => a.room.state.combatants["foe"]!.pos;
    /** Beakman's answer to the shot prompt: re-send its echoed rest of the move. */
    const finish = (echo: EncounterIntent) => {
      if (echo.type !== "request_move") throw new Error(`expected the held move, got ${echo.type}`);
      a.intent({ ...echo, choices: { [SHOT]: "take" } });
    };
    return { ...a, move, pos, finish };
  }

  test("the move holds at the picked cell, the shot lands there, and the rest of the move finishes as the same movement", () => {
    const { room, gm, move, finish, shoot, amr, pos, marked } = splitArena();
    move();
    const offer = gm.last("encounter_prompt")!.prompt;
    expect(offer.promptId).toBe(OFFER);
    expect(offer.options.map((o) => o.id)).toEqual(["take", "decline", "at:6,1", "at:6,2", "at:6,3", "at:6,4"]);
    expect(pos()).toMatchObject({ x: 6, y: 0 });

    // Beakman picks (6,3): the first half commits and holds, and the shot prompt echoes the rest.
    move({ [OFFER]: "at:6,3" });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(pos()).toEqual(squareCell(6, 3)); // a tagged cell, though the engine's route cells are bare
    expect(room.state.activation.splitMove).toMatchObject({ moverId: "foe", shooterId: "beak", at: 3 });
    const hold = gm.last("encounter_prompt")!.prompt;
    expect(hold.promptId).toBe(SHOT);
    expect(hold.who).toBe("beak");
    expect(hold.intent).toMatchObject({ type: "request_move", combatantId: "foe", to: { x: 6, y: 4 }, path: [{ x: 6, y: 3 }, { x: 6, y: 4 }] });
    // The Mark is still on for the shot: `on_move`'s auto-clear waits for the rest of the move.
    expect(marked()).toBe(true);

    // The Covering Fire shot at the held foe: the AMR's 2d6 = 4, halved.
    shoot(amr);
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(hpLost(room)).toBe(2);
    expect(uses(room)).toEqual({ covering_fire: 1 });
    expect(pos()).toMatchObject({ x: 6, y: 3 });

    // The re-sent rest commits with no second gather (the tripwire at (6,3) never asks) and fires
    // the Mark's auto-clear once, for the whole 4-space movement: the rest alone is 1 space.
    const prompts = gm.count("encounter_prompt");
    finish(hold.intent);
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(gm.count("encounter_prompt")).toBe(prompts);
    expect(pos()).toMatchObject({ x: 6, y: 4 });
    expect(room.state.activation.splitMove).toBeUndefined();
    expect(marked()).toBe(false);
    expect(room.state.combatants["foe"]!.statuses.some((st) => st.name === "Impaired")).toBe(false);
    const turn = room.state.activation.turn;
    expect(turn.phase === "acting" ? turn.budget.move : undefined).toBe(0);
  });

  test("picking the last cell holds the foe at the end of its path; the shot lands there and the move finishes in place", () => {
    const { room, gm, move, finish, shoot, amr, pos, marked } = splitArena();
    move();
    move({ [OFFER]: "at:6,4" });
    expect(pos()).toMatchObject({ x: 6, y: 4 });
    expect(marked()).toBe(true);
    shoot(amr);
    expect(hpLost(room)).toBe(2);
    finish(gm.last("encounter_prompt")!.prompt.intent);
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(pos()).toMatchObject({ x: 6, y: 4 });
    expect(room.state.activation.splitMove).toBeUndefined();
    expect(marked()).toBe(false);
  });

  test("a Hammerbeat hit Immobilizes the held foe: the rest is dropped and the unspent move stays", () => {
    const { room, gm, move, finish, shoot, amr, pos, marked } = splitArena({ hammerbeat: true });
    move();
    move({ [OFFER]: "at:6,2" });
    expect(pos()).toMatchObject({ x: 6, y: 2 });
    shoot(amr);
    expect(room.state.combatants["foe"]!.statuses.some((st) => st.name === "Immobilized")).toBe(true);

    const hold = gm.last("encounter_prompt")!.prompt;
    expect(hold.promptId).toBe(SHOT);
    finish(hold.intent);
    expect(gm.last("encounter_command_rejected")?.reason).toStartWith("Foe's move stops at 6,2:");
    expect(pos()).toMatchObject({ x: 6, y: 2 });
    expect(room.state.activation.splitMove).toBeUndefined();
    expect(marked()).toBe(false); // the movement still happened: the Mark's auto-clear fired
    const turn = room.state.activation.turn;
    expect(turn.phase === "acting" ? turn.budget.move : undefined).toBe(2);
  });
});
