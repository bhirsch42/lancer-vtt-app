/**
 * Entry test — `npcf_rapid_response_ace` / `_archer` / `_sentinel` (optional Reaction, 1/round).
 * RAW: "[rules text omitted]: You may Boost." (the
 * Sentinel's: "After the movement you may Boost.").
 *
 * Drives the real carrier: a REAL Ace spawned off the purchased v3 fixture with the optional
 * feature picked, and a hostile mech's `request_move` through `refereeMove` (the room's PLAY-mode
 * move path) with the production checkpoint consumers. The observed-move window
 * (`observedMove.ts`) halts the move on the Ace's offer, then on its Boost landing pick; the
 * answered re-submit commits the mover's move and the Ace's Boost together.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, customTerrainCell, emptyEncounter, sideOf, squareCell, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import {
  MOVE_CHECKPOINT_CONSUMERS,
  moveCheckpointPromptId,
  OVERWATCH_CHECKPOINT_ID,
  REACTION_BOOST_STATUS,
  moveSpacesPromptId,
  reactionPromptId,
  refereeMove,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereePlan,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ACE_ID = "npcf_rapid_response_ace";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));

/** A REAL tier-1 NPC of `classId` off the v3 fixture, with Rapid Response picked, at `pos`. */
function spawnReal(classId: string, featureId: string, args: { id: string; pos: Cell; pick?: boolean }): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId);
  if (!npcClass) throw new Error(`${classId} not in the v3 fixture`);
  const r = spawnNpc({ combatantId: args.id, npcClass, tier: 1, compendium: new Compendium([pack]), ...(args.pick === false ? {} : { optionalFeatureIds: [featureId] }) });
  if (!r.ok) throw new Error(`spawnNpc failed for ${classId}: ${r.error}`);
  return { ...r.value, pos: args.pos };
}

const ace = (pos: Cell = squareCell(0, 0)) => spawnReal("npcc_ace", ACE_ID, { id: "ace", pos });

/** A ranged weapon with no Threat tag (Threat 1 by default): what makes the PC an Overwatch watcher. */
const RIFLE: WeaponProfile = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };

/** A hostile (pc) mech, Speed 4. */
function mech(id: string, pos: Cell, opts: { allegiance?: "pc" | "npc"; weapons?: WeaponProfile[] } = {}): Combatant {
  const { allegiance = "pc", weapons = [] } = opts;
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { allegiance, maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A 20-radius square map with `cs` on it and `mover`'s turn open; `walls` block sight. */
function arena(args: { cs: Combatant[]; mover: string; walls?: Cell[] }): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of args.cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (const cell of args.walls ?? []) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell, terrain: customTerrainCell({ blocksSight: true }) })).state;
  // The mover's side is up (a fixture shortcut past the side alternation).
  s = { ...s, activation: { ...s.activation, activeSide: sideOf(s.combatants[args.mover]!) } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: args.mover })).state;
}

const overlayWith = (...ids: string[]): LoadedOverlay => ({ ...SEED_OVERLAY, ...Object.fromEntries(ids.map((id) => [id, loadEntry(id)])) });
const OVERLAY = overlayWith(ACE_ID);

/** The Ace's offer prompt: its pilot-vector clause (the only one it carries at `move`), index 0 after its statuses (none). */
const offerId = (carrier: string, entry: string, idx = 0) => reactionPromptId(`${entry}#move#${idx}`, carrier);

function move(state: EncounterState, args: { mover?: string; to: Cell; choices?: Record<string, string>; overlay?: LoadedOverlay }): RefereePlan {
  return refereeMove(
    state,
    { type: "request_move", combatantId: args.mover ?? "pc", to: args.to, ...(args.choices ? { choices: args.choices } : {}) },
    { actorId: "gm", dice: scriptedDiceSource([]), overlay: args.overlay ?? OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS },
  );
}

/** The Ace's offer prompt id, read off a real halt of a move to `to`. */
function aceOfferId(state: EncounterState, to: Cell = squareCell(5, 3)): string {
  const halted = move(state, { to });
  if (!halted.needsDecision) throw new Error("expected the Ace's offer");
  return halted.needsDecision.promptId;
}

describe("npcf_rapid_response_* — the entries", () => {
  test("Ace, Archer and Sentinel ship one identical observed-move clause: hostile + line of sight, then Boost (move_spaces at Speed, stops on engagement)", () => {
    const [a, b, c] = [ACE_ID, "npcf_rapid_response_archer", "npcf_rapid_response_sentinel"].map(loadEntry);
    expect(a!.effects).toEqual([
      {
        kind: "triggered",
        name: "Rapid Response",
        on: "move",
        optional: true,
        bystander: true,
        condition: {
          op: "and",
          preds: [
            { op: "hostile_to", who: "self", relativeTo: "target" },
            { op: "line_of_sight", who: "self", relativeTo: "target" },
          ],
        },
        effect: [{ op: "add_status", status: "Reaction Boost", target: "self", until: { kind: "this_turn" } }],
      },
    ]);
    expect(b!.effects).toEqual(a!.effects);
    expect(c!.effects).toEqual(a!.effects);
  });

  test("reachability: a real Ace, Archer and Sentinel picking Rapid Response carry it in npcFeatureEffectIds, and verifyEntryCarrier accepts it", () => {
    for (const [classId, id] of [
      ["npcc_ace", ACE_ID],
      ["npcc_archer", "npcf_rapid_response_archer"],
      ["npcc_sentinel", "npcf_rapid_response_sentinel"],
    ] as const) {
      const npc = spawnReal(classId, id, { id: "n", pos: squareCell(0, 0) });
      expect(npc.base.npcFeatureEffectIds).toContain(id);
      expect(verifyEntryCarrier({ state: arena({ cs: [npc], mover: "n" }), combatantId: "n", entryId: id })).toEqual({ ok: true, kind: "npc_feature" });
    }
  });
});

describe("npcf_rapid_response_ace — an enemy in line of sight moves, the Ace may Boost", () => {
  const start = () => arena({ cs: [ace(), mech("pc", squareCell(5, 0))], mover: "pc" });
  /** The PC's move to (5,3) committed with Rapid Response used: the Ace holds its Boost. */
  const acceptedBoost = () => {
    const state = start();
    return move(state, { to: squareCell(5, 3), choices: { [aceOfferId(state)]: "use" } }).finalState;
  };
  /** The Ace's Boost: its own `request_move`, the landing answered under `move_spaces:ace`. */
  const boost = (state: EncounterState, landing: string, more: Record<string, string> = {}) =>
    move(state, { mover: "ace", to: state.combatants["ace"]!.pos!, choices: { [moveSpacesPromptId("ace")]: landing, ...more } });

  test("OFFERED: a hostile mech's move halts on the Ace's offer, routed to the Ace, before anything commits", () => {
    const state = start();
    const halted = move(state, { to: squareCell(5, 3) });
    expect(halted.rejection).toBeUndefined();
    expect(halted.needsDecision).toMatchObject({ who: "ace", promptId: offerId("ace", ACE_ID), title: "Rapid Response", options: [{ id: "use" }, { id: "decline" }] });
    expect(halted.entries).toEqual([]);
    expect(halted.finalState.combatants["pc"]!.pos).toEqual(squareCell(5, 0));
  });

  test("ACCEPT: the mover's move commits, the Ace's reaction is spent, and the Ace is asked where its Boost lands (a cell pick echoing the Ace's own request_move)", () => {
    const state = start();
    const plan = move(state, { to: squareCell(5, 3), choices: { [aceOfferId(state)]: "use" } });
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants["pc"]!.pos).toEqual(squareCell(5, 3));
    expect(plan.finalState.activation.reactionSlot["ace"]).toBe(0);
    expect(plan.finalState.activation.reactionUses["ace"]?.[ACE_ID]).toBe(1);
    expect(plan.finalState.combatants["ace"]!.statuses.map((s) => s.name)).toContain(REACTION_BOOST_STATUS);
    expect(plan.needsDecision).toMatchObject({ who: "ace", promptId: moveSpacesPromptId("ace"), answerKind: "cell", intent: { type: "request_move", combatantId: "ace" } });
    const ids = plan.needsDecision!.options!.map((o) => o.id);
    expect(ids).toContain("0,0");
    expect(ids).toContain("0,3");
  });

  test("GOLDEN: the answered landing runs the Ace's Boost as its own move; the marker comes off and the PC's turn budget is untouched", () => {
    const after = acceptedBoost();
    const budget = (s: EncounterState) => (s.activation.turn.phase === "acting" ? s.activation.turn.budget.move : null);
    const plan = boost(after, "0,3");
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["ace"]!.pos).toEqual(squareCell(0, 3));
    expect(plan.finalState.combatants["ace"]!.statuses.map((s) => s.name)).not.toContain(REACTION_BOOST_STATUS);
    expect(plan.finalState.activation.turn.phase === "acting" && plan.finalState.activation.turn.actor).toBe("pc");
    expect(budget(plan.finalState)).toBe(budget(after));
  });

  test("staying put spends the marker without moving", () => {
    const plan = boost(acceptedBoost(), "0,0");
    expect(plan.finalState.combatants["ace"]!.pos).toEqual(squareCell(0, 0));
    expect(plan.finalState.combatants["ace"]!.statuses.map((s) => s.name)).not.toContain(REACTION_BOOST_STATUS);
  });

  test("the Boost provokes reactions: a PC whose Threat covers the Ace's start is offered Overwatch, with the Ace as the mover, before the Ace moves", () => {
    // The PC ends its move adjacent to the Ace, inside its rifle's default Threat 1.
    const state = arena({ cs: [ace(), mech("pc", squareCell(5, 0), { weapons: [RIFLE] })], mover: "pc" });
    const offer = aceOfferId(state, squareCell(1, 0));
    const after = move(state, { to: squareCell(1, 0), choices: { [offer]: "use" } }).finalState;
    const halted = boost(after, "0,4");
    expect(halted.needsDecision).toMatchObject({ who: "pc", promptId: moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "pc"), intent: { type: "request_move", combatantId: "ace" } });
    expect(halted.finalState.combatants["ace"]!.pos).toEqual(squareCell(0, 0));
    // Declined, the Boost goes ahead.
    const done = boost(after, "0,4", { [moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "pc")]: "decline" });
    expect(done.finalState.combatants["ace"]!.pos).toEqual(squareCell(0, 4));
  });

  test("DECLINE: the move commits, the Ace stays and keeps its reaction", () => {
    const state = start();
    const plan = move(state, { to: squareCell(5, 3), choices: { [aceOfferId(state)]: "decline" } });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["pc"]!.pos).toEqual(squareCell(5, 3));
    expect(plan.finalState.combatants["ace"]!.pos).toEqual(squareCell(0, 0));
    expect(plan.finalState.activation.reactionSlot["ace"]).toBeUndefined();
  });

  test("1/round: once used, a second move this round is not offered", () => {
    const state = start();
    const used = boost(move(state, { to: squareCell(5, 3), choices: { [aceOfferId(state)]: "use" } }).finalState, "0,3").finalState;
    const again = move(used, { to: squareCell(6, 3) });
    expect(again.needsDecision).toBeUndefined();
    expect(again.finalState.combatants["pc"]!.pos).toEqual(squareCell(6, 3));
  });

  test("NOT OFFERED: the mover is out of line of sight for its whole route", () => {
    const walls = Array.from({ length: 21 }, (_, i) => squareCell(2, i - 10));
    const state = arena({ cs: [ace(), mech("pc", squareCell(5, 0))], mover: "pc", walls });
    const plan = move(state, { to: squareCell(5, 3) });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["pc"]!.pos).toEqual(squareCell(5, 3));
  });

  test("OFFERED: the mover starts out of sight and walks into it (the route, not only the start, counts)", () => {
    const walls = Array.from({ length: 12 }, (_, i) => squareCell(2, i - 10));
    const state = arena({ cs: [ace(), mech("pc", squareCell(5, 0))], mover: "pc", walls });
    expect(move(state, { to: squareCell(5, 4) }).needsDecision?.promptId).toBe(offerId("ace", ACE_ID));
  });

  test("NOT OFFERED: the mover is an ally of the Ace", () => {
    const state = arena({ cs: [ace(), mech("ally", squareCell(5, 0), { allegiance: "npc" })], mover: "ally" });
    const plan = move(state, { mover: "ally", to: squareCell(5, 3) });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["ally"]!.pos).toEqual(squareCell(5, 3));
  });

  test("NOT OFFERED: the Ace's own move never fires its own Rapid Response", () => {
    const state = arena({ cs: [ace(), mech("pc", squareCell(5, 0))], mover: "ace" });
    const plan = move(state, { mover: "ace", to: squareCell(0, 2) });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["ace"]!.pos).toEqual(squareCell(0, 2));
  });

  test("control: an Ace that did not pick Rapid Response, or the entry absent from the overlay, is never offered", () => {
    const unpicked = arena({ cs: [spawnReal("npcc_ace", ACE_ID, { id: "ace", pos: squareCell(0, 0), pick: false }), mech("pc", squareCell(5, 0))], mover: "pc" });
    expect(move(unpicked, { to: squareCell(5, 3) }).needsDecision).toBeUndefined();
    expect(move(start(), { to: squareCell(5, 3), overlay: SEED_OVERLAY }).needsDecision).toBeUndefined();
  });
});
