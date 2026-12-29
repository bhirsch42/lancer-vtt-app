/**
 * Unit tests for the ownership permission gate. Pure-predicate coverage of
 * `canIssueRoster` / `canIssueEncounter`:
 *
 *   - **GM ⇒ unrestricted** (anything, on anyone's pilots/combatants).
 *   - **Player ⇒ ownership-only** (its own pilots/combatants; everything else
 *     denied).
 *   - **THE LOAD-BEARING CASE:** a player's resolved-step attack — which writes
 *     the *target's* (enemy's) HP — **passes**, because the gate keys on the
 *     *attacker* (the source it owns), NOT the touched targets. The same player
 *     **cannot** directly `set_hp`/`move`/edit that enemy.
 *   - Own-pilot edits allowed at any time (no encounter/turn coupling).
 *   - Batch atomicity (one disallowed child sinks the batch).
 */
import { describe, expect, test } from "bun:test";
import { canIssueRoster, canIssueEncounter, canResolveIntent, INTENT_SENDER_CLASS, ownsPilot, type ActorRole } from "./permissions";
import { ENCOUNTER_COMMAND_CLASS } from "./permissions.audit";
import type { RosterState, PilotData } from "./types";
import { CASCADING_STATUS, hexCell, type EncounterState, type Combatant } from "./encounter/types";
import type { RosterCommand } from "./commands";
import type { EncounterCommand } from "./encounter/commands";
import type { EncounterIntent } from "@lancer-vtt/shared";

// ── fixtures ─────────────────────────────────────────────────────────────────────

function pilot(id: string, owner: string | null): PilotData {
  return { id, callsign: id, name: id, level: 1, mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {}, mechs: [], owner };
}

function combatant(id: string, controllerSlotId: string | null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId,
  };
}

// Roster: alice owns "pa"; bob owns "pb".
const roster: RosterState = {
  schemaVersion: 1,
  pilots: { pa: pilot("pa", "alice"), pb: pilot("pb", "bob") },
};

// Encounter: alice controls "atk"; an enemy NPC "enemy" is GM-owned (controllerSlotId null).
const encounter: EncounterState = {
  schemaVersion: 1,
  id: "e",
  name: "e",
  combatants: { atk: combatant("atk", "alice"), enemy: combatant("enemy", null) },
  order: ["atk", "enemy"],
  mapRadius: 10,
  terrain: {},
  edges: {},
  activation: { round: 1, activeSide: "pc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 },
};

const GM: ActorRole = "gm";
const PLAYER: ActorRole = "player";

// ── roster gate ──────────────────────────────────────────────────────────────────

describe("canIssueRoster — ownership gate", () => {
  test("GM may issue anything (any pilot)", () => {
    const c: RosterCommand = { type: "set_level", actorId: "gm", pilotId: "pb", level: 5 };
    expect(canIssueRoster({ command: c, actorId: "gm", role: GM, state: roster })).toBe(true);
  });

  test("a player may edit its OWN pilot — at any time (no turn coupling)", () => {
    const c: RosterCommand = { type: "set_level", actorId: "alice", pilotId: "pa", level: 3 };
    expect(canIssueRoster({ command: c, actorId: "alice", role: PLAYER, state: roster })).toBe(true);
  });

  test("a player may NOT edit another player's pilot", () => {
    const c: RosterCommand = { type: "set_level", actorId: "alice", pilotId: "pb", level: 3 };
    expect(canIssueRoster({ command: c, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
  });

  // Regression pin: `canIssueRoster`'s default case routes through the shared
  // `ownsPilot` predicate rather than an inline `p.owner === actorId` check — this pins
  // that cross-owner roster commands are denied, same-owner allowed, and that `ownsPilot`
  // itself agrees with the gate on both pilots. The command-boundary wall over a real
  // websocket is proven separately by `backend/src/ownershipGate.integration.test.ts`;
  // this is the pure-predicate half.
  test("D6: canIssueRoster (routed through ownsPilot) still denies cross-owner and allows same-owner", () => {
    const own: RosterCommand = { type: "set_level", actorId: "alice", pilotId: "pa", level: 4 };
    const crossOwner: RosterCommand = { type: "set_level", actorId: "alice", pilotId: "pb", level: 4 };
    expect(canIssueRoster({ command: own, actorId: "alice", role: PLAYER, state: roster })).toBe(true);
    expect(canIssueRoster({ command: crossOwner, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
    expect(ownsPilot(roster, "pa", "alice")).toBe(true);
    expect(ownsPilot(roster, "pb", "alice")).toBe(false);
  });

  test("a player may create a pilot it will own, but not one owned by someone else", () => {
    const mine: RosterCommand = { type: "create_pilot", actorId: "alice", pilotId: "px", callsign: "x", name: "x", owner: "alice" };
    const theirs: RosterCommand = { type: "create_pilot", actorId: "alice", pilotId: "py", callsign: "y", name: "y", owner: "bob" };
    expect(canIssueRoster({ command: mine, actorId: "alice", role: PLAYER, state: roster })).toBe(true);
    expect(canIssueRoster({ command: theirs, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
  });

  test("a command naming an unknown pilot is denied (nothing to own)", () => {
    const c: RosterCommand = { type: "set_level", actorId: "alice", pilotId: "ghost", level: 3 };
    expect(canIssueRoster({ command: c, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
  });

  test("a batch is allowed only when every child is — one disallowed child sinks it", () => {
    const okBatch: RosterCommand = {
      type: "batch",
      commands: [
        { type: "set_level", actorId: "alice", pilotId: "pa", level: 2 },
        { type: "set_pilot_text", actorId: "alice", pilotId: "pa", field: "callsign", value: "A" },
      ],
    };
    const mixedBatch: RosterCommand = {
      type: "batch",
      commands: [
        { type: "set_level", actorId: "alice", pilotId: "pa", level: 2 }, // own — ok
        { type: "set_level", actorId: "alice", pilotId: "pb", level: 9 }, // bob's — denied
      ],
    };
    expect(canIssueRoster({ command: okBatch, actorId: "alice", role: PLAYER, state: roster })).toBe(true);
    expect(canIssueRoster({ command: mixedBatch, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
  });

  test("record_encounter_commit names no pilot and is GM-only, alone or inside a commit batch", () => {
    const record: RosterCommand = { type: "record_encounter_commit", actorId: "alice", encounterId: "fight-a", at: "2026-09-26T00:00:00.000Z" };
    const commitBatch: RosterCommand = {
      type: "batch",
      commands: [record, { type: "apply_printed_mech_state", actorId: "alice", pilotId: "pa", mechId: "m1", hp: 3 }],
    };
    expect(canIssueRoster({ command: record, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
    expect(canIssueRoster({ command: commitBatch, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
    expect(canIssueRoster({ command: commitBatch, actorId: "gm", role: GM, state: roster })).toBe(true);
  });

  test("apply_npc_wear and clear_npc_wear name no pilot and are GM-only", () => {
    const wear: RosterCommand = { type: "apply_npc_wear", actorId: "alice", key: "rocket", wear: { hp: 27 } };
    const clear: RosterCommand = { type: "clear_npc_wear", actorId: "alice", key: "rocket" };
    for (const command of [wear, clear]) {
      expect(canIssueRoster({ command, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
      expect(canIssueRoster({ command, actorId: "gm", role: GM, state: roster })).toBe(true);
    }
  });

  test("full_repair_squad is GM-only, even over a player's own pilots", () => {
    const command: RosterCommand = { type: "full_repair_squad", actorId: "alice", pilotIds: Object.keys(roster.pilots) };
    expect(canIssueRoster({ command, actorId: "alice", role: PLAYER, state: roster })).toBe(false);
    expect(canIssueRoster({ command, actorId: "gm", role: GM, state: roster })).toBe(true);
  });
});

// ── encounter gate ───────────────────────────────────────────────────────────────

describe("canIssueEncounter — ownership gate", () => {
  test("GM may issue anything (any combatant, map, turns)", () => {
    expect(canIssueEncounter({ command: { type: "set_hp", actorId: "gm", combatantId: "enemy", hp: 1 }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "end_round", actorId: "gm" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "set_terrain", actorId: "gm", cell: hexCell(0, 0, 0), terrain: { tile: "open-ground" } }, actorId: "gm", role: GM, state: encounter })).toBe(true);
  });

  test("a player may move/edit a combatant it CONTROLS", () => {
    expect(canIssueEncounter({ command: { type: "move_token", actorId: "alice", combatantId: "atk", to: hexCell(1, 0, -1) }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "set_hp", actorId: "alice", combatantId: "atk", hp: 5 }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
  });

  test("a player may NOT directly edit/move an enemy it does not control", () => {
    expect(canIssueEncounter({ command: { type: "set_hp", actorId: "alice", combatantId: "enemy", hp: 0 }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "move_token", actorId: "alice", combatantId: "enemy", to: hexCell(1, 0, -1) }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "remove_combatant", actorId: "alice", combatantId: "enemy" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
  });

  test("map authoring + the global round flow (end_round/order/set_activation) are GM-only (a player is denied)", () => {
    expect(canIssueEncounter({ command: { type: "end_round", actorId: "alice" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "order_combatants", actorId: "alice", order: ["enemy", "atk"] }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "set_terrain", actorId: "alice", cell: hexCell(0, 0, 0), terrain: { tile: "open-ground" } }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "apply_terrain_map", actorId: "alice", terrain: {}, edges: {}, mapRadius: 8 }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "apply_terrain_map", actorId: "gm", terrain: {}, edges: {}, mapRadius: 8 }, actorId: "gm", role: GM, state: encounter })).toBe(true);
  });

  // `set_environment` joins the encounter-meta GM-only cluster: a player-issued environment
  // set would let content resolve a scene fact the GM never sanctioned.
  test("set_ground is GM-only", () => {
    expect(canIssueEncounter({ command: { type: "set_ground", actorId: "alice", ground: "dust" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "set_ground", actorId: "gm", ground: "dust" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
  });

  test("set_environment is GM-only (a player is denied, a GM may set or clear)", () => {
    expect(canIssueEncounter({ command: { type: "set_environment", actorId: "alice", environment: "zero_g" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "set_environment", actorId: "gm", environment: "zero_g" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "set_environment", actorId: "gm", environment: null }, actorId: "gm", role: GM, state: encounter })).toBe(true);
  });

  describe("activate_unit — self-activation (player-combat-surface Phase 1)", () => {
    test("a player may activate a unit it CONTROLS; another slot's unit is denied", () => {
      // alice controls `atk`; `enemy` is GM-owned.
      expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "alice", combatantId: "atk" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
      expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "alice", combatantId: "enemy" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
      // bob controls neither combatant here ⇒ denied on `atk` too.
      expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "bob", combatantId: "atk" }, actorId: "bob", role: PLAYER, state: encounter })).toBe(false);
    });

    test("activate_unit on an unknown combatant is denied (nothing to control)", () => {
      expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "alice", combatantId: "ghost" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    });

    test("the GM may activate anything (unaffected by the relaxation)", () => {
      expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "gm", combatantId: "atk" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
      expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "gm", combatantId: "enemy" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    });
  });

  describe("end_turn — self-ended turn (`decisions/0034` deferred refinement; paired with activate_unit)", () => {
    test("a player may end the turn of a unit it CONTROLS; another slot's unit is denied", () => {
      // alice controls `atk`; `enemy` is GM-owned. Mirrors `activate_unit` — the gate that was
      // missing, leaving the END affordance optimistic-only and desyncing the GM.
      expect(canIssueEncounter({ command: { type: "end_turn", actorId: "alice", combatantId: "atk" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
      expect(canIssueEncounter({ command: { type: "end_turn", actorId: "alice", combatantId: "enemy" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
      // bob controls neither combatant here ⇒ denied on `atk` too.
      expect(canIssueEncounter({ command: { type: "end_turn", actorId: "bob", combatantId: "atk" }, actorId: "bob", role: PLAYER, state: encounter })).toBe(false);
    });

    test("end_turn on an unknown combatant is denied (nothing to control)", () => {
      expect(canIssueEncounter({ command: { type: "end_turn", actorId: "alice", combatantId: "ghost" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    });

    test("the GM may end anyone's turn (unaffected by the relaxation)", () => {
      expect(canIssueEncounter({ command: { type: "end_turn", actorId: "gm", combatantId: "atk" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
      expect(canIssueEncounter({ command: { type: "end_turn", actorId: "gm", combatantId: "enemy" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    });

    test("the inverse `set_activation` stays GM-only — a player may NOT issue an arbitrary one (it carries the whole ActivationState)", () => {
      // `satisfies` (not a plain `: EncounterCommand` annotation) keeps `inverse`'s inferred
      // type narrow (the single `set_activation` shape, not the full ~40-member command
      // union) — spreading a WIDE union-typed value below would distribute across every
      // arm, including `batch` (which has no `actorId`), and fail to typecheck.
      const inverse = {
        type: "set_activation",
        actorId: "alice",
        activation: { round: 1, activeSide: "pc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 },
      } satisfies EncounterCommand;
      expect(canIssueEncounter({ command: inverse, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
      expect(canIssueEncounter({ command: { ...inverse, actorId: "gm" }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    });
  });

  test("edit_combatant_base is GM-only — a player may NOT edit any base, even its own combatant (Increment 5 / Decision 6)", () => {
    const newBase = { ...encounter.combatants.atk!.base, maxHp: 20 };
    // GM ⇒ allowed (anything).
    expect(canIssueEncounter({ command: { type: "edit_combatant_base", actorId: "gm", combatantId: "atk", base: newBase }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    // Player ⇒ denied even on a combatant it controls (a base edit is a GM gesture).
    expect(canIssueEncounter({ command: { type: "edit_combatant_base", actorId: "alice", combatantId: "atk", base: newBase }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "edit_combatant_base", actorId: "alice", combatantId: "enemy", base: newBase }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    // The internal inverse is likewise GM-only.
    expect(canIssueEncounter({ command: { type: "restore_combatant_base", actorId: "alice", combatantId: "atk", base: newBase, current: encounter.combatants.atk!.current }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
  });

  test("place_token is GM-only — a player may NOT free-place even its own token, though it CAN move_token it (decisions/0028)", () => {
    const to = hexCell(1, 0, -1);
    // GM ⇒ allowed (authoring power).
    expect(canIssueEncounter({ command: { type: "place_token", actorId: "gm", combatantId: "atk", to }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    // Player ⇒ denied on its own combatant — the contrast with move_token (which a player CAN do on `atk`).
    expect(canIssueEncounter({ command: { type: "move_token", actorId: "alice", combatantId: "atk", to }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "place_token", actorId: "alice", combatantId: "atk", to }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "place_token", actorId: "alice", combatantId: "enemy", to }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
  });

  test("set_door_state is GM-only — a player may NOT toggle a door (doors Phase 1, decisions/0067)", () => {
    // GM ⇒ allowed (GM-narrated terrain).
    expect(canIssueEncounter({ command: { type: "set_door_state", actorId: "gm", unit: "atk", open: true }, actorId: "gm", role: GM, state: encounter })).toBe(true);
    // Player ⇒ denied even naming a combatant it controls (there is no player-tier toggle in v1).
    expect(canIssueEncounter({ command: { type: "set_door_state", actorId: "alice", unit: "atk", open: true }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    // The internal inverse is likewise GM-only.
    expect(canIssueEncounter({ command: { type: "restore_door_state", actorId: "alice", statuses: {} }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
  });

  test("a player may spawn a combatant its OWN slot controls, not a GM/other combatant", () => {
    const mine = combatant("mine", "alice");
    const npc = combatant("npc", null);
    expect(canIssueEncounter({ command: { type: "add_combatant", actorId: "alice", combatant: mine }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "add_combatant", actorId: "alice", combatant: npc }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
  });

  describe("THE LOAD-BEARING CASE — gate on the attacker/source, not touched targets", () => {
    // A resolved attack: alice's `atk` hits the enemy. The grounded steps write the
    // ENEMY's HP — a combatant alice does NOT control. The to_hit step records the
    // attacker `atk` (which alice controls).
    const attack: EncounterCommand = {
      type: "apply_resolved",
      actorId: "alice",
      kind: "attack",
      steps: [
        { op: "to_hit", attacker: "atk", target: "enemy", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 8, result: "hit" },
        { op: "hp_delta", target: "enemy", delta: -4 }, // writes the ENEMY's HP — touched, not owned
      ],
    };

    test("a player's attack that writes the enemy's HP PASSES (it owns the attacker)", () => {
      expect(canIssueEncounter({ command: attack, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    });

    test("but bob — who does NOT own the attacker — may NOT fire that same resolution", () => {
      expect(canIssueEncounter({ command: attack, actorId: "bob", role: PLAYER, state: encounter })).toBe(false);
    });

    test("and the same player CANNOT directly set the enemy's HP (blocked) — proving it's source, not touched-cells", () => {
      // Same enemy, same HP write, but as a direct command keyed on the touched
      // combatant: denied. The ONLY thing that made the attack pass was owning the source.
      expect(canIssueEncounter({ command: { type: "set_hp", actorId: "alice", combatantId: "enemy", hp: 6 }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    });

    test("an apply_resolved with no identifiable attacker (no to_hit) is GM-only", () => {
      const noAttacker: EncounterCommand = {
        type: "apply_resolved",
        actorId: "alice",
        steps: [{ op: "hp_delta", target: "enemy", delta: -1 }],
      };
      expect(canIssueEncounter({ command: noAttacker, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
      expect(canIssueEncounter({ command: noAttacker, actorId: "gm", role: GM, state: encounter })).toBe(true);
    });
  });

  describe("add_annotation / remove_annotation / set_annotation — the first player-writable map primitive (decisions/0070 §3)", () => {
    // alice authors "a1" in the fixture encounter's would-be annotations layer (no
    // annotations are seeded on `encounter` itself, so build a variant with one).
    const withAnnotation: EncounterState = {
      ...encounter,
      annotations: { a1: { id: "a1", kind: "polyline", points: [{ x: 0, y: 0 }], color: "cyan", authorSlotId: "alice" } },
    };

    test("a player may add_annotation only when it will AUTHOR it (authorSlotId === actorId)", () => {
      const mine: EncounterCommand = { type: "add_annotation", actorId: "alice", annotation: { id: "new", kind: "freehand", points: [], color: "green", authorSlotId: "alice" } };
      const forged: EncounterCommand = { type: "add_annotation", actorId: "alice", annotation: { id: "new2", kind: "freehand", points: [], color: "green", authorSlotId: "bob" } };
      expect(canIssueEncounter({ command: mine, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
      expect(canIssueEncounter({ command: forged, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    });

    test("a player may remove_annotation / set_annotation (recolor) only its OWN stroke; another author's is denied", () => {
      const removeMine: EncounterCommand = { type: "remove_annotation", actorId: "alice", annotationId: "a1" };
      const removeBobs: EncounterCommand = { type: "remove_annotation", actorId: "bob", annotationId: "a1" };
      expect(canIssueEncounter({ command: removeMine, actorId: "alice", role: PLAYER, state: withAnnotation })).toBe(true);
      expect(canIssueEncounter({ command: removeBobs, actorId: "bob", role: PLAYER, state: withAnnotation })).toBe(false);

      const recolorMine: EncounterCommand = { type: "set_annotation", actorId: "alice", annotation: { id: "a1", kind: "polyline", points: [{ x: 0, y: 0 }], color: "amber", authorSlotId: "alice" } };
      const recolorBobs: EncounterCommand = { ...recolorMine, actorId: "bob" };
      expect(canIssueEncounter({ command: recolorMine, actorId: "alice", role: PLAYER, state: withAnnotation })).toBe(true);
      expect(canIssueEncounter({ command: recolorBobs, actorId: "bob", role: PLAYER, state: withAnnotation })).toBe(false);
    });

    test("remove_annotation / set_annotation on an unknown id is denied (nothing to own)", () => {
      expect(canIssueEncounter({ command: { type: "remove_annotation", actorId: "alice", annotationId: "ghost" }, actorId: "alice", role: PLAYER, state: withAnnotation })).toBe(false);
      expect(canIssueEncounter({ command: { type: "set_annotation", actorId: "alice", annotation: { id: "ghost", kind: "polyline", points: [], color: "cyan", authorSlotId: "alice" } }, actorId: "alice", role: PLAYER, state: withAnnotation })).toBe(false);
    });

    test("the GM may add/remove/recolor ANY annotation — owner + GM erase (decisions/0070 §3), never a shared whiteboard", () => {
      expect(canIssueEncounter({ command: { type: "add_annotation", actorId: "gm", annotation: { id: "gm1", kind: "polyline", points: [], color: "cyan", authorSlotId: "bob" } }, actorId: "gm", role: GM, state: withAnnotation })).toBe(true);
      expect(canIssueEncounter({ command: { type: "remove_annotation", actorId: "gm", annotationId: "a1" }, actorId: "gm", role: GM, state: withAnnotation })).toBe(true);
      expect(canIssueEncounter({ command: { type: "set_annotation", actorId: "gm", annotation: { id: "a1", kind: "polyline", points: [{ x: 0, y: 0 }], color: "amber", authorSlotId: "alice" } }, actorId: "gm", role: GM, state: withAnnotation })).toBe(true);
    });
  });

  test("a batch is allowed only when every child is", () => {
    const ok: EncounterCommand = {
      type: "batch",
      commands: [
        { type: "set_hp", actorId: "alice", combatantId: "atk", hp: 5 },
        { type: "apply_status", actorId: "alice", combatantId: "atk", status: "Prone" },
      ],
    };
    const mixed: EncounterCommand = {
      type: "batch",
      commands: [
        { type: "set_hp", actorId: "alice", combatantId: "atk", hp: 5 },   // own — ok
        { type: "set_hp", actorId: "alice", combatantId: "enemy", hp: 0 }, // enemy — denied
      ],
    };
    expect(canIssueEncounter({ command: ok, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    expect(canIssueEncounter({ command: mixed, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
  });

  test("an unknown actor (no slot ⇒ role undefined) owns nothing", () => {
    expect(canIssueEncounter({ command: { type: "set_hp", actorId: "ghost", combatantId: "atk", hp: 1 }, actorId: "ghost", role: undefined, state: encounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "end_round", actorId: "ghost" }, actorId: "ghost", role: undefined, state: encounter })).toBe(false);
  });
});

// ── canResolveIntent — the pre-resolution intent gate ──────────────────────────────

describe("canResolveIntent — GM-only overrides vs. player-owned gameplay intents", () => {
  test("GM may fire any intent, including a force override", () => {
    expect(canResolveIntent({ intent: { type: "gm_force", intent: { type: "request_grapple_release", actor: "atk" } }, actorId: "gm", role: GM, state: encounter })).toBe(true);
  });

  test("a forced grapple release is GM-only — a player CANNOT force-release, even a grapple through a combatant it controls", () => {
    // Without the GM-only deny, a player who controls "atk" would bypass
    // `checkGrappleReleaseLegality`'s "must be the grapple's attacker" rule via the force path.
    expect(canResolveIntent({ intent: { type: "gm_force", intent: { type: "request_grapple_release", actor: "atk" } }, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
  });

  test("request_grapple_break / request_grapple_release key on their OWN .actor, like request_hide", () => {
    expect(canResolveIntent({ intent: { type: "request_grapple_break", actor: "atk" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    expect(canResolveIntent({ intent: { type: "request_grapple_release", actor: "atk" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    // bob does not control "atk" — denied.
    expect(canResolveIntent({ intent: { type: "request_grapple_break", actor: "atk" }, actorId: "bob", role: PLAYER, state: encounter })).toBe(false);
  });

  test("request_grapple_contest keys on its OWN .actor too (grapple-drag-movement Phase 2) — either party may dispatch it through a unit it controls", () => {
    expect(canResolveIntent({ intent: { type: "request_grapple_contest", actor: "atk" }, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
    // bob does not control "atk" — denied.
    expect(canResolveIntent({ intent: { type: "request_grapple_contest", actor: "atk" }, actorId: "bob", role: PLAYER, state: encounter })).toBe(false);
  });

  // ── Scan's scanner-source gate ──────────────────────────────────────────────────
  //
  // THE LOAD-BEARING CLAIM: a player may Scan an enemy it does NOT own/control — the same
  // shape as a resolved attack legitimately writing the target's HP. `request_activate` falls
  // through to the generic `.actor` branch (no special case needed, unlike `request_attack`'s
  // `.attacker`), so this is authorized by owning the SCANNER, never by owning (or being denied
  // for not owning) the scanned TARGET. This is a DIFFERENT gate from `set_disclosure` (the GM's
  // OTHER writer, tested in `canIssueEncounter` above) — Scan never goes through that gate at all.
  test("request_activate act_scan keys on its OWN .actor (the scanner) — NOT the target's owner", () => {
    // alice controls "atk"; "enemy" is GM-owned (controllerSlotId null) — alice does NOT own it.
    // The scan is authorized anyway: the gate never looks at the target.
    expect(
      canResolveIntent({
        intent: { type: "request_activate", actor: "atk", action: "act_scan", target: "enemy" },
        actorId: "alice",
        role: PLAYER,
        state: encounter,
      }),
    ).toBe(true);
    // bob does not control "atk" (the scanner) — denied, regardless of who owns "enemy".
    expect(
      canResolveIntent({
        intent: { type: "request_activate", actor: "atk", action: "act_scan", target: "enemy" },
        actorId: "bob",
        role: PLAYER,
        state: encounter,
      }),
    ).toBe(false);
  });

  test("set_disclosure (the GM's OTHER writer) is a DIFFERENT gate — GM-only, denied to the player who legitimately scanned", () => {
    // Contrast with the intent gate just above: alice's Scan is authorized, but alice may not
    // reach for the manual set_disclosure command herself — that stays the GM's gesture.
    expect(
      canIssueEncounter({
        command: { type: "set_disclosure", actorId: "alice", combatantId: "enemy", disclosure: "full" },
        actorId: "alice",
        role: PLAYER,
        state: encounter,
      }),
    ).toBe(false);
    expect(
      canIssueEncounter({
        command: { type: "set_disclosure", actorId: "gm", combatantId: "enemy", disclosure: "full" },
        actorId: "gm",
        role: GM,
        state: encounter,
      }),
    ).toBe(true);
  });
});

// ── Cascading control-reroute gate (`ai-cascade-subsystem` R4, P2) ─────────────────

// alice controls "casc" — a combatant carrying the `Cascading` marker status (the NHP has
// gone rogue). "atk" (alice, NOT cascading) and "enemy" (GM-owned) round out the fixture so
// the source-vs-target distinction can be exercised.
function cascadingCombatant(id: string, controllerSlotId: string | null): Combatant {
  const c = combatant(id, controllerSlotId);
  return { ...c, statuses: [{ name: CASCADING_STATUS, expiry: { kind: "until_removed" } }] };
}

const cascadingEncounter: EncounterState = {
  ...encounter,
  combatants: { ...encounter.combatants, casc: cascadingCombatant("casc", "alice") },
  order: [...encounter.order, "casc"],
};

describe("canResolveIntent — Cascading source gate (R4)", () => {
  test("a non-GM acting THROUGH a Cascading source may fire ONLY request_shutdown — every other intent enumerated is denied", () => {
    const attack = {
      type: "request_attack",
      attacker: "casc",
      target: { kind: "unit", id: "enemy" },
      accuracy: 0,
    } as const;
    expect(canResolveIntent({ intent: attack, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(false);
    expect(canResolveIntent({ intent: { type: "request_activate", actor: "casc", action: "act_something" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(false);
    expect(canResolveIntent({ intent: { type: "request_stabilize", actor: "casc", primary: "cool" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(false);
  });

  test("request_shutdown on the same Cascading source PASSES for a non-GM", () => {
    expect(canResolveIntent({ intent: { type: "request_shutdown", actor: "casc" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(true);
  });

  test("the GM may fire the SAME spread through the Cascading source (takeover via the isGm bypass)", () => {
    expect(canResolveIntent({ intent: { type: "request_activate", actor: "casc", action: "act_something" }, actorId: "gm", role: GM, state: cascadingEncounter })).toBe(true);
    expect(canResolveIntent({ intent: { type: "request_stabilize", actor: "casc", primary: "cool" }, actorId: "gm", role: GM, state: cascadingEncounter })).toBe(true);
    expect(canResolveIntent({ intent: { type: "request_shutdown", actor: "casc" }, actorId: "gm", role: GM, state: cascadingEncounter })).toBe(true);
  });

  test("the SAME spread on a NON-Cascading controlled unit is unchanged from today (regression guard)", () => {
    expect(canResolveIntent({ intent: { type: "request_activate", actor: "atk", action: "act_something" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(true);
    expect(canResolveIntent({ intent: { type: "request_stabilize", actor: "atk", primary: "cool" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(true);
  });

  test("a player attacking a Cascading ENEMY through its own non-Cascading unit is unaffected (keyed on SOURCE, not target)", () => {
    // Reuse cascadingEncounter but flip control: "casc" is GM-owned here (an enemy NHP that
    // cascaded), "atk" stays alice's. alice attacks the Cascading enemy with `atk` — legal.
    const enemyCascades: EncounterState = {
      ...cascadingEncounter,
      combatants: { ...cascadingEncounter.combatants, casc: cascadingCombatant("casc", null) },
    };
    const attackCascadingEnemy = {
      type: "request_attack",
      attacker: "atk",
      target: { kind: "unit", id: "casc" },
      accuracy: 0,
    } as const;
    expect(canResolveIntent({ intent: attackCascadingEnemy, actorId: "alice", role: PLAYER, state: enemyCascades })).toBe(true);
  });
});

describe("canIssueEncounter — Cascading control-reroute gate (R4)", () => {
  test("a non-GM's direct per-combatant command against a Cascading unit it controls is DENIED — enumerated spread", () => {
    expect(canIssueEncounter({ command: { type: "move_token", actorId: "alice", combatantId: "casc", to: hexCell(1, 0, -1) }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "boost", actorId: "alice", combatantId: "casc" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "alice", combatantId: "casc" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(false);
    expect(canIssueEncounter({ command: { type: "end_turn", actorId: "alice", combatantId: "casc" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(false);
  });

  test("the GM is unaffected — may still issue the same commands against a Cascading combatant (the takeover)", () => {
    expect(canIssueEncounter({ command: { type: "move_token", actorId: "gm", combatantId: "casc", to: hexCell(1, 0, -1) }, actorId: "gm", role: GM, state: cascadingEncounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "gm", combatantId: "casc" }, actorId: "gm", role: GM, state: cascadingEncounter })).toBe(true);
  });

  test("the SAME commands on a NON-Cascading controlled unit are unchanged from today (regression guard)", () => {
    expect(canIssueEncounter({ command: { type: "move_token", actorId: "alice", combatantId: "atk", to: hexCell(1, 0, -1) }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(true);
    expect(canIssueEncounter({ command: { type: "activate_unit", actorId: "alice", combatantId: "atk" }, actorId: "alice", role: PLAYER, state: cascadingEncounter })).toBe(true);
  });
});

// ── ENCOUNTER_COMMAND_CLASS runtime cross-check (`gm-only-affordance-leaks` 1.6) ────────────────
//
// `permissions.audit.ts`'s classification table is the compile-time half (a `satisfies Record<
// EncounterCommand["type"], …>` that fails `bun run typecheck` if a command is added to the union
// and left unclassified). This is the runtime half: for every `"gm-only"` command that ALSO has a
// live frontend sender (the class the room-inspector leak came from — a command with no frontend
// affordance at all can't leak one), assert `canIssueEncounter` actually denies a player and
// allows the GM. Reuses this file's own `encounter`/`GM`/`PLAYER` fixtures rather than building a
// parallel stack. Scoped to the frontend-sender subset (13 of the 21 `"gm-only"` rows) — the
// remaining 8 have no dispatch site to regress, and the compile-time table alone already covers
// "was this command classified at all."
describe("ENCOUNTER_COMMAND_CLASS — gm-only rows with a live frontend sender (1.6 runtime cross-check)", () => {
  const gmOnlyWithSender: EncounterCommand[] = [
    { type: "set_room", actorId: "alice", room: { id: "r1", name: "Room 1", rects: [{ x: 0, y: 0, w: 1, h: 1 }] } }, // CombatWindows.tsx RoomInspectorBody / combatAuthoring.ts room-box tool
    { type: "remove_room", actorId: "alice", roomId: "r1" }, // CombatWindows.tsx RoomInspectorBody / combatAuthoring.ts room-box tool
    { type: "set_terrain", actorId: "alice", cell: hexCell(0, 0, 0), terrain: { tile: "open-ground" } }, // combatAuthoring.ts terrain brush
    { type: "set_edge", actorId: "alice", a: hexCell(0, 0, 0), b: hexCell(1, 0, -1), edge: {} }, // combatAuthoring.ts wall tool
    { type: "place_token", actorId: "alice", combatantId: "atk", to: hexCell(1, 0, -1) }, // objectAuthoring.ts OBJECTS tool
    { type: "resize_grid", actorId: "alice", width: 10, height: 10 }, // CombatWindows.tsx TERRAIN window
    { type: "set_environment", actorId: "alice", environment: null }, // CombatWindows.tsx TERRAIN window
    { type: "set_ground", actorId: "alice", ground: "deck" }, // TerrainBody.tsx Ground picker
    { type: "end_round", actorId: "alice" }, // CombatWindows.tsx turn panel
    { type: "edit_combatant_base", actorId: "alice", combatantId: "atk", base: encounter.combatants.atk!.base }, // CombatWindows.tsx EditInspectorBody / baseEdit.ts BaseEditPanel
    { type: "set_concealed", actorId: "alice", combatantId: "atk", concealed: true }, // CombatWindows.tsx ConcealToggle
    { type: "set_disclosure", actorId: "alice", combatantId: "atk", disclosure: "full" }, // disclosure.ts DisclosureControl
    { type: "set_hp_disclosure", actorId: "alice", showEnemyHp: true }, // disclosure.ts TERRAIN window toggle
    { type: "set_door_state", actorId: "alice", unit: "atk", open: true }, // CombatWindows.tsx DoorToggle (R2 — gated by canControl on the frontend, isGm on the server; different predicates)
  ];

  test("every row here is actually classified 'gm-only' in the audit table (sanity on the fixture itself)", () => {
    for (const c of gmOnlyWithSender) expect(ENCOUNTER_COMMAND_CLASS[c.type]).toBe("gm-only");
  });

  test("canIssueEncounter denies every one of them to a player, even one that owns/controls the named target", () => {
    for (const c of gmOnlyWithSender) {
      expect(canIssueEncounter({ command: c, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
    }
  });

  test("canIssueEncounter allows every one of them to the GM", () => {
    for (const c of gmOnlyWithSender) {
      expect(canIssueEncounter({ command: { ...c, actorId: "gm" } as EncounterCommand, actorId: "gm", role: GM, state: encounter })).toBe(true);
    }
  });
});

describe("INTENT_SENDER_CLASS — the table canResolveIntent reads for its GM-only denies", () => {
  // One instance per gm-only row, each naming a source alice controls where the member has one, so a
  // pass could only come from the ownership branch the table is meant to short-circuit.
  const gmOnly: EncounterIntent[] = [
    { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "enemy" }, accuracy: 0 } },
    { type: "request_gm_damage", target: "atk", amount: 1, damageType: "kinetic" },
  ];

  test("the gm-only set is exactly the two GM-only intents — a row flip is a policy change and must fail here", () => {
    const rows = Object.entries(INTENT_SENDER_CLASS).filter(([, c]) => c === "gm-only").map(([t]) => t).sort();
    expect(rows).toEqual(["gm_force", "request_gm_damage"]);
    expect(gmOnly.map((i): string => i.type).sort()).toEqual(rows);
  });

  test("every gm-only row is denied to a player that controls its source, and allowed to the GM", () => {
    for (const intent of gmOnly) {
      expect(canResolveIntent({ intent, actorId: "alice", role: PLAYER, state: encounter })).toBe(false);
      expect(canResolveIntent({ intent, actorId: "gm", role: GM, state: encounter })).toBe(true);
    }
  });

  test("one player-conditional representative per source field: allowed to the controller, denied to anyone else", () => {
    const representatives: EncounterIntent[] = [
      { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "enemy" }, accuracy: 0 }, // .attacker
      { type: "request_move", combatantId: "atk", to: hexCell(1, 0, -1) }, // .combatantId
      { type: "request_hide", actor: "atk" }, // .actor
    ];
    for (const intent of representatives) {
      expect(INTENT_SENDER_CLASS[intent.type]).toBe("player-conditional");
      expect(canResolveIntent({ intent, actorId: "alice", role: PLAYER, state: encounter })).toBe(true);
      expect(canResolveIntent({ intent, actorId: "bob", role: PLAYER, state: encounter })).toBe(false);
    }
  });
});
