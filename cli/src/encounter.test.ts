/**
 * Tests for the `lvtt encounter` CLI.
 *
 * Two layers, mirroring the rest of the CLI:
 *  (a) **pure** — command construction (`encounter-commands`), the view/lookup
 *      helpers (`encounter-view`), and the URL resolver. Deterministic functions
 *      of their inputs, no socket.
 *  (b) a **real-ws round-trip** — re-serve the actual backend on an ephemeral port
 *      and drive `runEncounterOnce` through the real `/ws/encounter` handler: the
 *      explicit `encounter_join` handshake → `encounter_welcome` → one
 *      `encounter_command` → the authoritative `encounter_change` read back. The
 *      counterpart of the roster's real-ws integration proof; the end-to-end
 *      scripted fight is `cli/proofs/run-encounter.test.ts`.
 *
 * The registry is a module-level singleton in the backend, so each ws test uses a
 * distinct `encounterId` (the established cross-test-state gotcha).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Combatant, EncounterState, WeaponProfile } from "@lancer-vtt/domain";
import { customTerrainCell, emptyEncounter, edgeMapKey, terrainVisibility, worldFor, hexCell, squareCell, activeActor, TERRAFORMING_STATUS } from "@lancer-vtt/domain";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH } from "@lancer-vtt/shared";
// Isolate this file's default world folder before booting the real server.
import "../../backend/src/testWorldEnv";
import backend, { activeGameRoom } from "../../backend/src/index";
import {
  activateUnit,
  addCombatant,
  applyStatus,
  endRound,
  endTurn,
  moveToken,
  placeToken,
  orderCombatants,
  resizeGrid,
  removeCombatant,
  removeStatus,
  requestAttack,
  resourceDelta,
  resourceSet,
  spendActionUse,
  setCombatantName,
  setController,
  setEdge,
  setHeat,
  setHp,
  setTerrain,
} from "./encounter-commands";
import { combatantSummary, findCombatant, renderEncounter, resolveWeaponRef, techAttackIdsHint } from "./encounter-view";
import { DEFAULT_ENCOUNTER_URL, resolveEncounterUrl, runEncounterOnce } from "./encounter-session";
import {
  buildNpcInfo,
  computeNpcDeployAdvisories,
  ENCOUNTER_VERBS,
  findNpcClass,
  runEncounter,
  findNpcTemplate,
  resolveOptionalFeatureRef,
} from "./encounter-cli";
import { resolveOriginFeatures, type NpcClassBlock, type NpcTemplateBlock } from "@lancer-vtt/rules";
import { restLogin } from "./gameLogin";
import { buildCompendium, loadWorldPacks, resolvePacksDir } from "./roster";
import { join } from "node:path";
import { parseArgs } from "./args";
import { EXIT, makeReporter } from "./report";

// ── (a) pure: command construction ───────────────────────────────────────────────

function mech(id: string, name: string, maxHp = 10): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: maxHp, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** An NPC combatant (the NPC side, for the activation round-trip). */
function npc(id: string, name: string, maxHp = 8): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp, armor: 1, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: maxHp, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A placed object-kind combatant (e.g. a post-kill wreck) — never an activation
 * participant (`isActor` is false for `kind: "object"`). */
function object(id: string, name: string): Combatant {
  return {
    id,
    kind: "object",
    name,
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

describe("encounter-commands construction", () => {
  test("addCombatant carries the pre-built frozen combatant", () => {
    const c = mech("c1", "Everest");
    expect(addCombatant("a", c)).toEqual({ type: "add_combatant", actorId: "a", combatant: c });
  });
  test("removeCombatant / set-hp / set-heat", () => {
    expect(removeCombatant("a", "c1")).toEqual({ type: "remove_combatant", actorId: "a", combatantId: "c1" });
    expect(setHp("a", "c1", 4)).toEqual({ type: "set_hp", actorId: "a", combatantId: "c1", hp: 4 });
    expect(setHeat("a", "c1", 3)).toEqual({ type: "set_heat", actorId: "a", combatantId: "c1", heat: 3 });
  });
  test("status add/remove and set-name", () => {
    expect(applyStatus({ actorId: "a", combatantId: "c1", status: "Impaired" })).toEqual({
      type: "apply_status",
      actorId: "a",
      combatantId: "c1",
      status: "Impaired",
    });
    expect(removeStatus("a", "c1", "Impaired")).toEqual({
      type: "remove_status",
      actorId: "a",
      combatantId: "c1",
      status: "Impaired",
    });
    expect(setCombatantName("a", "c1", "Boss")).toEqual({
      type: "set_combatant_name",
      actorId: "a",
      combatantId: "c1",
      name: "Boss",
    });
  });
  test("order / end-round / activate-unit / end-turn", () => {
    expect(orderCombatants("a", ["c2", "c1"])).toEqual({ type: "order_combatants", actorId: "a", order: ["c2", "c1"] });
    expect(endRound("a")).toEqual({ type: "end_round", actorId: "a" });
    expect(activateUnit("a", "c1")).toEqual({ type: "activate_unit", actorId: "a", combatantId: "c1" });
    expect(endTurn("a", "c1")).toEqual({ type: "end_turn", actorId: "a", combatantId: "c1" });
  });
  test("moveToken carries the destination cell", () => {
    expect(moveToken("a", "c1", hexCell(2, -1))).toEqual({
      type: "move_token",
      actorId: "a",
      combatantId: "c1",
      to: hexCell(2, -1),
    });
  });
  test("placeToken carries the destination cell", () => {
    expect(placeToken("a", "c1", hexCell(2, -1))).toEqual({
      type: "place_token",
      actorId: "a",
      combatantId: "c1",
      to: hexCell(2, -1),
    });
  });
  test("setTerrain carries the cell + flags", () => {
    expect(setTerrain("a", hexCell(1, 0), customTerrainCell({ blocksMovement: true, blocksSight: true }))).toEqual({
      type: "set_terrain",
      actorId: "a",
      cell: hexCell(1, 0),
      terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }),
    });
  });
  test("setEdge carries the two endpoint cells + flags", () => {
    expect(setEdge({ actorId: "a", a: hexCell(0, 0), b: hexCell(1, 0), edge: { blocksSight: true } })).toEqual({
      type: "set_edge",
      actorId: "a",
      a: hexCell(0, 0),
      b: hexCell(1, 0),
      edge: { blocksSight: true },
    });
  });
});

// ── (a) pure: view + lookup ────────────────────────────────────────────────────────

function stateWith(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Test Fight");
  for (const c of cs) {
    s.combatants[c.id] = c;
    s.order.push(c.id);
  }
  return s;
}

describe("encounter-view — findCombatant", () => {
  const s = stateWith(mech("c1", "Everest"), mech("c2", "Lancer"));
  test("resolves by exact id", () => {
    expect(findCombatant(s, "c2")?.id).toBe("c2");
  });
  test("resolves by case-insensitive name substring", () => {
    expect(findCombatant(s, "ever")?.id).toBe("c1");
    expect(findCombatant(s, "LANC")?.id).toBe("c2");
  });
  test("no match → undefined", () => {
    expect(findCombatant(s, "zzz")).toBeUndefined();
  });
});

// ── resolveWeaponRef: the CLI-side ergonomic grammar (instance key → compendium id → name
// substring), mirroring findCombatant's own tiers above.

function armed(id: string, name: string, weapons: WeaponProfile[]): Combatant {
  const c = mech(id, name);
  return { ...c, base: { ...c.base, weapons } };
}

const VULTURE_A: WeaponProfile = {
  id: "mw_vulture_dmr",
  name: "Vulture DMR",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  instanceId: "0:0",
};
const VULTURE_B: WeaponProfile = { ...VULTURE_A, instanceId: "1:0" };
const NEXUS: WeaponProfile = {
  id: "mw_nexus",
  name: "Nexus",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  instanceId: "2:0",
};

describe("encounter-view — resolveWeaponRef (weapon-addressing-ergonomics Phase 2)", () => {
  test("undefined ref passes straight through (selectWeapon's auto-select/fallback still applies)", () => {
    const atk = armed("a", "Everest", [NEXUS]);
    expect(resolveWeaponRef(stateWith(atk), atk, undefined)).toEqual({ ok: true, key: undefined });
  });

  test("a built-in melee-action id (Ram) passes straight through unresolved", () => {
    const atk = armed("a", "Everest", [NEXUS]);
    expect(resolveWeaponRef(stateWith(atk), atk, "act_ram")).toEqual({ ok: true, key: "act_ram" });
  });

  test("tier 1 — exact instance key resolves, even with a duplicate compendium id on the loadout", () => {
    const atk = armed("a", "Everest", [VULTURE_A, VULTURE_B]);
    expect(resolveWeaponRef(stateWith(atk), atk, "0:0")).toEqual({ ok: true, key: "0:0" });
    expect(resolveWeaponRef(stateWith(atk), atk, "1:0")).toEqual({ ok: true, key: "1:0" });
  });

  test("tier 2 — exact compendium id resolves when only one mount carries it", () => {
    const atk = armed("a", "Everest", [VULTURE_A, NEXUS]);
    expect(resolveWeaponRef(stateWith(atk), atk, "mw_nexus")).toEqual({ ok: true, key: "2:0" });
  });

  test("tier 2 — exact compendium id is AMBIGUOUS across two mounts of the same weapon", () => {
    const atk = armed("a", "Everest", [VULTURE_A, VULTURE_B]);
    const res = resolveWeaponRef(stateWith(atk), atk, "mw_vulture_dmr");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("which one?");
      expect(res.error).toContain("0:0 (Vulture DMR, mount 1 slot 1)");
      expect(res.error).toContain("1:0 (Vulture DMR, mount 2 slot 1)");
    }
  });

  test("tier 3 — case-insensitive name substring resolves when unique", () => {
    const atk = armed("a", "Everest", [VULTURE_A, NEXUS]);
    expect(resolveWeaponRef(stateWith(atk), atk, "nexus")).toEqual({ ok: true, key: "2:0" });
    expect(resolveWeaponRef(stateWith(atk), atk, "VULTURE")).toEqual({ ok: true, key: "0:0" });
  });

  test("tier 3 — an ambiguous name substring is a hard local reject with the candidate list", () => {
    const atk = armed("a", "Everest", [VULTURE_A, VULTURE_B]);
    const res = resolveWeaponRef(stateWith(atk), atk, "vulture");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("which one?");
      expect(res.error).toContain("0:0 (Vulture DMR, mount 1 slot 1)");
      expect(res.error).toContain("1:0 (Vulture DMR, mount 2 slot 1)");
    }
  });

  test("no match anywhere is a plain 'no weapon matching' reject", () => {
    const atk = armed("a", "Everest", [NEXUS]);
    const res = resolveWeaponRef(stateWith(atk), atk, "ghost");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("no weapon matching");
  });

  // ── tier 4 — tech-attack action ids ─────────────────────────────────────────────────────────

  /** A mech with a frozen `techAttackActions` map, as `spawn.ts`'s `freezeActionIds` mints it. */
  function techGranted(id: string, name: string, techAttackActions: Record<string, { activation: "quick_tech" | "full_tech" }>): Combatant {
    const c = mech(id, name);
    return { ...c, base: { ...c.base, techAttackActions } };
  }

  test("tier 4 — the builtin tech-attack id act_invade resolves even with no loadout weapons at all", () => {
    const atk = mech("a", "Everest");
    expect(resolveWeaponRef(stateWith(atk), atk, "act_invade")).toEqual({ ok: true, key: "act_invade" });
  });

  test("tier 4 — a system-granted tech-attack id (frozen techAttackActions) resolves", () => {
    const atk = techGranted("a", "Everest", { "ms_markerlight:0": { activation: "full_tech" } });
    expect(resolveWeaponRef(stateWith(atk), atk, "ms_markerlight:0")).toEqual({ ok: true, key: "ms_markerlight:0" });
  });

  test("tier 4 negative — an id NOT in the frozen techAttackActions map still fails with the loadout error", () => {
    const atk = techGranted("a", "Everest", { "ms_markerlight:0": { activation: "full_tech" } });
    const res = resolveWeaponRef(stateWith(atk), atk, "ms_aggressive_system_sync:0");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("no weapon matching");
  });

  test("tier 4 negative — an unknown ref with no frozen techAttackActions at all still fails locally (not a blanket pass-through)", () => {
    const atk = armed("a", "Everest", [NEXUS]);
    const res = resolveWeaponRef(stateWith(atk), atk, "ms_markerlight:0");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("no weapon matching");
  });

  test("tech discovery — techAttackIdsHint lists the builtin then the attacker's frozen tech-attack ids", () => {
    const atk = techGranted("a", "Everest", { "ms_markerlight:0": { activation: "full_tech" } });
    expect(techAttackIdsHint(stateWith(atk), atk)).toBe("tech-attack ids for Everest: act_invade, ms_markerlight:0");
    const plain = mech("b", "Plain");
    expect(techAttackIdsHint(stateWith(plain), plain)).toBe("tech-attack ids for Plain: act_invade");
  });

  test("precedence — a real loadout weapon shadows a tech-attack id that happens to share its string", () => {
    // A loadout weapon literally id'd `act_invade` (contrived, but proves the precedence: the
    // earlier loadout tiers must win over the tier-4 tech-attack-id passthrough, never the reverse).
    const shadow: WeaponProfile = { ...NEXUS, id: "act_invade", instanceId: "0:0" };
    const atk = armed("a", "Everest", [shadow]);
    expect(resolveWeaponRef(stateWith(atk), atk, "act_invade")).toEqual({ ok: true, key: "0:0" });
  });
});

describe("encounter-view — rendering", () => {
  test("combatantSummary shows hp, heat (mech), statuses", () => {
    const c = mech("c1", "Everest", 10);
    c.current.hp = 7;
    c.current.heat = 2;
    c.statuses = [{ name: "Impaired", expiry: { kind: "until_removed" } }];
    const line = combatantSummary(c);
    expect(line).toContain("Everest (mech)");
    expect(line).toContain("7/10 HP");
    expect(line).toContain("2/6 heat");
    expect(line).toContain("[Impaired]");
  });
  test("combatantSummary renders a save_ends status's carried axis (decisions/0163 D4) as save_ends:<stat>", () => {
    const c = mech("c1", "Everest", 10);
    c.statuses = [{ name: "Marked", expiry: { kind: "save_ends", stat: "hull" } }];
    expect(combatantSummary(c)).toContain("[Marked (save_ends:hull)]");
  });
  test("a bare, axis-less save_ends (D5) still renders plainly — no invented axis", () => {
    const c = mech("c1", "Everest", 10);
    c.statuses = [{ name: "Marked", expiry: { kind: "save_ends" } }];
    expect(combatantSummary(c)).toContain("[Marked (save_ends)]");
  });
  test("combatantSummary shows marked burn as its own segment, and omits it entirely at 0", () => {
    const c = mech("c1", "Everest", 10);
    c.current.heat = 4;
    // Absent at 0 (the OvershieldPipsCell precedent — no `0 burn` on every unit in the roster).
    expect(combatantSummary(c)).not.toContain("burn");
    c.current.burn = 4;
    const line = combatantSummary(c);
    // The heat/burn distinction is the deliverable: same number, two labelled segments.
    expect(line).toContain("4 burn");
    expect(line).toContain("4/6 heat");
  });
  test("renderEncounter marks the mid-turn unit (▶) and shows the round", () => {
    const s = stateWith(mech("c1", "A"), mech("c2", "B"));
    // c2 is mid-turn (the RAW acting marker).
    s.activation = { round: 3, activeSide: "pc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "acting", actor: "c2", budget: { actions: 2, move: 4 } }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 };
    const text = renderEncounter(s);
    expect(text).toContain("round 3");
    expect(text).toMatch(/▶ c2\tB/); // the ACTIVE (mid-turn) marker
  });

  test("renderEncounter surfaces the active side, un-acted units, and the per-unit state markers", () => {
    const s = stateWith(mech("p1", "Player"), npc("e1", "Enemy"));
    // The PC has ended its turn (in `activated`); nobody is mid-turn; it is now the NPC
    // side's turn. p1 shows the ✓-ACTIVATED marker; e1 (on the active side, legal to
    // activate) shows the •-READY marker.
    s.activation = { round: 1, activeSide: "npc", activated: ["p1"], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 };
    const text = renderEncounter(s);
    expect(text).toContain("active side: NPC");
    expect(text).toContain("un-acted: Enemy"); // the NPC side's pool
    expect(text).toContain("PC 0 left, NPC 1 left");
    expect(text).toMatch(/✓ p1\tPlayer/); // ACTIVATED marker (ended its turn)
    expect(text).toMatch(/• e1\tEnemy/); // READY marker (legal to activate now)
    expect(text).toContain("{PC}"); // per-unit side tag
  });

  test("renderEncounter surfaces `act <used>/<max>` for a multi-activation unit, but stays silent for an ordinary one (npc-multi-activation, decisions/0071)", () => {
    const elite = npc("e1", "Elite Enemy");
    elite.base.extraActivations = 1; // ELITE's flat +1 → maxActivations 2
    const s = stateWith(mech("p1", "Player"), elite);
    s.activation = { round: 1, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: { e1: 1 }, turnOrdinal: 0 };
    const text = renderEncounter(s);
    expect(text).toMatch(/e1\tElite Enemy.*act 1\/2/); // one turn used of its max 2
    expect(text).not.toMatch(/p1\tPlayer.*act \d\/\d/); // ordinary unit (max 1) renders unchanged — no badge
  });

  test("renderEncounter's un-acted: list and (N left) counts omit a dead un-acted NPC and its <id>:wreck object combatant (activation-count-readouts)", () => {
    const dead = npc("e1", "Fallen");
    dead.current.hp = 0;
    const wreck = object("e1:wreck", "Fallen Wreck");
    const s = stateWith(mech("p1", "Player"), dead, wreck);
    s.activation = { round: 1, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 };
    const text = renderEncounter(s);
    // Both the corpse and its wreck still appear in the plain `combatants (N):` roster below —
    // only the `un-acted:` line and the count must omit them.
    const activeLine = text.split("\n").find((l) => l.startsWith("active side:"));
    expect(activeLine).toBe("active side: NPC — un-acted: (none)  (PC 1 left, NPC 0 left)");
  });

  test("renderEncounter's un-acted: list reads the ×N suffix (R3) for a fresh multi-activation unit", () => {
    const elite = npc("e1", "Elite Enemy");
    elite.base.extraActivations = 1; // ELITE's flat +1 → maxActivations 2
    const s = stateWith(mech("p1", "Player"), elite);
    s.activation = { round: 1, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 };
    const text = renderEncounter(s);
    expect(text).toContain("un-acted: Elite Enemy ×2");
    expect(text).toContain("PC 1 left, NPC 2 left");
  });

  test("renderEncounter's mid-turn line and count for the same Elite mid-turn", () => {
    const elite = npc("e1", "Elite Enemy");
    elite.base.extraActivations = 1;
    const s = stateWith(mech("p1", "Player"), elite);
    s.activation = { round: 1, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "acting", actor: "e1", budget: { actions: 2, move: 4 } }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 };
    const text = renderEncounter(s);
    expect(text).toContain("mid-turn: Elite Enemy");
    expect(text).toContain("PC 1 left, NPC 1 left"); // one activation still owed after this one
  });

  test("renderEncounter's un-acted: list drops the ×N suffix once the Elite has exactly one activation left", () => {
    const elite = npc("e1", "Elite Enemy");
    elite.base.extraActivations = 1;
    const s = stateWith(mech("p1", "Player"), elite);
    s.activation = { round: 1, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: { e1: 1 }, turnOrdinal: 0 };
    const text = renderEncounter(s);
    expect(text).toContain("un-acted: Elite Enemy");
    expect(text).not.toContain("Elite Enemy ×");
    expect(text).toContain("PC 1 left, NPC 1 left");
  });

  test("renderEncounter prints a weapons sub-line with instance keys for an armed combatant (weapon-addressing-ergonomics Phase 3)", () => {
    const atk = armed("a", "Everest", [VULTURE_A, VULTURE_B]);
    const s = stateWith(atk, mech("c2", "Unarmed"));
    const text = renderEncounter(s);
    expect(text).toContain("⌊ weapons:");
    expect(text).toContain("0:0 (Vulture DMR, mount 1 slot 1)");
    expect(text).toContain("1:0 (Vulture DMR, mount 2 slot 1)");
  });

  test("renderEncounter prints a tech-attacks sub-line listing the frozen composite ids (cli-tech-attack-weapon-discovery)", () => {
    const base = mech("a", "Spotter");
    const atk: Combatant = { ...base, base: { ...base.base, techAttackActions: { "ms_markerlight:0": { activation: "full_tech" } } } };
    const text = renderEncounter(stateWith(atk, mech("c2", "Plain")));
    expect(text).toContain("⌊ tech attacks: ms_markerlight:0 (full tech)");
    // Only the carrier gets the line; the builtin act_invade alone is not worth a line.
    expect(text.match(/tech attacks:/g)?.length).toBe(1);
  });

  test("renderEncounter omits the weapons sub-line entirely for a weaponless combatant", () => {
    const s = stateWith(mech("c1", "Bare"), mech("c2", "AlsoBare"));
    const text = renderEncounter(s);
    expect(text).not.toContain("⌊ weapons:");
  });

  test("combatantSummary (the `ls` line) never includes weapons, even when the combatant carries some", () => {
    const atk = armed("a", "Everest", [NEXUS]);
    const line = combatantSummary(atk);
    expect(line).not.toContain("weapons:");
    expect(line).not.toContain("Nexus");
  });

  // ── destroyed-gear markers on the CLI's weapons/systems sub-lines ──────────────────────────────

  test("renderEncounter appends [DESTROYED] to a destroyed weapon's candidate, alongside its intact sibling", () => {
    const atk = armed("a", "Everest", [VULTURE_A, VULTURE_B]);
    atk.current.resources = { "destroyed:0:0": 1 };
    const s = stateWith(atk);
    const text = renderEncounter(s);
    expect(text).toContain("0:0 (Vulture DMR, mount 1 slot 1) [DESTROYED]");
    expect(text).toContain("1:0 (Vulture DMR, mount 2 slot 1)");
    expect(text).not.toContain("1:0 (Vulture DMR, mount 2 slot 1) [DESTROYED]");
  });

  test("renderEncounter prints a systems sub-line for an NPC carrying a System-type feature, and marks a destroyed one", () => {
    const enemy = npc("e1", "Ace");
    enemy.base.npcFeatures = [
      { name: "SSC Flight System", type: "System", instanceId: "system:0" },
      { name: "Barrel Roll", type: "Reaction" },
    ];
    enemy.current.resources = { "destroyed:system:0": 1 };
    const s = stateWith(enemy);
    const text = renderEncounter(s);
    expect(text).toContain("⌊ systems: SSC Flight System [DESTROYED]");
    expect(text).not.toContain("Barrel Roll"); // Reaction-type features never appear on the systems line
  });

  test("renderEncounter omits the systems sub-line entirely for an NPC with no System-type feature", () => {
    const enemy = npc("e1", "Grunt");
    enemy.base.npcFeatures = [{ name: "Barrel Roll", type: "Reaction" }];
    const s = stateWith(enemy);
    const text = renderEncounter(s);
    expect(text).not.toContain("⌊ systems:");
  });
});

describe("resolveEncounterUrl", () => {
  test("flag wins; appends encounter path when none", () => {
    expect(resolveEncounterUrl("ws://h:1/ws/encounter", { LVTT_URL: "ws://e:2" })).toBe("ws://h:1/ws/encounter");
    expect(resolveEncounterUrl("ws://h:1", {})).toBe(`ws://h:1${WS_ENCOUNTER_PATH}`);
  });
  test("env, then default", () => {
    expect(resolveEncounterUrl(undefined, { LVTT_URL: "ws://e:2/ws/encounter" })).toBe("ws://e:2/ws/encounter");
    expect(resolveEncounterUrl(undefined, {})).toBe(DEFAULT_ENCOUNTER_URL);
  });
  // cli-socket-url-resolution: the socket shares the base the GM login / roster reads use,
  // so a session exporting only LVTT_SERVER can't write into whatever world is on :3001.
  test("LVTT_SERVER alone drives the socket (not the :3001 default)", () => {
    expect(resolveEncounterUrl(undefined, { LVTT_SERVER: "ws://prod:4000" })).toBe(`ws://prod:4000${WS_ENCOUNTER_PATH}`);
  });
  test("--server / LVTT_SERVER outrank LVTT_URL; --url still overrides", () => {
    const env = { LVTT_SERVER: "ws://s:1", LVTT_URL: "ws://u:2/ws/encounter" };
    expect(resolveEncounterUrl(undefined, env)).toBe(`ws://s:1${WS_ENCOUNTER_PATH}`);
    expect(resolveEncounterUrl(undefined, env, "ws://flag:3")).toBe(`ws://flag:3${WS_ENCOUNTER_PATH}`);
    expect(resolveEncounterUrl("ws://h:9", env, "ws://flag:3")).toBe(`ws://h:9${WS_ENCOUNTER_PATH}`);
  });
});

// ── (a) pure: the `add --npc` data path ────────────────────────────────────────────
// The CLI's NPC-spawn resolution: locate the GM's packs dir, load the real .lcp,
// and resolve a class by id or name. The spawn itself is `spawnNpc` (proven in
// @lancer-vtt/rules against these fixtures); here we cover the CLI-side glue.

const NPC_PACKS_DIR = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");

describe("resolvePacksDir — where the CLI loads GM NPC content from", () => {
  test("explicit --packs flag wins", () => {
    expect(resolvePacksDir("/tmp/packs", { LVTT_WORLD: "/world" })).toBe("/tmp/packs");
  });
  test("falls back to <LVTT_WORLD>/packs", () => {
    expect(resolvePacksDir(undefined, { LVTT_WORLD: "/world" })).toBe(join("/world", "packs"));
  });
  test("undefined when neither is set (core/long-rim only)", () => {
    expect(resolvePacksDir(undefined, {})).toBeUndefined();
  });
});

describe("loadWorldPacks — read GM .lcp files into validated packs", () => {
  test("absent dir → [] (no GM content), never throws", async () => {
    expect(await loadWorldPacks(undefined)).toEqual([]);
    expect(await loadWorldPacks("/no/such/dir/at/all")).toEqual([]);
  });
  test("loads the real NPC .lcp fixtures and the compendium resolves npc_class", async () => {
    const packs = await loadWorldPacks(NPC_PACKS_DIR);
    expect(packs.length).toBeGreaterThan(0);
    const compendium = buildCompendium(packs);
    // The real Massif NPC pack ships 33 classes (mirrored across v2/v3 layouts).
    expect(compendium.count("npc_class")).toBe(33);
  });
});

describe("findNpcClass — resolve a class by id or name substring", () => {
  test("resolves a real NPC class by name substring (case-insensitive) and by id", async () => {
    const compendium = buildCompendium(await loadWorldPacks(NPC_PACKS_DIR));
    const byName = findNpcClass(compendium, "assault");
    expect(byName).toBeDefined();
    expect((byName!.name ?? "").toLowerCase()).toContain("assault");
    // An exact id match resolves the same class.
    const byId = findNpcClass(compendium, byName!.id!);
    expect(byId?.id).toBe(byName!.id);
  });
  test("no match → undefined", async () => {
    const compendium = buildCompendium(await loadWorldPacks(NPC_PACKS_DIR));
    expect(findNpcClass(compendium, "no_such_npc_class_xyz")).toBeUndefined();
  });
  test("an empty compendium (no packs) resolves nothing", () => {
    expect(findNpcClass(buildCompendium(), "assault")).toBeUndefined();
  });
});

// ── (a) pure: CLI template/feature resolution, advisory warnings, and the `npc-info`
// payload. Real v3+v2 NPC fixtures (same packs `findNpcClass`'s tests use), no ws/server.

describe("findNpcTemplate — resolve a template by id or name substring", () => {
  test("resolves a real NPC template by name substring (case-insensitive) and by id", async () => {
    const compendium = buildCompendium(await loadWorldPacks(NPC_PACKS_DIR));
    const byName = findNpcTemplate(compendium, "veteran");
    expect(byName?.id).toBe("npct_veteran");
    const byId = findNpcTemplate(compendium, "npct_veteran");
    expect(byId?.id).toBe("npct_veteran");
  });
  test("no match → undefined", async () => {
    const compendium = buildCompendium(await loadWorldPacks(NPC_PACKS_DIR));
    expect(findNpcTemplate(compendium, "no_such_npc_template_xyz")).toBeUndefined();
  });
  test("an empty compendium (no packs) resolves nothing", () => {
    expect(findNpcTemplate(buildCompendium(), "veteran")).toBeUndefined();
  });
});

describe("resolveOptionalFeatureRef — --feature typo protection (decision 9)", () => {
  let compendium: ReturnType<typeof buildCompendium>;
  let aceClass: NpcClassBlock;
  let classPool: { base: unknown[]; optional: { id?: string; name?: string }[] };

  beforeAll(async () => {
    compendium = buildCompendium(await loadWorldPacks(NPC_PACKS_DIR));
    aceClass = findNpcClass(compendium, "npcc_ace")!;
    classPool = resolveOriginFeatures({
      originId: aceClass.id,
      explicitBase: aceClass.base_features,
      explicitOptional: aceClass.optional_features,
      compendium,
    });
  });

  test("resolves by exact id", () => {
    expect(resolveOptionalFeatureRef([classPool.optional], "npcf_bombing_bay_ace")).toBe("npcf_bombing_bay_ace");
  });
  test("resolves by name substring (case-insensitive)", () => {
    expect(resolveOptionalFeatureRef([classPool.optional], "bombing")).toBe("npcf_bombing_bay_ace");
  });
  test("a real npc_feature id that isn't in ANY offered pool → undefined (not just unresolvable ids)", () => {
    // `npcf_ssc_flight_system_ace` is a real feature id — but it's a BASE feature (already
    // always-on), never offered as an optional pick, so it must NOT resolve here.
    expect(resolveOptionalFeatureRef([classPool.optional], "npcf_ssc_flight_system_ace")).toBeUndefined();
  });
  test("an unresolvable ref → undefined", () => {
    expect(resolveOptionalFeatureRef([classPool.optional], "no_such_feature_xyz")).toBeUndefined();
  });
});

describe("computeNpcDeployAdvisories — budget + prohibitTemplates warnings (decisions 4/9, decisions/0063)", () => {
  let compendium: ReturnType<typeof buildCompendium>;
  let aceClass: NpcClassBlock;
  let veteran: NpcTemplateBlock;
  let grunt: NpcTemplateBlock;
  let classPool: { optional: { id?: string; name?: string }[] };

  beforeAll(async () => {
    compendium = buildCompendium(await loadWorldPacks(NPC_PACKS_DIR));
    aceClass = findNpcClass(compendium, "npcc_ace")!;
    veteran = findNpcTemplate(compendium, "npct_veteran")!;
    grunt = findNpcTemplate(compendium, "npct_grunt")!;
    classPool = resolveOriginFeatures({
      originId: aceClass.id,
      explicitBase: aceClass.base_features,
      explicitOptional: aceClass.optional_features,
      compendium,
    });
  });

  test("no warnings when picks + templates are all in-bounds and compatible", () => {
    // Ace's class budget defaults to max 2 (no override) — 2 picks, no templates applied.
    const warnings = computeNpcDeployAdvisories({
      npcClass: aceClass,
      resolvedTemplates: [],
      optionalFeatureIds: ["npcf_bombing_bay_ace", "npcf_strafe_ace"],
      classOptionalPool: classPool.optional,
      templateOptionalPools: [],
      tier: 1,
    });
    expect(warnings).toEqual([]);
  });

  test("warns when class optional picks exceed the class's budget max", () => {
    const warnings = computeNpcDeployAdvisories({
      npcClass: aceClass,
      resolvedTemplates: [],
      // 3 picks > the class's default max of 2.
      optionalFeatureIds: ["npcf_bombing_bay_ace", "npcf_strafe_ace", "npcf_missile_swarm_ace"],
      classOptionalPool: classPool.optional,
      templateOptionalPools: [],
      tier: 1,
    });
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("class optional picks (3)");
    expect(warnings[0]).toContain("max 2");
  });

  test("warns when two applied templates are mutually prohibitTemplates-flagged (Veteran ⇄ Grunt)", () => {
    const warnings = computeNpcDeployAdvisories({
      npcClass: aceClass,
      resolvedTemplates: [veteran, grunt],
      optionalFeatureIds: [],
      classOptionalPool: classPool.optional,
      templateOptionalPools: [[], []],
      tier: 1,
    });
    expect(warnings.some((w) => w.includes("npct_veteran") && w.includes("npct_grunt") && w.includes("incompatible"))).toBe(true);
  });
});

describe("buildNpcInfo — the `npc-info` payload (packs-local, no ws)", () => {
  test("lists Ace's base/optional features, its class budget, and every loaded template", async () => {
    const compendium = buildCompendium(await loadWorldPacks(NPC_PACKS_DIR));
    const aceClass = findNpcClass(compendium, "npcc_ace")!;
    const info = buildNpcInfo(aceClass, compendium, 1);
    expect(info.classId).toBe("npcc_ace");
    expect(info.baseFeatures.map((f) => f.id)).toContain("npcf_missile_launcher_ace");
    expect(info.optionalFeatures.map((f) => f.id)).toContain("npcf_bombing_bay_ace");
    // Ace carries no `optionalClassMin/Max` override — the documented default applies.
    expect(info.classBudget).toEqual({ sourceId: "npcc_ace", min: 0, max: 2 });
    const veteranRow = info.templates.find((t) => t.id === "npct_veteran");
    expect(veteranRow).toBeDefined();
    // Veteran's `optionalPerTier: 1`, no explicit optionalMin/Max → tier 1 own budget is [1, 1].
    expect(veteranRow!.ownBudget).toEqual({ sourceId: "npct_veteran", min: 1, max: 1 });
    expect(veteranRow!.prohibitTemplates).toEqual(["npct_grunt"]);
    const eliteRow = info.templates.find((t) => t.id === "npct_elite");
    // Elite tops up the CLASS budget by +1/+1 (`optionalClassMin/Max: 1`).
    expect(eliteRow!.classTopUp).toEqual({ min: 1, max: 1 });
  });

  test("an empty compendium's class still resolves a (trivial) payload — no templates loaded", () => {
    const compendium = buildCompendium();
    const bareClass: NpcClassBlock = { id: "npcc_bare", name: "Bare", stats: { hp: 5 } };
    const info = buildNpcInfo(bareClass, compendium, 1);
    expect(info.baseFeatures).toEqual([]);
    expect(info.optionalFeatures).toEqual([]);
    expect(info.templates).toEqual([]);
  });
});

// ── (b) real-ws: the driver against the live backend ──────────────────────────────

let server: ReturnType<typeof Bun.serve>;
let url: string;
let gameUrl: string;
/**
 * The GM reclaim token presented in every `encounter_join`: identity on the wire is this
 * verified token, not a client-asserted `actorId`. Obtained once via a `/ws/game` host-key
 * login in `beforeAll`. The server stamps every command to the token's bound slot (`gm`).
 */
let token: string;
/** A second token bound to a DISTINCT player slot — for the per-actor-isolation undo test. */
let otherToken: string;


/** Authenticate over `/ws/game` and capture the issued reclaim token (hostKey ⇒ gm, slotId ⇒ player). */
async function loginGame(cred: { hostKey: string } | { slotId: string }): Promise<string> {
  // Two-step: REST-login for a token; the ws is token-only.
  return (await restLogin(gameUrl, cred)).token;
}

beforeAll(async () => {
  const b = backend as {
    fetch: (req: Request, server: unknown) => Response | Promise<Response>;
    websocket: unknown;
  };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
  gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  // The host-key login bootstraps + binds the `gm` slot and mints its token.
  token = await loginGame({ hostKey: "gm" });
  // A distinct player slot (+ its token) so the undo test can prove per-actor isolation
  // by VERIFIED slot, not a client-asserted actorId (which the server ignores).
  if (activeGameRoom.state.slots["other"] === undefined) {
    await activeGameRoom.applyGameCommand(
      { type: "define_slot", actorId: "other", slotId: "other", name: "Other", role: "player" },
      "other",
    );
  }
  otherToken = await loginGame({ slotId: "other" });
});

afterAll(() => {
  server.stop(true);
});

describe("runEncounterOnce — real ws round-trip", () => {
  test("join handshake → welcome carries the empty room, read-only reports it", async () => {
    const res = await runEncounterOnce({ url: url, token, encounterId: "cli-it-1", build: null });
    expect(res.encounterId).toBe("cli-it-1");
    expect(res.you.id).not.toBe("");
    expect(res.state.combatants).toEqual({});
    expect(res.state.order).toEqual([]);
  });

  test("a command round-trips: add then read back the authoritative state", async () => {
    const enc = "cli-it-2";
    const c = mech("atk", "Everest");
    const added = await runEncounterOnce({ url: url, token, encounterId: enc, build: (actorId) => addCombatant(actorId, c) });
    expect(added.state.combatants["atk"]?.name).toBe("Everest");
    expect(added.state.order).toEqual(["atk"]);
    expect(added.undoState.canUndo).toBe(true);

    // A fresh connection sees the same authoritative state (server-authoritative).
    const seen = await runEncounterOnce({ url: url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["atk"]?.name).toBe("Everest");
  });

  test("set-hp clamps to bounds; an out-of-range value is clamped server-side", async () => {
    const enc = "cli-it-3";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("c1", "Everest", 10)) });
    const lowered = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => setHp(a, "c1", 4) });
    expect(lowered.state.combatants["c1"]?.current.hp).toBe(4);
    // Above max → clamped to maxHp (loose-validation bounds, not a rejection).
    const over = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => setHp(a, "c1", 999) });
    expect(over.state.combatants["c1"]?.current.hp).toBe(10);
  });

  test("player credential (otherToken): an owned command resolves; the identical command against a GM-controlled combatant is REJECTED with category permission (player-credential Phase 1, D1/D5)", async () => {
    // Both halves in ONE test — a green half must not be able to hide a dead half
    // (see the tracker's Phase 1 validation note).
    const enc = "cli-it-player-cred";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("mine", "Mine")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("theirs", "Theirs")) });
    // As the GM: hand "mine" over to the "other" player slot. Both combatants start
    // GM-controlled (`mech()` sets no `controllerSlotId`); "theirs" stays GM-controlled.
    await runEncounterOnce({
      url, token, encounterId: enc,
      build: (a) => setController({ actorId: a, combatantId: "mine", controllerSlotId: "other" }),
    });
    const afterAssign = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(afterAssign.state.combatants["mine"]?.controllerSlotId).toBe("other");
    expect(afterAssign.state.combatants["theirs"]?.controllerSlotId ?? null).toBeNull();

    // As "other" (a REAL verified player token, not a client-asserted actorId): an
    // owned command against "mine" resolves — no rejection, and the HP actually moves.
    const owned = await runEncounterOnce({ url, token: otherToken, encounterId: enc, build: (a) => setHp(a, "mine", 4) });
    expect(owned.rejection).toBeUndefined();
    expect(owned.state.combatants["mine"]?.current.hp).toBe(4);

    // As "other": the SAME shape of command against "theirs" (still GM-controlled) is
    // REJECTED — assert the rejection's category + reason, never a bare failure, and
    // confirm the write did NOT apply (state unchanged at its spawn hp of 10).
    const rejected = await runEncounterOnce({ url, token: otherToken, encounterId: enc, build: (a) => setHp(a, "theirs", 4) });
    expect(rejected.rejection).toBeDefined();
    expect(rejected.rejection?.category).toBe("permission");
    expect(rejected.rejection?.reason).toBeTruthy();
    expect(rejected.state.combatants["theirs"]?.current.hp).toBe(10);
  });

  test("player credential: `move` on a GM-controlled combatant is a permission-denied INTENT — the verb exits non-zero, never ok (friction 538)", async () => {
    // The intent-path twin of the command rejection above: `move` sends a `request_move`
    // intent, which the room's `canResolveIntent` gate denies. That gate once dropped the
    // intent with only a server-side log, so the CLI read the unchanged state as success.
    const enc = "cli-it-player-intent-denied";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("theirs", "Theirs")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => moveToken(a, "theirs", squareCell(0, 0)) });

    const ctx = { json: false, url, encounterId: enc, actorId: "other", token: otherToken, credential: { slotId: "other" }, env: {} as Record<string, string | undefined>, r: makeReporter(false, "encounter") };
    const rc = await ENCOUNTER_VERBS["move"]!(parseArgs(["encounter", "move", "--combatant", "theirs", "--to", "1,0"]), ctx);
    expect(rc).toBe(EXIT.failed);

    const after = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(after.state.combatants["theirs"]?.pos).toEqual(squareCell(0, 0));
  });

  test("status and activate-unit settle to authoritative state", async () => {
    const enc = "cli-it-4";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("c1", "A")) });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("c2", "B")) });
    const statused = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => applyStatus({ actorId: a, combatantId: "c1", status: "Lock On" }) });
    expect(statused.state.combatants["c1"]?.statuses.map((s) => s.name)).toContain("Lock On");

    // c1 (a PC-side mech) is on the opening PC side → activating it is legal.
    const acted = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "c1") });
    expect(activeActor(acted.state.activation)).toBe("c1");
  });

  test("activate-unit then end-turn round-trip through the real authority: the two-phase turn + side flip settle", async () => {
    const enc = "cli-it-activate";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("p1", "Player Mech")) });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });
    // Opens players-first (R5 default for a fresh fight).
    const opened = await runEncounterOnce({ url: url, token, encounterId: enc, build: null });
    expect(opened.state.activation.activeSide).toBe("pc");

    // The GM activates the PC: its budget binds, p1 is now mid-turn — no flip, no acted-set
    // change yet (that is `end_turn`'s job in the two-phase model).
    const acted = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "p1") });
    expect(activeActor(acted.state.activation)).toBe("p1");
    expect(acted.state.activation.activated).toEqual([]);
    expect(acted.state.activation.activeSide).toBe("pc");
    expect(acted.state.activation.turn).toEqual({ phase: "acting", actor: "p1", budget: { actions: 2, move: 4, actionUses: {}, protocolUses: {}, spent: { actions: 0, move: 0 } } });

    // Ending p1's turn moves it into `activated`, returns the turn to idle, and flips to NPC.
    const ended = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "p1") });
    expect(ended.state.activation.turn.phase).toBe("idle");
    expect(ended.state.activation.activated).toEqual(["p1"]);
    expect(ended.state.activation.activeSide).toBe("npc");

    // A fresh connection sees the same authoritative activation state (server-authoritative).
    const seen = await runEncounterOnce({ url: url, token, encounterId: enc, build: null });
    expect(seen.state.activation.activeSide).toBe("npc");
    expect(seen.state.activation.activated).toEqual(["p1"]);
  });

  test("end_round opens the next round on the side that did NOT act last (R5), across the authority", async () => {
    const enc = "cli-it-endround";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("p1", "P")) });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "E")) });
    // Drive a full round: p1 (PC) then e1 (NPC), strict alternation.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "p1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "p1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "e1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "e1") });
    // The round is complete and the NPC (e1) acted last → R5 opens the new round on PC.
    const ended = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endRound(a) });
    expect(ended.state.activation).toEqual({
      round: 2,
      activeSide: "pc",
      activated: [],
      reactionSlot: {}, // e1's activation reopened every slot (`decisions/0056`)
      reactionUses: {},
      actionRoundUses: {},
      turn: { phase: "idle" },
      heldActions: {},
      activationsUsed: {},
      // p1 then e1 each activated once this round — `end_round` carries `turnOrdinal` forward
      // unchanged (it is not a round-boundary concern).
      turnOrdinal: 2,
    });
  });

  test("resource set/delta drive a grounded resource step that round-trips through the authority (E1, D5)", async () => {
    const enc = "cli-it-resource";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("c1", "A")) });
    // set the `limited` resource to 3 (prev 0 — no resource yet).
    const set = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => resourceSet({ actorId: a, combatantId: "c1", key: "limited", val: 3, prev: 0 }) });
    expect(set.state.combatants["c1"]?.current.resources?.limited).toBe(3);
    // delta -1 (a Limited weapon firing) → 2.
    const consumed = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => resourceDelta({ actorId: a, combatantId: "c1", key: "limited", delta: -1 }) });
    expect(consumed.state.combatants["c1"]?.current.resources?.limited).toBe(2);
    // A fresh connection sees the same authoritative resource value.
    const seen = await runEncounterOnce({ url: url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["c1"]?.current.resources?.limited).toBe(2);
  });

  test("action-use (round grain): legal, REJECTED on a 2nd use in the same round, legal again after end-round — through the real authority (action-usage-limits Phase 2)", async () => {
    const enc = "cli-it-action-use-round";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("p1", "P")) });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "E")) });

    const first = await runEncounterOnce({
      url: url, token, encounterId: enc,
      build: (a) => spendActionUse({ actorId: a, combatantId: "p1", actionId: "synthetic_1_round", grain: "round" }),
    });
    expect(first.state.activation.actionRoundUses).toEqual({ p1: { synthetic_1_round: 1 } });

    // A 2nd use this round is REJECTED — the server relays the precise reason.
    const second = await runEncounterOnce({
      url: url, token, encounterId: enc,
      build: (a) => spendActionUse({ actorId: a, combatantId: "p1", actionId: "synthetic_1_round", grain: "round" }),
    });
    expect(second.rejection).toBeDefined();
    expect(second.state.activation.actionRoundUses).toEqual({ p1: { synthetic_1_round: 1 } }); // unchanged

    // Complete + end the round through the real authority — the round ledger clears.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "p1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "p1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "e1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "e1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endRound(a) });

    const again = await runEncounterOnce({
      url: url, token, encounterId: enc,
      build: (a) => spendActionUse({ actorId: a, combatantId: "p1", actionId: "synthetic_1_round", grain: "round" }),
    });
    expect(again.rejection).toBeUndefined();
    expect(again.state.activation.actionRoundUses).toEqual({ p1: { synthetic_1_round: 1 } });
  });

  test("action-use (scene grain): spent for the encounter, survives end-round — through the real authority (action-usage-limits Phase 2)", async () => {
    const enc = "cli-it-action-use-scene";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("p1", "P")) });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "E")) });

    const spent = await runEncounterOnce({
      url: url, token, encounterId: enc,
      build: (a) => spendActionUse({ actorId: a, combatantId: "p1", actionId: "synthetic_1_scene", grain: "scene" }),
    });
    expect(spent.state.combatants["p1"]?.current.affordanceState?.["synthetic_1_scene"]?.uses).toBe(1);
    expect(spent.undoState.canUndo).toBe(true);

    const second = await runEncounterOnce({
      url: url, token, encounterId: enc,
      build: (a) => spendActionUse({ actorId: a, combatantId: "p1", actionId: "synthetic_1_scene", grain: "scene" }),
    });
    expect(second.rejection).toBeDefined();

    // Complete + end the round — a scene-scoped use is NEVER cleared in-encounter.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "p1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "p1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "e1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "e1") });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endRound(a) });

    const stillSpent = await runEncounterOnce({
      url: url, token, encounterId: enc,
      build: (a) => spendActionUse({ actorId: a, combatantId: "p1", actionId: "synthetic_1_scene", grain: "scene" }),
    });
    expect(stillSpent.rejection).toBeDefined();

    // A fresh connection sees the same authoritative resource value.
    const seen = await runEncounterOnce({ url: url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["p1"]?.current.affordanceState?.["synthetic_1_scene"]?.uses).toBe(1);
  });

  // Weapon `Limited {N}` at the CLI tier — driving the REAL intent → resolve → broadcast → undo
  // pipeline against a REAL Limited
  // weapon: `mw_fuel_rod_gun` (GMS, Main mount — Range 3/Threat 3, 1d3+2 Energy, `Limited
  // {3}`), which ships in `@massif/lancer-data` (the same real weapon `weaponProfile.test.ts`
  // and `resolve.limited.test.ts` use). Spread across separate turns/rounds — like
  // `cli/proofs/weapon-loading.test.ts` — because a standard attack ledgers into the once-per-turn
  // `actionUses["skirmish"]` wall, so a same-turn refire would be confounded by THAT cap,
  // never Limited's.
  test("Limited {3}: legal for 3 fires, REJECTED on the 4th, undo restores a charge — through the real authority (action-usage-limits Phase 3)", async () => {
    const enc = "cli-it-limited";
    const FUEL_ROD_GUN: WeaponProfile = {
      id: "mw_fuel_rod_gun",
      name: "Fuel Rod Gun",
      damage: { count: 1, sides: 3, bonus: 2, type: "energy" },
      ap: false,
      overkill: false,
      reliable: 0,
      limited: 3,
      instanceId: "atk:0",
      range: [{ kind: "range", val: 3 }, { kind: "threat", val: 3 }],
    };
    const atk: Combatant = { ...mech("atk", "Gunner"), base: { ...mech("atk", "Gunner").base, weapons: [FUEL_ROD_GUN] } };
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, atk) });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, npc("tgt", "Target")) });
    // Place both within the weapon's Range 3 (exempt from speed budget — a pre-turn placement).
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "atk", squareCell(0, 0)) });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "tgt", squareCell(3, 0)) });

    const fire = (a: string) =>
      requestAttack({ attacker: "atk", target: { kind: "unit", id: "tgt" }, accuracy: 0, weapon: "atk:0" });
    const endTheRound = async () => {
      await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "atk") });
      await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "tgt") });
      await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endTurn(a, "tgt") });
      await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => endRound(a) });
    };

    // Round 1 — the first fire: legal, consumes charge 1 of 3.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "atk") });
    const first = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => ({ type: "intent" as const, intent: fire(a) }) });
    expect(first.rejection).toBeUndefined();
    expect(first.state.combatants["atk"]?.current.affordanceState?.["atk:0"]?.uses).toBe(1);
    await endTheRound();

    // Round 2 — the second fire: legal, consumes charge 2 of 3.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "atk") });
    const second = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => ({ type: "intent" as const, intent: fire(a) }) });
    expect(second.rejection).toBeUndefined();
    expect(second.state.combatants["atk"]?.current.affordanceState?.["atk:0"]?.uses).toBe(2);
    await endTheRound();

    // Round 3 — this turn's FIRST action is the third fire: legal (charge 3 of 3, at the
    // cap). checkbox: UNDO it — the charge is refunded (2 of 3), not merely re-readable as
    // legal — then re-fire (legitimately this turn's first action again, since undo refunded
    // the once-per-turn ledger too): back to charge 3 of 3.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "atk") });
    const third = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => ({ type: "intent" as const, intent: fire(a) }) });
    expect(third.rejection).toBeUndefined();
    expect(third.state.combatants["atk"]?.current.affordanceState?.["atk:0"]?.uses).toBe(3);

    const undone = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => ({ type: "undo" as const }) });
    expect(undone.state.combatants["atk"]?.current.affordanceState?.["atk:0"]?.uses).toBe(2);

    const refired = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => ({ type: "intent" as const, intent: fire(a) }) });
    expect(refired.rejection).toBeUndefined();
    expect(refired.state.combatants["atk"]?.current.affordanceState?.["atk:0"]?.uses).toBe(3);
    await endTheRound();

    // Round 4 — this turn's FIRST action is a 4th fire attempt: REJECTED, unambiguously the
    // Limited wall (checkLimited) — nothing else has been attempted yet this turn, so the
    // once-per-turn ledger is still fresh.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "atk") });
    const fourth = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => ({ type: "intent" as const, intent: fire(a) }) });
    expect(fourth.rejection).toBeDefined();
    expect(fourth.rejection?.category).toBe("illegal");
    expect(fourth.rejection?.reason).toContain("out of charges");
    expect(fourth.state.combatants["atk"]?.current.affordanceState?.["atk:0"]?.uses).toBe(3); // unchanged — the reject spent nothing

    // A fresh connection sees the same authoritative resource value.
    const seen = await runEncounterOnce({ url: url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["atk"]?.current.affordanceState?.["atk:0"]?.uses).toBe(3);
  });

  test("move_token: place then move settles to the authoritative anchor; an illegal move is a no-op", async () => {
    const enc = "cli-it-move";
    const ACTOR = "cli";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Everest")), actorId: ACTOR });

    // First placement (pos null → (0,0)); exempt from speed budget.
    const placed = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(0, 0)), actorId: ACTOR });
    expect(placed.state.combatants["m1"]?.pos).toEqual(squareCell(0, 0));

    // Activate m1 — a real PLAY move is legal only during the unit's own turn.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "m1"), actorId: ACTOR });

    // A legal move within speed 4: (0,0) → (3,0).
    const moved = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(3, 0)), actorId: ACTOR });
    expect(moved.state.combatants["m1"]?.pos).toEqual(squareCell(3, 0));

    // An illegal move beyond speed (distance 8) is rejected server-side — the
    // authoritative state stays put (the unchanged anchor read back) AND the server
    // relays the precise reason, so the CLI reports it honestly rather than rendering
    // a silent no-op as success.
    const blocked = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(11, 0)), actorId: ACTOR });
    expect(blocked.state.combatants["m1"]?.pos).toEqual(squareCell(3, 0));
    expect(blocked.rejection).toBeDefined();
    expect(blocked.rejection?.category).toBe("illegal");
    expect(blocked.rejection?.reason).toMatch(/budget/);
  });

  test("move_token to a NEGATIVE off-map cell relays a rejection and settles — it does NOT hang the CLI (friction 2026-07-21 #6)", async () => {
    // `lvtt encounter move --to -1,0` once hung the CLI indefinitely. The cause was NOT the
    // arg parser (see args.test.ts — `-1,0` parses fine); it was the ws settle loop waiting on
    // a rejected no-op with no relayed reason. On the default 0-indexed SQUARE grid a negative
    // coordinate is genuinely off-map (`0 <= x < width`), so the reducer hard-rejects the move
    // as a no-op — the exact shape that hung. The server's `encounter_command_rejected` relay
    // is what arms the settle window; this pins that an off-map NEGATIVE cell settles promptly
    // with a relayed reason. (Distinct reducer branch — off-map footprint fit — from the
    // over-budget rejection pinned above.)
    const enc = "cli-it-move-negcoord";
    const ACTOR = "cli";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Everest")), actorId: ACTOR });

    // Deploy on-map first (first placement is budget-exempt).
    const placed = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(0, 0)), actorId: ACTOR });
    expect(placed.state.combatants["m1"]?.pos).toEqual(squareCell(0, 0));
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "m1"), actorId: ACTOR });

    // The reported command: move to a negative cell. Off-map on square → hard reject.
    // If the relay regressed, `runEncounterOnce` would block until its hard timeout and
    // this expectation would fail — the CLI must never silently hang here again.
    const negMove = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(-1, 0)), actorId: ACTOR });
    expect(negMove.rejection).toBeDefined();
    expect(negMove.rejection?.category).toBe("illegal");
    expect(negMove.rejection?.reason).toMatch(/off-map|overlapping|reach/);
    // The authoritative anchor is unchanged — a rejected move is a no-op.
    expect(negMove.state.combatants["m1"]?.pos).toEqual(squareCell(0, 0));
  });

  test("place_token (edit mode) drops the speed budget over ws — where move is rejected, place lands", async () => {
    const enc = "cli-it-place";
    const ACTOR = "cli"; // the CLI authenticates as GM — place_token is GM-only.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Everest")), actorId: ACTOR });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(0, 0)), actorId: ACTOR });
    // Activate m1 so the move below is gated by the SPEED BUDGET, not the activation wall.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "m1"), actorId: ACTOR });

    // move beyond speed (distance 8) is rejected — the anchor stays at (0,0).
    const moveBlocked = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(8, 0)), actorId: ACTOR });
    expect(moveBlocked.state.combatants["m1"]?.pos).toEqual(squareCell(0, 0));

    // place to that same far cell SUCCEEDS — the budget tier is gone, footprint still fits.
    const placed = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => placeToken(a, "m1", squareCell(8, 0)), actorId: ACTOR });
    expect(placed.state.combatants["m1"]?.pos).toEqual(squareCell(8, 0));

    // but the footprint invariant still holds — a place off the grid is rejected (anchor unchanged).
    const offMap = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => placeToken(a, "m1", squareCell(999, 0)), actorId: ACTOR });
    expect(offMap.state.combatants["m1"]?.pos).toEqual(squareCell(8, 0));
  });

  test("set_terrain round-trips, and solid terrain blocks a move into it (the unified seam)", async () => {
    const enc = "cli-it-terrain";
    const ACTOR = "cli";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Everest")), actorId: ACTOR });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(0, 0)), actorId: ACTOR });
    // Activate m1 so the move below is gated by TERRAIN, not the activation wall.
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => activateUnit(a, "m1"), actorId: ACTOR });

    // Author solid terrain at (2,0) — the authoritative state carries it back.
    const terr = await runEncounterOnce({
      url,
      token,
      encounterId: enc,
      build: (a) => setTerrain(a, squareCell(2, 0), customTerrainCell({ blocksMovement: true })),
      actorId: ACTOR,
    });
    expect(terr.state.terrain["2,0"]).toEqual(customTerrainCell({ blocksMovement: true }));

    // A move onto the solid cell is rejected server-side — the anchor stays at (0,0).
    const blocked = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "m1", squareCell(2, 0)), actorId: ACTOR });
    expect(blocked.state.combatants["m1"]?.pos).toEqual(squareCell(0, 0));
  });

  test("set_edge round-trips, blocks a step across the wall, and feeds footprint-folding LoS (Increment B)", async () => {
    const enc = "cli-it-edge";
    const ACTOR = "cli";
    // Two combatants: attacker at (0,0), defender at (2,0).
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("atk", "Attacker")), actorId: ACTOR });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("def", "Defender")), actorId: ACTOR });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "atk", squareCell(0, 0)), actorId: ACTOR });
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => moveToken(a, "def", squareCell(2, 0)), actorId: ACTOR });

    // Author a sight+movement wall on the (1,0)|(2,0) edge — the authoritative
    // state carries it back, canonical-keyed.
    const walled = await runEncounterOnce({
      url,
      token,
      encounterId: enc,
      build: (a) => setEdge({ actorId: a, a: squareCell(1, 0), b: squareCell(2, 0), edge: { blocksMovement: true, blocksSight: true } }),
      actorId: ACTOR,
    });
    // The encounter is square (server default) — measure keys/footprints/LoS through
    // its own world (the same `worldFor(state)` the reducer/`los` verb use).
    const world = worldFor(walled.state);
    expect(walled.state.edges[edgeMapKey(world, squareCell(1, 0), squareCell(2, 0))]).toEqual({
      blocksMovement: true,
      blocksSight: true,
    });

    // LoS query over real footprints through the live edge layer: the wall on the
    // (1,0)|(2,0) edge cuts the (0,0)→(2,0) sightline ⇒ not visible. (This is what
    // the `lvtt encounter los` verb computes.)
    const atkFp = world.footprint(squareCell(0, 0), 1).cells();
    const defFp = world.footprint(squareCell(2, 0), 1).cells();
    const los = terrainVisibility({ space: world, terrain: walled.state.terrain, from: atkFp, to: defFp, edges: walled.state.edges });
    expect(los.visible).toBe(false);

    // Clearing the wall restores the sightline.
    const cleared = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => setEdge({ actorId: a, a: squareCell(2, 0), b: squareCell(1, 0), edge: {} }), actorId: ACTOR });
    expect(cleared.state.edges).toEqual({});
    const losClear = terrainVisibility({ space: world, terrain: cleared.state.terrain, from: atkFp, to: defFp, edges: cleared.state.edges });
    expect(losClear).toEqual({ visible: true, cover: "none" });
  });

  test("set_edge rejects non-adjacent cells (state unchanged)", async () => {
    const enc = "cli-it-edge-reject";
    const ACTOR = "cli";
    // Non-adjacent a/b → reducer rejects; authoritative edges stay empty.
    const res = await runEncounterOnce({
      url,
      token,
      encounterId: enc,
      build: (a) => setEdge({ actorId: a, a: hexCell(0, 0), b: hexCell(3, 0), edge: { blocksMovement: true } }),
      actorId: ACTOR,
    });
    expect(res.state.edges).toEqual({});
  });

  test("undo across invocations works, keyed on the VERIFIED token's slot (Decision 0016)", async () => {
    // Each runEncounterOnce is a fresh connection, but a stable *token* binds every
    // invocation to the same verified slot, so the room accumulates that slot's
    // per-actor undo stack across connections — a later undo reverts an earlier
    // invocation's command. Identity is the server-verified token, NOT a
    // client-asserted actorId (which the server ignores + re-stamps). This is exactly
    // what the `lvtt encounter` CLI relies on (it presents the GM token every time).
    const enc = "cli-it-5";
    const ACTOR = "cli";
    await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => addCombatant(a, mech("c1", "Everest", 10)), actorId: ACTOR });
    const lowered = await runEncounterOnce({ url: url, token, encounterId: enc, build: (a) => setHp(a, "c1", 3), actorId: ACTOR });
    expect(lowered.state.combatants["c1"]?.current.hp).toBe(3);

    // A new connection, same GM token → undo reverts the set-hp (back to 10): the
    // room keeps the gm slot's per-actor undo stack across connections.
    const undone = await runEncounterOnce({ url: url, token, encounterId: enc, build: () => ({ type: "undo" }), actorId: ACTOR });
    expect(undone.state.combatants["c1"]?.current.hp).toBe(10);

    // A DIFFERENT verified slot (a separate player token) cannot undo the gm slot's
    // command — its own stack is empty, so the undo is a clean no-op and the state
    // stays at 10. Per-actor isolation by VERIFIED slot, not a forgeable wire actorId.
    const other = await runEncounterOnce({ url: url, token: otherToken, encounterId: enc, build: () => ({ type: "undo" }), actorId: "someone-else" });
    expect(other.state.combatants["c1"]?.current.hp).toBe(10);
  });
});

describe("vSetController (ENCOUNTER_VERBS[\"set-controller\"]) — the --slot-with-no---side guard (unit-control-assignment 1.4)", () => {
  // Drives the real `set-controller` verb handler directly (not just the pure
  // `setController` command builder `encounter-commands construction` above covers) —
  // this is what actually parses `--slot`/`--gm`/`--side` and runs the CLI-only
  // guard, so it's the layer that needs its own coverage; `cli/proofs/set-controller.test.ts`
  // is the end-to-end (spawned process + real server) sibling of this same proof.
  function ctxFor(enc: string) {
    return { json: false, url, encounterId: enc, actorId: "gm", token, credential: { hostKey: "gm" }, env: {} as Record<string, string | undefined>, r: makeReporter(false, "encounter") };
  }

  test("--slot with no --side is REJECTED (usage error) when the combatant's current allegiance is npc", async () => {
    const enc = "cli-it-setctrl-guard-1";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    const parsed = parseArgs(["encounter", "set-controller", "e1", "--slot", "alice"]);
    const rc = await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc));
    expect(rc).toBe(EXIT.usage);

    // Never reached the wire — the combatant is untouched.
    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["e1"]?.controllerSlotId ?? null).toBe(null);
    expect(seen.state.combatants["e1"]?.base.allegiance).toBe("npc");
  });

  test("--slot with an explicit --side (even npc) is NOT rejected — the guard only fires on an OMITTED --side", async () => {
    const enc = "cli-it-setctrl-guard-2";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    const parsed = parseArgs(["encounter", "set-controller", "e1", "--slot", "alice", "--side", "npc"]);
    const rc = await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc));
    expect(rc).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["e1"]?.controllerSlotId).toBe("alice");
    expect(seen.state.combatants["e1"]?.base.allegiance).toBe("npc");
  });

  test("--gm needs no --side — the guard never applies when handing a unit back to the GM", async () => {
    const enc = "cli-it-setctrl-guard-3";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    const parsed = parseArgs(["encounter", "set-controller", "e1", "--gm"]);
    const rc = await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc));
    expect(rc).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["e1"]?.controllerSlotId ?? null).toBe(null);
    expect(seen.state.combatants["e1"]?.base.allegiance).toBe("npc"); // untouched
  });

  test("--slot with no --side is NOT rejected when the combatant's current allegiance is already pc", async () => {
    const enc = "cli-it-setctrl-guard-4";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Ally")) }); // allegiance: "pc"

    const parsed = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice"]);
    const rc = await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc));
    expect(rc).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.controllerSlotId).toBe("alice");
  });
});

/**
 * Shared control at the CLI tier — the `--add-controller`/`--remove-controller`
 * read-modify-write and the second CLI-only guard.
 * Same rationale as the `--side` block above: these ergonomics exist only in the
 * verb handler (the command itself carries a whole replacement list), so this is the layer
 * that needs coverage. Note none of this proves the GATE — the CLI authenticates only as
 * the GM, so "a co-driver may actually command the unit" lives in
 * `backend/src/ownershipGate.integration.test.ts` over real ws with two player tokens.
 */
describe("vSetController — the co-controller ergonomics and the reassign guard (unit-control-assignment C1)", () => {
  function ctxFor(enc: string) {
    return { json: false, url, encounterId: enc, actorId: "gm", token, credential: { hostKey: "gm" }, env: {} as Record<string, string | undefined>, r: makeReporter(false, "encounter") };
  }

  test("--add-controller grants a co-driver alongside the owner of record", async () => {
    const enc = "cli-it-setctrl-co-1";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });

    const parsed = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice", "--add-controller", "bob"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc))).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.controllerSlotId).toBe("alice");
    expect(seen.state.combatants["m1"]?.coControllerSlotIds).toEqual(["bob"]);
  });

  test("--add-controller is repeatable, and the reducer drops the owner if named", async () => {
    const enc = "cli-it-setctrl-co-2";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });

    const parsed = parseArgs([
      "encounter", "set-controller", "m1", "--slot", "alice",
      "--add-controller", "bob", "--add-controller", "carol", "--add-controller", "alice",
    ]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc))).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.coControllerSlotIds).toEqual(["bob", "carol"]);
  });

  // The read-modify-write: --remove-controller has to resolve against LIVE state, since
  // the command carries a whole replacement list rather than a delta.
  test("--remove-controller revokes one co-driver and leaves the rest", async () => {
    const enc = "cli-it-setctrl-co-3";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });
    const grant = parseArgs([
      "encounter", "set-controller", "m1", "--slot", "alice",
      "--add-controller", "bob", "--add-controller", "carol",
    ]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(grant, ctxFor(enc))).toBe(EXIT.ok);

    const revoke = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice", "--remove-controller", "bob"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(revoke, ctxFor(enc))).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.coControllerSlotIds).toEqual(["carol"]);
  });

  // The reassign guard. The hazard is SILENCE: co-drivers survive an owner reassignment, which
  // is the correct primitive but not necessarily what the GM expects.
  test("reassigning the owner of a unit that HAS co-drivers is a usage error with no flag", async () => {
    const enc = "cli-it-setctrl-co-4";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });
    const grant = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice", "--add-controller", "bob"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(grant, ctxFor(enc))).toBe(EXIT.ok);

    const reassign = parseArgs(["encounter", "set-controller", "m1", "--slot", "carol"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(reassign, ctxFor(enc))).toBe(EXIT.usage);

    // Never reached the wire — owner AND co-list both untouched.
    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.controllerSlotId).toBe("alice");
    expect(seen.state.combatants["m1"]?.coControllerSlotIds).toEqual(["bob"]);
  });

  test("--keep-controllers is the explicit 'they stay' answer to that guard", async () => {
    const enc = "cli-it-setctrl-co-5";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });
    const grant = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice", "--add-controller", "bob"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(grant, ctxFor(enc))).toBe(EXIT.ok);

    const reassign = parseArgs(["encounter", "set-controller", "m1", "--slot", "carol", "--keep-controllers"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(reassign, ctxFor(enc))).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.controllerSlotId).toBe("carol");
    expect(seen.state.combatants["m1"]?.coControllerSlotIds).toEqual(["bob"]);
  });

  test("--clear-controllers is the explicit 'they go' answer, in the same command", async () => {
    const enc = "cli-it-setctrl-co-6";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });
    const grant = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice", "--add-controller", "bob"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(grant, ctxFor(enc))).toBe(EXIT.ok);

    const reassign = parseArgs(["encounter", "set-controller", "m1", "--slot", "carol", "--clear-controllers"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(reassign, ctxFor(enc))).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.controllerSlotId).toBe("carol");
    expect(seen.state.combatants["m1"]?.coControllerSlotIds).toEqual([]);
  });

  // The guard fires on silence, not on the reassignment — an explicit co-list operation
  // already demonstrates the GM knows co-drivers are in play.
  test("an explicit --add-controller counts as the acknowledgement; no flag needed", async () => {
    const enc = "cli-it-setctrl-co-7";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });
    const grant = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice", "--add-controller", "bob"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(grant, ctxFor(enc))).toBe(EXIT.ok);

    const reassign = parseArgs(["encounter", "set-controller", "m1", "--slot", "carol", "--add-controller", "dave"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(reassign, ctxFor(enc))).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["m1"]?.coControllerSlotIds).toEqual(["bob", "dave"]);
  });

  // The guard is about the OWNER changing. Managing the crew of a unit whose owner stays
  // put is an everyday gesture and must not need a flag.
  test("the guard does NOT fire when the owner is unchanged", async () => {
    const enc = "cli-it-setctrl-co-8";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });
    const grant = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice", "--add-controller", "bob"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(grant, ctxFor(enc))).toBe(EXIT.ok);

    const same = parseArgs(["encounter", "set-controller", "m1", "--slot", "alice"]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(same, ctxFor(enc))).toBe(EXIT.ok);
  });

  test("--clear-controllers and --keep-controllers together are a usage error", async () => {
    const enc = "cli-it-setctrl-co-9";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });

    const parsed = parseArgs([
      "encounter", "set-controller", "m1", "--slot", "alice", "--clear-controllers", "--keep-controllers",
    ]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc))).toBe(EXIT.usage);
  });

  // A GM-owned unit with co-drivers is a deliberately supported shape — RAW's
  // player-nominated allied NPC. It must be reachable from the CLI without a fight.
  test("--gm with --add-controller builds the allied-NPC shape (GM owns, players drive)", async () => {
    const enc = "cli-it-setctrl-co-10";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Ally")) });

    const parsed = parseArgs([
      "encounter", "set-controller", "e1", "--gm", "--add-controller", "alice", "--add-controller", "bob",
    ]);
    expect(await ENCOUNTER_VERBS["set-controller"]!(parsed, ctxFor(enc))).toBe(EXIT.ok);

    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(seen.state.combatants["e1"]?.controllerSlotId ?? null).toBeNull();
    expect(seen.state.combatants["e1"]?.coControllerSlotIds).toEqual(["alice", "bob"]);
  });
});

/**
 * The ARBITRARY-CONTROL-GRANT verbs at the CLI tier — `grant`/`revoke`
 * (`unit-control-assignment` G.1.6, G-D6; `decisions/0179`).
 *
 * These are siblings of `set-controller`, not aliases, and the whole point is what they do
 * NOT write: the owner of record and the side are passed through verbatim, so a grant never
 * moves turn order, allegiance, attribution or party size. The two CLI-only guards
 * `set-controller` carries (`--slot`-with-no-`--side`, and "your co-drivers do not come off
 * automatically") are both keyed on the owner changing and therefore cannot fire here —
 * which is itself pinned below, because "granting a player a hostile NPC" is the central
 * gesture the developer asked for and a guard misfiring on it would block the feature.
 *
 * Same tier rationale as the `set-controller` blocks above: the `--control-only`/`--view-only`
 * narrowing and the read-modify-write live only in the verb handler, so this is the layer
 * that needs coverage. The GATE (a grantee may actually command the unit, a non-grantee may
 * not) is proven with real player credentials in `cli/proofs/control-grant.test.ts`.
 */
describe("vGrant / vRevoke (ENCOUNTER_VERBS[\"grant\"], [\"revoke\"]) — the grant verbs (unit-control-assignment G.1.6)", () => {
  function ctxFor(enc: string) {
    return { json: false, url, encounterId: enc, actorId: "gm", token, credential: { hostKey: "gm" }, env: {} as Record<string, string | undefined>, r: makeReporter(false, "encounter") };
  }
  const run = async (enc: string, argv: string[]) =>
    ENCOUNTER_VERBS[argv[1]!]!(parseArgs(argv), ctxFor(enc));
  const readBack = async (enc: string, id: string) => {
    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    const c = seen.state.combatants[id];
    return {
      ctrl: c?.coControllerSlotIds ?? [],
      eyes: c?.visibilityGrantSlotIds ?? [],
      owner: c?.controllerSlotId ?? null,
      side: c?.base.allegiance,
    };
  };

  test("grant with no flags sets BOTH axes — CTRL and EYES together, the default", async () => {
    const enc = "cli-it-grant-1";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: ["alice"], eyes: ["alice"] });
  });

  // The decoupling that `decisions/0179` point 6 is entirely about, at the CLI tier.
  test("--control-only writes CTRL and leaves EYES alone; --view-only is the mirror", async () => {
    const enc = "cli-it-grant-2";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice", "--control-only"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: ["alice"], eyes: [] });

    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "bob", "--view-only"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: ["alice"], eyes: ["bob"] });
  });

  // THE CENTRAL PIN. A grant is not a re-home: the GM-owned hostile NPC stays GM-owned and
  // stays hostile, so it keeps activating in the NPC bucket. This is also the proof that
  // NEITHER of `set-controller`'s guards fires here — `--slot alice` on an npc-allegiance
  // unit with no `--side` is a usage error for `set-controller` and the intended gesture here.
  test("grant NEVER writes the owner of record or the side — a granted hostile stays GM-owned and hostile", async () => {
    const enc = "cli-it-grant-3";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toEqual({ ctrl: ["alice"], eyes: ["alice"], owner: null, side: "npc" });
  });

  test("a grant on a unit that already HAS an owner passes that owner through verbatim", async () => {
    const enc = "cli-it-grant-4";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("m1", "Rig")) });
    expect(await run(enc, ["encounter", "set-controller", "m1", "--slot", "alice"])).toBe(EXIT.ok);

    expect(await run(enc, ["encounter", "grant", "m1", "--slot", "bob"])).toBe(EXIT.ok);
    expect(await readBack(enc, "m1")).toMatchObject({ owner: "alice", ctrl: ["bob"], eyes: ["bob"] });
  });

  test("revoke --view-only drops EYES and KEEPS CTRL; a full revoke then empties both", async () => {
    const enc = "cli-it-grant-5";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });
    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice"])).toBe(EXIT.ok);

    expect(await run(enc, ["encounter", "revoke", "e1", "--slot", "alice", "--view-only"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: ["alice"], eyes: [] });

    expect(await run(enc, ["encounter", "revoke", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: [], eyes: [] });
  });

  test("revoke touches only the named slot — another slot's grants survive", async () => {
    const enc = "cli-it-grant-6";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });
    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "bob"])).toBe(EXIT.ok);

    expect(await run(enc, ["encounter", "revoke", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: ["bob"], eyes: ["bob"] });
  });

  test("--control-only and --view-only together are a usage error, and nothing is written", async () => {
    const enc = "cli-it-grant-7";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice", "--control-only", "--view-only"])).toBe(EXIT.usage);
    expect(await run(enc, ["encounter", "revoke", "e1", "--slot", "alice", "--control-only", "--view-only"])).toBe(EXIT.usage);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: [], eyes: [] });
  });

  test("a missing --slot is a usage error for both verbs, and nothing is written", async () => {
    const enc = "cli-it-grant-8";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "e1"])).toBe(EXIT.usage);
    expect(await run(enc, ["encounter", "revoke", "e1"])).toBe(EXIT.usage);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: [], eyes: [] });
  });

  test("a missing <combatant> is a usage error for both verbs", async () => {
    const enc = "cli-it-grant-9";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "--slot", "alice"])).toBe(EXIT.usage);
    expect(await run(enc, ["encounter", "revoke", "--slot", "alice"])).toBe(EXIT.usage);
  });

  // An unresolvable `<combatant>` reports as EXIT.failed, NOT EXIT.usage — deliberately the
  // same code `set-controller` gives for the same input (`vSetController`'s `preId === null`
  // branch). The tracker's Gotchas settled this split: a usage error is a MALFORMED
  // invocation, an unresolved ref is a plain lookup failure, and the two sibling verbs must
  // not disagree about which one "no such unit" is. Either way nothing reaches the wire.
  test("an unknown <combatant> fails without writing anything, matching set-controller's exit code", async () => {
    const enc = "cli-it-grant-10";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "nope", "--slot", "alice"])).toBe(EXIT.failed);
    expect(await run(enc, ["encounter", "set-controller", "nope", "--slot", "alice"])).toBe(EXIT.failed);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: [], eyes: [] });
  });

  test("a repeated grant is idempotent — the reducer dedupes both lists", async () => {
    const enc = "cli-it-grant-11";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: ["alice"], eyes: ["alice"] });
  });

  // The GM's only readout for "who did I hand this unit to?" — a set control with no visible
  // readout is as unreachable as no control at all. The negative half (no markers when both
  // lists are empty) is meaningful precisely because the positive half in the same test shows
  // the markers do appear on the same combatant line.
  test("`show` renders the two grant lists per unit as ctrl[…] eyes[…], and neither when both are empty", async () => {
    const enc = "cli-it-grant-13";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });
    const bare = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(renderEncounter(bare.state)).not.toMatch(/ctrl\[|eyes\[/);

    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await run(enc, ["encounter", "grant", "e1", "--slot", "bob", "--control-only"])).toBe(EXIT.ok);
    const granted = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(renderEncounter(granted.state)).toContain("ctrl[alice,bob] eyes[alice]");

    // Each half is omitted on its own, so a CTRL-without-EYES unit reads as exactly that.
    expect(await run(enc, ["encounter", "revoke", "e1", "--slot", "alice", "--view-only"])).toBe(EXIT.ok);
    const revoked = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(renderEncounter(revoked.state)).toContain("ctrl[alice,bob]");
    expect(renderEncounter(revoked.state)).not.toMatch(/eyes\[/);
  });

  test("revoking a slot that holds no grant is a harmless no-op, not an error", async () => {
    const enc = "cli-it-grant-12";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, npc("e1", "Enemy")) });

    expect(await run(enc, ["encounter", "revoke", "e1", "--slot", "alice"])).toBe(EXIT.ok);
    expect(await readBack(enc, "e1")).toMatchObject({ ctrl: [], eyes: [] });
  });
});

/**
 * `drive()`'s needs-decision exit code (`cli-needs-decision-exit-code` Phase 1).
 *
 * Every command-issuing encounter verb funnels through `encounter-verb-context.ts`'s `drive()`,
 * which used to `return EXIT.ok` for a settled result carrying an unanswered `res.prompt` — a
 * command that applied NOTHING reporting success to the shell. Under the `set -euo pipefail`
 * every bash proof script used, that made a skipped step invisible and every later assertion a
 * measurement of a state that never advanced.
 *
 * These drive the real `move` verb handler through `ENCOUNTER_VERBS` against the live ws server
 * (the `vSetController` idiom above), so what is asserted is the handler's actual returned exit
 * code — not a re-derivation of `drive()`'s tail. **The exit code and the no-op are asserted
 * together**: a test that only checked the code could pass on a coincidence (any nonzero for any
 * reason), and a test that only checked position would not notice the code regressing to 0.
 *
 * The fixture is `backend/src/encounterDriveCheckpoint.integration.test.ts`'s recipe, which is
 * where the working "how do I actually get a checkpoint to fire" knowledge lives: a hostile
 * (`npc`-allegiance) armed watcher parked one cell from the mover's anchor, with the mover's turn
 * activated (`gatherMoveCheckpoint` only runs while `turn.phase === "acting"`). The watcher's
 * weapon carries no `range`, so the empty-range fallback gives it Threat 1 — enough for
 * `compileOverwatchOffers`' eligibility gates without any pack content. The production Overwatch
 * consumer is live by default here (this file serves the singleton `backend/src/index`), so this
 * is a reachability proof, not a synthetic one.
 *
 * DECLINE draws zero dice, so nothing here depends on a dice script.
 */
describe("drive() exits EXIT.needsDecision on an unanswered prompt (cli-needs-decision-exit-code Phase 1)", () => {
  /** A `move`-verb ctx bound to one encounter id, mirroring `vSetController`'s `ctxFor`. */
  function ctxFor(enc: string) {
    return { json: false, url, encounterId: enc, actorId: "gm", token, credential: { hostKey: "gm" }, env: {} as Record<string, string | undefined>, r: makeReporter(false, "encounter") };
  }

  /** A plain armed hostile: no `range` on the weapon ⇒ Threat 1, which is all Overwatch needs. */
  function watcher(id: string, name: string): Combatant {
    return {
      id,
      kind: "mech",
      name,
      base: {
        maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc",
        weapons: [{ id: "mw_watch_plain", name: "Watcher Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 } as WeaponProfile],
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: null,
    };
  }

  /** Mover at 0,0 (turn activated) + armed hostile watcher at 1,0 — a move to 3,0 crosses its threat. */
  async function seedCheckpoint(enc: string): Promise<void> {
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("mover", "Mover", 20)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, watcher("watcher", "Watcher")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "mover", squareCell(0, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "watcher", squareCell(1, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => activateUnit(a, "mover") });
  }

  const posOf = async (enc: string, id: string) => (await runEncounterOnce({ url, token, encounterId: enc, build: null })).state.combatants[id]?.pos ?? null;

  test("an UNANSWERED Overwatch checkpoint exits EXIT.needsDecision and moves nothing", async () => {
    const enc = "cli-it-needsdec-1";
    await seedCheckpoint(enc);
    expect(await posOf(enc, "mover")).toEqual(squareCell(0, 0));

    const parsed = parseArgs(["encounter", "move", "--combatant", "mover", "--to", "3,0"]);
    const rc = await ENCOUNTER_VERBS["move"]!(parsed, ctxFor(enc));

    // If this is EXIT.ok the fix has regressed; if it is EXIT.failed the move was REJECTED and
    // the checkpoint premise has dissolved (a rejection is a different, already-honest thing).
    expect(rc).toBe(EXIT.needsDecision);
    // …and the halt really was a no-op: nothing applied while the prompt sits unanswered.
    expect(await posOf(enc, "mover")).toEqual(squareCell(0, 0));
  });

  test("the SAME move with --choice …=decline exits EXIT.ok and actually displaces the mover", async () => {
    const enc = "cli-it-needsdec-2";
    await seedCheckpoint(enc);

    const parsed = parseArgs(["encounter", "move", "--combatant", "mover", "--to", "3,0", "--choice", "move_checkpoint:overwatch:watcher=decline"]);
    const rc = await ENCOUNTER_VERBS["move"]!(parsed, ctxFor(enc));

    expect(rc).toBe(EXIT.ok);
    expect(await posOf(enc, "mover")).toEqual(squareCell(3, 0));
  });

  test("a move with no watcher in threat is unaffected — EXIT.ok, no prompt anywhere near it", async () => {
    // The negative control: `drive()`'s new tail must not turn ordinary successes nonzero.
    const enc = "cli-it-needsdec-3";
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("mover", "Mover", 20)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "mover", squareCell(0, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => activateUnit(a, "mover") });

    const parsed = parseArgs(["encounter", "move", "--combatant", "mover", "--to", "2,0"]);
    expect(await ENCOUNTER_VERBS["move"]!(parsed, ctxFor(enc))).toBe(EXIT.ok);
    expect(await posOf(enc, "mover")).toEqual(squareCell(2, 0));
  });
});

/**
 * Rejection stream routing (`projects/cli-invalid-action-errors.md` Phase 2). Drives the whole
 * `runEncounter` entry point — REST auth, verb dispatch, `drive()`, and the catch — with
 * `console.log`/`console.error` swapped for capture (the `overlay-cli.test.ts` pattern), because
 * the stream a reason lands on is only observable above `runEncounterOnce`. The `rejection`
 * assertions elsewhere in this file read `res.rejection` as data and never touch `drive()`.
 */
describe("runEncounter rejection routing — the reason is on stderr, the board on stdout", () => {
  async function capture(argv: string[], json = false): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...a: unknown[]) => { out += a.join(" ") + "\n"; };
    console.error = (...a: unknown[]) => { err += a.join(" ") + "\n"; };
    try {
      const code = await runEncounter(parseArgs(argv), json, { LVTT_HOST_KEY: "gm" });
      return { code, out, err };
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  }
  const occurrences = (hay: string, needle: string) => hay.split(needle).length - 1;

  async function seed(enc: string): Promise<void> {
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("alpha", "Alpha")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("bravo", "Bravo")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "alpha", squareCell(1, 1)) });
  }

  test("an off-map place: exit 1, the reason once on stderr, the board (and no REJECTED line) on stdout", async () => {
    const enc = "cli-it-reject-stream-1";
    await seed(enc);
    const res = await capture(["encounter", "place", "--combatant", "bravo", "--to", "-1,-1", "--url", url, "--encounter", enc]);
    expect(res.code).toBe(EXIT.failed);
    expect(res.err).toContain("lvtt encounter: REJECTED — place_token: combatant bravo cannot be placed");
    expect(occurrences(res.err, "REJECTED —")).toBe(1);
    expect(res.out).toContain(`encounter ${enc}`);
    expect(res.out).not.toContain("REJECTED");
  });

  test("an occupied-cell place is routed the same way", async () => {
    const enc = "cli-it-reject-stream-2";
    await seed(enc);
    const res = await capture(["encounter", "place", "--combatant", "bravo", "--to", "1,1", "--url", url, "--encounter", enc]);
    expect(res.code).toBe(EXIT.failed);
    expect(occurrences(res.err, "REJECTED — place_token:")).toBe(1);
    expect(res.out).toContain(`encounter ${enc}`);
  });

  test("--json: the full payload stays on stdout intact, and stderr carries the fail line", async () => {
    const enc = "cli-it-reject-stream-3";
    await seed(enc);
    const res = await capture(["encounter", "place", "--combatant", "bravo", "--to", "-1,-1", "--url", url, "--encounter", enc], true);
    expect(res.code).toBe(EXIT.failed);
    const payload = JSON.parse(res.out) as { ok: boolean; rejected: boolean; reason: string; category: string; state: EncounterState };
    expect(payload).toMatchObject({ ok: false, rejected: true, category: "illegal" });
    expect(payload.reason).toContain("cannot be placed");
    expect(payload.state.combatants["alpha"]?.pos).toEqual(squareCell(1, 1));
    expect(JSON.parse(res.err)).toEqual({ ok: false, error: payload.reason, rejected: true, category: "illegal" });
  });

  // D9: `resolveCombatantId` reported, then the build callback threw and `runEncounter`'s catch
  // reported the same miss again. "Exactly once", not "present" — the defect was a duplicate.
  for (const argv of [
    ["place", "--combatant", "charlie", "--to", "3,3"],
    ["move", "--combatant", "charlie", "--to", "3,3"],
    ["forecast-move", "--combatant", "charlie", "--to", "3,3"],
    ["status", "add", "--combatant", "alpha", "--status", "Impaired", "--partner", "charlie"],
  ]) {
    test(`an unknown combatant (${argv[0]}) fails once, at exit 1`, async () => {
      const enc = `cli-it-reject-unknown-${argv[0]}`;
      await seed(enc);
      const res = await capture(["encounter", ...argv, "--url", url, "--encounter", enc]);
      expect(res.code).toBe(EXIT.failed);
      expect(occurrences(res.err, "no combatant matching")).toBe(1);
      expect(res.err).toContain('"charlie"');
      expect(res.out).toBe("");
    });
  }
});

/**
 * `move` prints the sweep's resolver warnings (`projects/rig-stop-in-occupied.md`, developer ruling
 * 3: an endpoint occupant the rig cannot shift is left "with a visible warning"). Live server, real
 * verb handler. A Size-4 Terraforming rig at (0,0) drives to (6,0) onto an occupant standing on that
 * anchor: the knockback has no away-from-the-rig direction and warns. The warning rides the sweep's
 * `encounter_change.resolution`, which the session accumulates into `res.warnings`.
 */
describe("vMove prints a bulldoze sweep's warnings", () => {
  test("a rig parking on an occupant at its destination anchor prints the no-op knockback warning", async () => {
    const enc = "cli-it-bulldoze-warn";
    const rig: Combatant = {
      ...mech("rig", "Rig", 60),
      base: { ...mech("rig", "Rig", 60).base, size: 4, speed: 12 },
      statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }],
    };
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => ({ type: "resize_grid", actorId: a, width: 20, height: 20 }) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, rig) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("occ", "Occupant", 20)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "rig", squareCell(0, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "occ", squareCell(6, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => activateUnit(a, "rig") });

    const lines: string[] = [];
    const base = makeReporter(false, "encounter");
    const r = {
      ...base,
      out(human: () => void) {
        const log = console.log;
        console.log = (...a: unknown[]) => void lines.push(a.join(" "));
        try {
          human();
        } finally {
          console.log = log;
        }
      },
    };
    const ctx = { json: false, url, encounterId: enc, actorId: "gm", token, credential: { hostKey: "gm" }, env: {} as Record<string, string | undefined>, r };
    // The sweep's resolution is a later plan entry than the rig's `move_token`, each flushed to disk
    // before its broadcast, so the preload's 15ms quiet window can settle between them. Widen it for
    // this one call, as `backend/src/autoresolve-cli.integration.test.ts` does for the same reason.
    const prior = process.env.LVTT_WS_SETTLE_MS;
    process.env.LVTT_WS_SETTLE_MS = "150";
    let rc: number;
    try {
      rc = await ENCOUNTER_VERBS["move"]!(parseArgs(["encounter", "move", "--combatant", "rig", "--to", "6,0"]), ctx);
    } finally {
      if (prior === undefined) delete process.env.LVTT_WS_SETTLE_MS;
      else process.env.LVTT_WS_SETTLE_MS = prior;
    }
    expect(rc).toBe(EXIT.ok);
    expect(lines.join("\n")).toContain("@ 6,0");
    expect(lines.join("\n")).toContain("  ! bulldoze: could not place occ's 2-space knockback (no map answer — recorded as a no-op)");
  });
});

/**
 * `forecast-move` (`projects/off-turn-planning.md` 1.4): the read-only "what would this move
 * provoke" query, driven through the real verb handler against a seeded room. On-turn it reads the
 * live state; off-turn it forecasts a fresh turn and says whose turn it is; an unreachable cell
 * is reported, not forecast. It sends nothing, so the mover never moves.
 */
describe("vForecastMove (ENCOUNTER_VERBS[\"forecast-move\"])", () => {
  function hostile(id: string, name: string): Combatant {
    return {
      ...mech(id, name),
      base: {
        ...mech(id, name).base,
        allegiance: "npc",
        weapons: [{ id: "mw_watch_plain", name: "Watcher Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 } as WeaponProfile],
      },
    };
  }

  /** Mover at 0,0 with an armed hostile Watcher adjacent at 1,0, a Brute at 5,0 and an Ally at 0,6; `active` takes the turn. */
  async function seed(enc: string, active: string): Promise<void> {
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("mover", "Mover", 20)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, hostile("watcher", "Watcher")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, hostile("brute", "Brute")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "mover", squareCell(0, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "watcher", squareCell(1, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("ally", "Ally")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "brute", squareCell(5, 0)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "ally", squareCell(0, 6)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => activateUnit(a, active) });
  }

  /** Run the verb and capture the human lines it prints. */
  async function forecast(enc: string, to: string): Promise<{ rc: number; lines: string[] }> {
    const lines: string[] = [];
    const base = makeReporter(false, "encounter");
    const r = {
      ...base,
      out(human: () => void) {
        const log = console.log;
        console.log = (...a: unknown[]) => void lines.push(a.join(" "));
        try {
          human();
        } finally {
          console.log = log;
        }
      },
    };
    const ctx = { json: false, url, encounterId: enc, actorId: "gm", token, credential: { hostKey: "gm" }, env: {} as Record<string, string | undefined>, r };
    const rc = await ENCOUNTER_VERBS["forecast-move"]!(parseArgs(["encounter", "forecast-move", "--combatant", "mover", "--to", to]), ctx);
    return { rc, lines };
  }

  const posOf = async (enc: string, id: string) => (await runEncounterOnce({ url, token, encounterId: enc, build: null })).state.combatants[id]?.pos ?? null;

  test("on-turn: the moves left, the Overwatch it provokes, the same-Size hostile that stops it and who could reach it next turn; moves nothing", async () => {
    const enc = "cli-it-forecast-1";
    await seed(enc, "mover");
    expect(await forecast(enc, "4,0")).toEqual({
      rc: EXIT.ok,
      lines: ["0 moves left", "Overwatch — Watcher", "Stops here: Engaged by Brute", "Brute, Watcher could reach you here next turn"],
    });
    expect(await posOf(enc, "mover")).toEqual(squareCell(0, 0));
  });

  test("off-turn: forecasts a fresh turn from where it stands and says whose turn it is", async () => {
    const enc = "cli-it-forecast-2";
    await seed(enc, "ally");
    expect(await forecast(enc, "3,0")).toEqual({
      rc: EXIT.ok,
      lines: ["planning (it is Ally's turn)", "1 move left", "Overwatch — Watcher", "Brute, Watcher could reach you here next turn"],
    });
    expect(await posOf(enc, "mover")).toEqual(squareCell(0, 0));
  });

  test("a destination only a Boost reaches names its cost and counts the Boost's Speed", async () => {
    const enc = "cli-it-forecast-4";
    await seed(enc, "mover");
    expect(await forecast(enc, "0,5")).toEqual({
      rc: EXIT.ok,
      lines: ["3 moves left", "Boost: costs 1 action", "Overwatch — Watcher", "Brute, Watcher could reach you here next turn"],
    });
  });

  test("an unreachable destination is reported illegal", async () => {
    const enc = "cli-it-forecast-3";
    await seed(enc, "mover");
    expect(await forecast(enc, "0,9")).toEqual({ rc: EXIT.ok, lines: ["illegal: out of reach"] });
  });
});

/**
 * `add --npc`'s born-owner flags (`unit-control-assignment` Phase E.2) — the verb handler is where
 * `--slot`/`--gm`/`--side` are parsed and `set-controller`'s `--side` guard is mirrored, so it is
 * the layer these cover. A guard rejection is asserted to leave the room EMPTY (never reached the
 * wire), a success on authoritative state.
 */
describe("vAdd --npc — born owned (ENCOUNTER_VERBS[\"add\"], unit-control-assignment Phase E.2)", () => {
  function ctxFor(enc: string) {
    return { json: false, url, encounterId: enc, actorId: "gm", token, credential: { hostKey: "gm" }, env: {} as Record<string, string | undefined>, r: makeReporter(false, "encounter") };
  }
  const add = (enc: string, extra: string[]) =>
    ENCOUNTER_VERBS["add"]!(parseArgs(["encounter", "add", "--npc", "assault", "--packs", NPC_PACKS_DIR, "--combatant-id", "n1", ...extra]), ctxFor(enc));
  const readBack = async (enc: string) => {
    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    const c = seen.state.combatants["n1"];
    return c === undefined ? undefined : { owner: c.controllerSlotId ?? null, side: c.base.allegiance };
  };

  test("no owner flags ⇒ GM-owned, NPC-side (today's deploy, unchanged)", async () => {
    const enc = "cli-it-born-1";
    expect(await add(enc, [])).toBe(EXIT.ok);
    expect(await readBack(enc)).toEqual({ owner: null, side: "npc" });
  });

  test("--slot alice --side pc ⇒ born owned by alice on the PC side", async () => {
    const enc = "cli-it-born-2";
    expect(await add(enc, ["--slot", "alice", "--side", "pc"])).toBe(EXIT.ok);
    expect(await readBack(enc)).toEqual({ owner: "alice", side: "pc" });
  });

  test("--slot with an explicit --side npc is honored — the guard fires only on an OMITTED --side", async () => {
    const enc = "cli-it-born-3";
    expect(await add(enc, ["--slot", "alice", "--side", "npc"])).toBe(EXIT.ok);
    expect(await readBack(enc)).toEqual({ owner: "alice", side: "npc" });
  });

  test("--gm --side pc ⇒ a GM-driven ally", async () => {
    const enc = "cli-it-born-4";
    expect(await add(enc, ["--gm", "--side", "pc"])).toBe(EXIT.ok);
    expect(await readBack(enc)).toEqual({ owner: null, side: "pc" });
  });

  test("usage errors never reach the wire: --slot with no --side, --slot with --gm, a bad --side", async () => {
    for (const [i, extra] of [["--slot", "alice"], ["--slot", "alice", "--gm", "--side", "pc"], ["--side", "ally"]].entries()) {
      const enc = `cli-it-born-usage-${i}`;
      expect(await add(enc, extra)).toBe(EXIT.usage);
      expect(await readBack(enc)).toBeUndefined();
    }
  });

  test("the owner flags are NPC-only — on another source path they are a usage error, not silently dropped", async () => {
    const enc = "cli-it-born-nonnpc";
    const rc = await ENCOUNTER_VERBS["add"]!(parseArgs(["encounter", "add", "--object", "Crate", "--size", "1", "--slot", "alice", "--side", "pc"]), ctxFor(enc));
    expect(rc).toBe(EXIT.usage);
    const seen = await runEncounterOnce({ url, token, encounterId: enc, build: null });
    expect(Object.keys(seen.state.combatants)).toEqual([]);
  });
});

/**
 * **Phase E's validation seam: a CLI run deploying an NPC owned by a player slot, that player
 * commanding it.** Every step is the real `runEncounter` entry point — REST login, a real verified
 * player socket via `--as <slot>`, the server's permission gate — and every verdict is read back
 * off authoritative state. `bornbob` holds no claim on the unit, so his IDENTICAL command is the
 * control that proves the acceptance is ownership, not an open door.
 */
describe("born-owned NPC — the player commands it, a non-owner cannot (unit-control-assignment Phase E seam)", () => {
  beforeAll(async () => {
    for (const id of ["bornalice", "bornbob"]) {
      if (activeGameRoom.state.slots[id] === undefined) {
        await activeGameRoom.applyGameCommand({ type: "define_slot", actorId: id, slotId: id, name: id, role: "player" }, id);
      }
    }
  });
  async function lvtt(argv: string[]): Promise<number> {
    const origLog = console.log;
    const origErr = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      return await runEncounter(parseArgs([...argv, "--url", url]), true, { LVTT_HOST_KEY: "gm" });
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  }
  const unit = async (enc: string) => (await runEncounterOnce({ url, token, encounterId: enc, build: null })).state.combatants["born"];

  test("GM deploys it born owned by bornalice; bornalice's set-hp is ACCEPTED, bornbob's identical one is REJECTED", async () => {
    const enc = "cli-it-born-seam";
    expect(await lvtt(["encounter", "add", "--npc", "assault", "--packs", NPC_PACKS_DIR, "--combatant-id", "born", "--slot", "bornalice", "--side", "pc", "--encounter", enc])).toBe(EXIT.ok);
    const born = await unit(enc);
    expect(born?.controllerSlotId).toBe("bornalice");
    expect(born?.base.allegiance).toBe("pc");
    const hp0 = born!.current.hp;
    const target = hp0 === 1 ? 2 : 1;

    expect(await lvtt(["encounter", "set-hp", "--combatant", "born", "--hp", String(target), "--encounter", enc, "--as", "bornalice"])).toBe(EXIT.ok);
    expect((await unit(enc))?.current.hp).toBe(target);

    const back = target === 1 ? 2 : 1;
    expect(await lvtt(["encounter", "set-hp", "--combatant", "born", "--hp", String(back), "--encounter", enc, "--as", "bornbob"])).toBe(EXIT.failed);
    const after = await unit(enc);
    expect(after?.current.hp).toBe(target);
    expect(after?.controllerSlotId).toBe("bornalice");
    expect(after?.base.allegiance).toBe("pc");
  });
});

/**
 * `place --nearest` end to end (projects/placetoken-nearest-valid): the developer's scenario —
 * five tokens placed one after another on the same tile — through the whole `runEncounter`
 * entry point, asserting the exact cells of the cluster, the relocation announcement, the
 * `--json` fields, and a loud failure when nothing fits in range. The search ORDER is pinned in
 * `packages/domain/src/encounter/nearestPlacement.test.ts`; this pins that the CLI path agrees.
 */
describe("place --nearest — sequential placements on one tile cluster", () => {
  async function capture(argv: string[], json = false): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...a: unknown[]) => { out += a.join(" ") + "\n"; };
    console.error = (...a: unknown[]) => { err += a.join(" ") + "\n"; };
    try {
      const code = await runEncounter(parseArgs(argv), json, { LVTT_HOST_KEY: "gm" });
      return { code, out, err };
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  }
  const place = (enc: string, id: string, ...rest: string[]) =>
    ["encounter", "place", "--combatant", id, "--to", "4,4", "--url", url, "--encounter", enc, ...rest];
  async function stateOf(enc: string): Promise<EncounterState> {
    return (await runEncounterOnce({ url, token, encounterId: enc, build: null })).state;
  }
  async function seed(enc: string, units: Combatant[]): Promise<void> {
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => resizeGrid(a, 10, 10) });
    for (const c of units) await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, c) });
  }

  test("five places on 4,4 land on the exact DIRECTIONS-order cluster, each relocation announced", async () => {
    const enc = "cli-it-nearest-1";
    const ids = ["n1", "n2", "n3", "n4", "n5"];
    await seed(enc, ids.map((id) => mech(id, id.toUpperCase())));
    const lines: string[] = [];
    for (const id of ids) {
      const res = await capture(place(enc, id, "--nearest"));
      expect(res.code).toBe(EXIT.ok);
      lines.push(res.out.split("\n")[0]!);
    }
    const s = await stateOf(enc);
    const w = worldFor(s);
    expect(ids.map((id) => w.key(s.combatants[id]!.pos!))).toEqual(["4,4", "5,4", "5,5", "4,5", "3,5"]);
    expect(lines).toEqual([
      "place: n1 → (4,4) — the requested cell fits",
      "place: n2 → (5,4) — nearest free cell to requested (4,4), 1 away",
      "place: n3 → (5,5) — nearest free cell to requested (4,4), 1 away",
      "place: n4 → (4,5) — nearest free cell to requested (4,4), 1 away",
      "place: n5 → (3,5) — nearest free cell to requested (4,4), 1 away",
    ]);
  });

  test("--json carries requested, placedAt and distance", async () => {
    const enc = "cli-it-nearest-2";
    await seed(enc, [mech("a", "A"), mech("b", "B")]);
    expect((await capture(place(enc, "a"))).code).toBe(EXIT.ok);
    const res = await capture(place(enc, "b", "--nearest"), true);
    expect(res.code).toBe(EXIT.ok);
    expect(JSON.parse(res.out)).toMatchObject({ ok: true, requested: "4,4", placedAt: "5,4", distance: 1 });
  });

  test("Size 2 units cluster without overlapping (even size anchors on the min-corner)", async () => {
    const enc = "cli-it-nearest-3";
    const big = (id: string): Combatant => ({ ...mech(id, id), base: { ...mech(id, id).base, size: 2 } });
    await seed(enc, [big("b1"), big("b2"), big("b3")]);
    for (const id of ["b1", "b2", "b3"]) expect((await capture(place(enc, id, "--nearest"))).code).toBe(EXIT.ok);
    const s = await stateOf(enc);
    const w = worldFor(s);
    expect(["b1", "b2", "b3"].map((id) => w.key(s.combatants[id]!.pos!))).toEqual(["4,4", "6,4", "6,6"]);
  });

  test("no cell fits within --within: exit 1, the radius named on stderr, nothing placed", async () => {
    const enc = "cli-it-nearest-4";
    await seed(enc, [mech("a", "A"), mech("b", "B")]);
    for (const x of [3, 4, 5]) for (const y of [3, 4, 5]) {
      await runEncounterOnce({ url, token, encounterId: enc, build: (a) => setTerrain(a, squareCell(x, y), customTerrainCell({ blocksMovement: true })) });
    }
    const res = await capture(place(enc, "b", "--nearest", "--within", "1"));
    expect(res.code).toBe(EXIT.failed);
    expect(res.err).toContain("place --nearest: no cell within 1 of 4,4 fits b (Size 1); widen with --within <n>");
    expect((await stateOf(enc)).combatants["b"]!.pos).toBeNull();
    const wider = await capture(place(enc, "b", "--nearest", "--within", "2"));
    expect(wider.code).toBe(EXIT.ok);
    expect(wider.out).toContain("place: b → (6,4) — nearest free cell to requested (4,4), 2 away");
  });

  test("--within without --nearest, or a bad radius, is a usage error", async () => {
    const enc = "cli-it-nearest-5";
    expect((await capture(place(enc, "a", "--within", "2"))).code).toBe(EXIT.usage);
    expect((await capture(place(enc, "a", "--nearest", "--within", "-1"))).code).toBe(EXIT.usage);
    expect((await capture(place(enc, "a", "--nearest", "--within", "two"))).code).toBe(EXIT.usage);
  });
});

/**
 * `measure` and `los` through the whole `runEncounter` entry point (`projects/measurement-tool.md`
 * 2.3/2.4). A Size-2 Atk (1..2 × 1..2), a Size-1 Def at 6,2 behind a soft-cover cell at 5,2, and a
 * sight-blocking cell at 2,8. `measureBetween`'s own agreement with the engine is pinned in
 * `packages/rules/src/encounter/effects/measure.test.ts`; this pins the verb's text and `--json`.
 */
describe("encounter measure / los — the shared measure and sight fold", () => {
  async function capture(argv: string[], json = false): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...a: unknown[]) => { out += a.join(" ") + "\n"; };
    console.error = (...a: unknown[]) => { err += a.join(" ") + "\n"; };
    try {
      const code = await runEncounter(parseArgs(argv), json, { LVTT_HOST_KEY: "gm" });
      return { code, out, err };
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  }
  const enc = "cli-it-measure";
  const verb = (name: string, from: string, to: string) => ["encounter", name, "--from", from, "--to", to, "--url", url, "--encounter", enc];

  beforeAll(async () => {
    const atk: Combatant = { ...mech("atk", "Atk"), base: { ...mech("atk", "Atk").base, size: 2 } };
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => resizeGrid(a, 12, 12) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, atk) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("def", "Def")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => addCombatant(a, mech("benched", "Benched")) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "atk", squareCell(1, 1)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => placeToken(a, "def", squareCell(6, 2)) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => setTerrain(a, squareCell(5, 2), customTerrainCell({ cover: "soft" })) });
    await runEncounterOnce({ url, token, encounterId: enc, build: (a) => setTerrain(a, squareCell(2, 8), customTerrainCell({ blocksSight: true })) });
  });

  test("unit to unit: the distance from the Size-2 unit's nearest edge, the counted cells, and the sight readout", async () => {
    const res = await capture(verb("measure", "atk", "def"));
    expect(res.code).toBe(EXIT.ok);
    expect(res.out).toBe("measure Atk → Def: 4 spaces · line of sight · soft cover\n  nearest 2,1 → 6,2; counted 3,1 4,1 5,2 6,2\n");
  });

  test("unit to cell, text and --json", async () => {
    expect((await capture(verb("measure", "Atk", "2,6"))).out).toStartWith("measure Atk → 2,6: 4 spaces · line of sight · no cover\n");
    const res = await capture(verb("measure", "Atk", "2,6"), true);
    expect(res.code).toBe(EXIT.ok);
    expect(JSON.parse(res.out)).toEqual({
      ok: true,
      from: { unit: "atk" },
      to: { cell: squareCell(2, 6) },
      distance: 4,
      // 1,2 and 2,2 both sit 4 from 2,6; the lower key pair wins the tie.
      nearest: ["1,2", "2,6"],
      counted: ["1,3", "1,4", "2,5", "2,6"],
      fromCells: ["1,1", "1,2", "2,1", "2,2"],
      toCells: ["2,6"],
      sight: { visible: true, cover: "none" },
    });
  });

  test("cell to cell across a sight-blocking cell, text and --json", async () => {
    const text = await capture(verb("measure", "0,8", "4,8"));
    expect(text.out).toBe("measure 0,8 → 4,8: 4 spaces · no line of sight\n  nearest 0,8 → 4,8; counted 1,8 2,8 3,8 4,8\n");
    const json = JSON.parse((await capture(verb("measure", "0,8", "4,8"), true)).out) as { distance: number; sight: unknown };
    expect([json.distance, json.sight]).toEqual([4, { visible: false, cover: "none" }]);
  });

  test("an unknown or unplaced unit fails at exit 1 with the reason", async () => {
    const unknown = await capture(verb("measure", "atk", "nobody"));
    expect([unknown.code, unknown.err]).toEqual([EXIT.failed, 'lvtt encounter: measure: no combatant matching "nobody"\n']);
    const unplaced = await capture(verb("measure", "benched", "0,0"));
    expect([unplaced.code, unplaced.err]).toEqual([EXIT.failed, "lvtt encounter: measure: Benched is not placed on the map (no pos)\n"]);
  });

  test("los reads the same fold and keeps its output", async () => {
    expect((await capture(verb("los", "atk", "def"))).out).toBe("los Atk → Def: visible (cover: soft)\n");
    expect(JSON.parse((await capture(verb("los", "atk", "def"), true)).out)).toEqual({ ok: true, from: "atk", to: "def", result: { visible: true, cover: "soft" } });
  });
});
