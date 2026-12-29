/**
 * **CHARACTERIZATION — the one move chain** (`event-engine-lifecycle` 1.1, 5.4). Every entry point
 * that moves a token runs `./movement.ts`'s `runMovement`: `moved`'s rules (the recompute with the
 * move's `from`, terrain, mines, field entry, bulldoze, Trample, then the mover's own `move` family)
 * and, for a move that ends a movement, `movement_ended` (the `movement` duration, then the watchers'
 * window). A teleport and a placement run only the recompute (no hazards, the accepted gap).
 *
 * The entry points: `request_move` (`refereeMove`), the GM's forced move, the reaction move (an
 * off-turn Reaction Boost), raw `move_token` (`refereeCommand`), a resolution's walk
 * (`refereeIntent`, `Resolved.movePath`), `teleport_token` and `place_token`. Raw `move_token`'s
 * watchers' window is non-interactive, so an unanswered offer declines.
 *
 * **Until 5.4 each ran its own copy**, and 1.1 pinned the drift: `move_token` fired no move family
 * (BC-062); a walk recomputed without `from`, so it ended a grapple instead of dragging (BC-063),
 * and ran no `movement` expiry and no bulldoze (BC-064); the reaction move ran no bulldoze, no
 * Trample and no watchers' window (BC-065). Until 5.2 the move family fired before the move
 * (BC-060).
 *
 * One arena, run through each entry point, records the plan's entry labels. Each followup is made to
 * land an entry: a probe resource for the move family, the observed-move window and Trample; an
 * Engaged recompute against a hostile at the destination; dangerous ground there; a mine beside the
 * path; a `{kind:"movement"}` status; and, in its own variant, a Terraforming rig. The drag (the
 * recompute's `from`) is pinned separately below. Drone-field entry is not exercised.
 *
 * Red witness (2026-10-11, at 1.1): adding the move fire to `driveMoveToken` turned the `move_token`
 * rows red. At 5.4: gating `move_family` off for `by: "move_token"` turns every table red.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  customTerrainCell,
  emptyEncounter,
  movePathThrough,
  squareCell,
  TERRAFORMING_STATUS,
  TRAMPLING_STATUS,
  worldFor,
  type Cell,
  type Combatant,
  type EncounterCommand,
  type EncounterState,
  type ResolvedStep,
} from "@lancer-vtt/domain";
import { unwrap, type EncounterIntent, type RequestActivate, type RequestMove } from "@lancer-vtt/shared";
import type { DiceSource } from "../../dice";
import { SEED_OVERLAY, moveSpacesPromptId, type LoadedOverlay, type OverlayEntry } from "../effects";
import { spawnMine } from "../spawn/mine";
import { GRAPPLED_STATUS } from "../grapple";
import { REACTION_BOOST_STATUS } from "../observedMove";
import { trampledCharacterIds } from "../trample";
import { refereeCommand } from "./refereeCommand";
import { refereeIntent } from "./refereeIntent";
import { refereeForcedMove, refereeMove } from "./refereeMove";
import type { RefereePlan } from "./types";

const GM = "gm";
/** A cell relative to the arena's middle, so every coordinate below stays on the map. */
const at = (x: number, y: number): Cell => squareCell(x + 6, y + 6);
const START = at(0, 0);
/** The destination: dangerous ground, beside the hostile `E`. */
const DEST = at(2, 0);
/** The straight route, through the ally a Trampling rig crosses. The walk and the forced move take it on their own; the others are handed it. */
const PATH = [START, at(1, 0), DEST];

/** A probe clause: when it fires, it marks `probe:<name>` on its carrier. */
function probe(name: string, clause: Record<string, unknown>): OverlayEntry {
  return { id: `probe_${name}`, effects: [{ kind: "triggered", ...clause, effect: [{ op: "add_resource", key: `probe:${name}`, delta: 1, target: "self" }] } as OverlayEntry["effects"][number]] };
}

const MOVE = probe("move", { on: "move" });
const TRAMPLE = probe("trample", { on: "trample" });
const WATCH = probe("watch", { on: "move", optional: true, bystander: true, name: "Probe Watch" });
/** A walk two spaces toward the action's target that provokes reactions (Impale's shape). */
const WALK: OverlayEntry = { id: "probe_walk", effects: [{ kind: "action", activation: "quick", effect: [{ op: "move_self_toward_target", dist: 2, toward: "target", provokesReactions: true }] }] };
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [MOVE.id]: MOVE, [TRAMPLE.id]: TRAMPLE, [WATCH.id]: WATCH, [WALK.id]: WALK };

const MOVEMENT_STATUS = "Probe Movement";

type Rig = "none" | "terraforming" | "trampling";

function mech(id: string, pos: Cell, opts: { base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"] } = {}): Combatant {
  const { base = {}, statuses = [] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "pc", weapons: [], ...base },
    current: { hp: 30, heat: 0, structure: 4, stress: 4 },
    statuses,
  };
}

/**
 * `M` moves from (0,0) to (2,0). `E`, hostile, stands at (3,0), so `M` ends Engaged. (2,0) is
 * dangerous. A mine at (2,-1) is beside the path but not the start. `W` watches every move.
 * `X` is the acting unit when `M` reacts off-turn. With a Trampling rig, the ally `T` stands on
 * the path at (1,0).
 */
function arena(args: { rig: Rig; actor: "M" | "X"; reactionBoost?: true }): EncounterState {
  const { rig, actor, reactionBoost } = args;
  const statuses: Combatant["statuses"] = [{ name: MOVEMENT_STATUS, expiry: { kind: "movement" } }];
  if (rig === "terraforming") statuses.push({ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } });
  if (rig === "trampling") statuses.push({ name: TRAMPLING_STATUS, expiry: { kind: "until_removed" } });
  if (reactionBoost) statuses.push({ name: REACTION_BOOST_STATUS, expiry: { kind: "until_removed" } });
  const mover = mech("M", START, { base: { teleport: { range: 6 }, pilotEffectIds: [MOVE.id, TRAMPLE.id], equippedSystems: [{ id: WALK.id, instanceId: `system:${WALK.id}`, name: WALK.id }] }, statuses });
  const mine = { ...unwrap(spawnMine({ combatantId: "mine", name: "Mine", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 })), pos: at(2, -1) };
  const cs: Combatant[] = [mover, mech("E", at(3, 0), { base: { allegiance: "npc" } }), mech("W", at(0, 4), { base: { pilotEffectIds: [WATCH.id] } }), mech("X", at(6, 6)), mine];
  if (rig === "trampling") cs.push(mech("T", at(1, 0)));
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = { ...s, mapRadius: 12 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: DEST, terrain: customTerrainCell({ dangerous: true }) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: actor })).state;
}

/** Every die shows its top face: every check and save passes, so no order hangs on a roll. */
const TOP_FACE: DiceSource = { roll: (sides) => sides };

function stepsOf(c: EncounterCommand): ResolvedStep[] {
  return c.type === "apply_resolved" ? c.steps : [];
}

/** One command's label: its probe marks, else its resolution kind, else its type. A batch joins its commands' labels with `+`. */
function label(c: EncounterCommand): string {
  if (c.type === "batch") return c.commands.map(label).join("+");
  const probes = stepsOf(c).flatMap((s) => (s.op === "resource_delta" && s.key.startsWith("probe:") ? [s.key] : []));
  if (probes.length > 0) return probes.join("+");
  if (c.type === "apply_resolved") return c.kind ?? "apply_resolved";
  return c.type;
}

function labels(plan: RefereePlan): string[] {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.entries.map((e) => label(e.command));
}

const ctx = { actorId: GM, dice: TOP_FACE, overlay: OVERLAY, checkpointConsumers: [] };

/** Re-submit `intent`'s halts, taking each observed-move offer ("use") and otherwise the first option, until the plan resolves. */
function answered<I extends EncounterIntent>(run: (intent: I) => RefereePlan, intent: I): RefereePlan {
  let current = intent;
  for (let i = 0; i < 6; i++) {
    const plan = run(current);
    const nd = plan.needsDecision;
    if (nd === undefined) return plan;
    const pick = nd.options.find((o) => o.id === "use") ?? nd.options[0]!;
    const echo = nd.intent as I;
    const prior = "choices" in echo ? (echo.choices ?? {}) : {};
    current = { ...echo, choices: { ...prior, [nd.promptId]: pick.id } };
  }
  throw new Error("never resolved");
}

const ENTRY_POINTS: Record<string, (rig: Rig) => RefereePlan> = {
  request_move: (rig) => {
    const state = arena({ rig, actor: "M" });
    return answered((intent: RequestMove) => refereeMove(state, intent, ctx), { type: "request_move", combatantId: "M", to: DEST, path: PATH });
  },
  gm_forced_move: (rig) => {
    const state = arena({ rig, actor: "M" });
    return answered((intent: RequestMove) => refereeForcedMove(state, intent, ctx), { type: "request_move", combatantId: "M", to: DEST });
  },
  reaction_move: (rig) => {
    const state = arena({ rig, actor: "X", reactionBoost: true });
    const intent: RequestMove = { type: "request_move", combatantId: "M", to: DEST, choices: { [moveSpacesPromptId("M")]: worldFor(state).key(DEST) } };
    return answered((i: RequestMove) => refereeMove(state, i, ctx), intent);
  },
  move_token: (rig) => refereeCommand(arena({ rig, actor: "M" }), { type: "move_token", actorId: GM, combatantId: "M", to: DEST, path: PATH }, ctx),
  resolution_walk: (rig) => {
    const state = arena({ rig, actor: "M" });
    return answered((intent: RequestActivate) => refereeIntent(state, intent, ctx), { type: "request_activate", actor: "M", action: `${WALK.id}:0`, target: "E" });
  },
  teleport_token: (rig) => refereeCommand(arena({ rig, actor: "M" }), { type: "teleport_token", actorId: GM, combatantId: "M", to: DEST }, ctx),
  place_token: (rig) => refereeCommand(arena({ rig, actor: "M" }), { type: "place_token", actorId: GM, combatantId: "M", to: DEST }, ctx),
};

const run = (rig: Rig) => Object.fromEntries(Object.entries(ENTRY_POINTS).map(([name, drive]) => [name, labels(drive(rig))]));

/** The entries every entry point but teleport and place shares after its move: recompute, terrain, mine. */
const HAZARDS = ["spatial_engagement", "dangerous_terrain", "mine_detonation+remove_combatant"];

describe("CHARACTERIZATION: each move entry point's followups, in order", () => {
  test("the arena: every entry point lands the mover on the destination", () => {
    for (const [name, drive] of Object.entries(ENTRY_POINTS)) {
      expect({ name, pos: drive("none").finalState.combatants["M"]!.pos }).toEqual({ name, pos: DEST });
    }
  });

  /**
   * The one chain (5.4): the primary entry, the hazards, the rig's sweep, the mover's move clauses,
   * the movement's end, then the watchers. Raw `move_token`'s window is non-interactive, so its
   * watcher's unanswered offer declines and lands nothing.
   */
  const oneChain = (sweep: string[]) => ({
    request_move: ["move_token", ...HAZARDS, ...sweep, "probe:move", "status_expiry", "probe:watch+spend_reaction"],
    gm_forced_move: ["walk_token", ...HAZARDS, ...sweep, "probe:move", "status_expiry", "probe:watch+spend_reaction"],
    reaction_move: ["move_reaction", ...HAZARDS, ...sweep, "probe:move", "status_expiry", "probe:watch+spend_reaction"],
    move_token: ["move_token", ...HAZARDS, ...sweep, "probe:move", "status_expiry"],
    resolution_walk: ["action+spend_action", ...HAZARDS, ...sweep, "probe:move", "status_expiry", "probe:watch+spend_reaction"],
    teleport_token: ["teleport_token", "spatial_engagement"],
    place_token: ["place_token", "spatial_engagement"],
  });

  test("no rig: every walking entry point runs the same chain", () => {
    expect(run("none")).toEqual(oneChain([]));
  });

  test("a Terraforming rig: every walking entry point bulldozes", () => {
    expect(run("terraforming")).toEqual(oneChain(["apply_terrain_map"]));
  });

  test("a Trampling rig crossing an ally: every walking entry point tramples", () => {
    // The reaction move's own route crosses the ally too.
    const reacting = arena({ rig: "trampling", actor: "X", reactionBoost: true });
    expect(trampledCharacterIds({ state: reacting, moverId: "M", path: movePathThrough(reacting, reacting.combatants["M"]!, { via: [], to: DEST }) ?? [] })).toEqual(["T"]);
    expect(run("trampling")).toEqual(oneChain(["probe:trample", "trample_sweep_mark"]));
  });
});

/**
 * `M`, Size 2 at (0,0), grapples `G`, Size 1 at (2,0), and moves two spaces west toward `E` at
 * (-6,0). Only a recompute handed the move's `from` can drag `G` along; without it the grapple
 * ends on broken adjacency.
 */
function grappleArena(): EncounterState {
  const grappled = (id: string, partner: string): Combatant["statuses"] => [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner }];
  const mover = mech("M", START, { base: { size: 2, teleport: { range: 6 }, equippedSystems: [{ id: WALK.id, instanceId: `system:${WALK.id}`, name: WALK.id }] }, statuses: grappled("M", "G") });
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = { ...s, mapRadius: 12 };
  for (const c of [mover, mech("G", at(2, 0), { statuses: grappled("G", "M") }), mech("E", at(-6, 0), { base: { allegiance: "npc" } })]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "M" })).state;
}

const WEST = at(-2, 0);

describe("CHARACTERIZATION: the recompute's `from` (the grapple drag)", () => {
  test("a move, the raw command and a walk drag the grappled; a teleport ends the grapple instead", () => {
    const state = grappleArena();
    const drives: Record<string, () => RefereePlan> = {
      request_move: () => refereeMove(state, { type: "request_move", combatantId: "M", to: WEST }, ctx),
      move_token: () => refereeCommand(state, { type: "move_token", actorId: GM, combatantId: "M", to: WEST }, ctx),
      resolution_walk: () => refereeIntent(state, { type: "request_activate", actor: "M", action: `${WALK.id}:0`, target: "E" }, ctx),
      teleport_token: () => refereeCommand(state, { type: "teleport_token", actorId: GM, combatantId: "M", to: WEST }, ctx),
    };
    const table = Object.fromEntries(
      Object.entries(drives).map(([name, drive]) => {
        const plan = drive();
        expect({ name, at: plan.finalState.combatants["M"]!.pos }).toEqual({ name, at: WEST });
        return [name, { labels: labels(plan), grappled: plan.finalState.combatants["G"]!.pos }];
      }),
    );
    expect(table).toEqual({
      request_move: { labels: ["move_token", "spatial_drag", "spatial_grapple-dominance-sync"], grappled: at(0, 0) },
      move_token: { labels: ["move_token", "spatial_drag", "spatial_grapple-dominance-sync"], grappled: at(0, 0) },
      resolution_walk: { labels: ["action+spend_action", "spatial_drag", "spatial_grapple-dominance-sync"], grappled: at(0, 0) },
      teleport_token: { labels: ["teleport_token", "spatial_grapple"], grappled: at(2, 0) },
    });
  });
});
