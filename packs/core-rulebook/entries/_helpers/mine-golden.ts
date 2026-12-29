/**
 * The mine entry goldens' shared drive (`ll1-features` 5.2): on the deployer's turn, deploy a mine
 * through its entry's real activation and walk away; end that turn (the real arm sweep); then, on
 * the mover's turn, walk it in with `refereeMove`, so the detonation is the proximity trigger the
 * table fires (`moveFollowups.ts`'s `triggerMinesInto`) with the mine's clauses read off the overlay.
 */
import { applyEncounter, type Cell, type EncounterState, type SpawnObjectStep } from "@lancer-vtt/domain";
import { diceInputSource, isResolutionBroadcastRider, refereeCommand, refereeMove, resolveActivate, scriptedDiceSource, type LoadedOverlay, type RefereePlan } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { resolvedOrThrow } from "./test-helpers";

function run(state: EncounterState, command: Parameters<typeof refereeCommand>[1], overlay: LoadedOverlay): EncounterState {
  const plan = refereeCommand(state, command, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
  if (plan.rejection !== undefined) throw new Error(plan.rejection.message);
  return plan.finalState;
}

/**
 * On `actor`'s turn: activate `action` (the entry's mine row) at `site`, walk to `away`, and end the
 * turn, which arms the mine. Returns the state between turns and the mine's id.
 */
export function deployArmedMine(args: { state: EncounterState; actor: string; action: string; site: Cell; away: Cell; overlay: LoadedOverlay }): { state: EncounterState; mineId: string } {
  const { actor, action, site, away, overlay } = args;
  let state = run(args.state, { type: "activate_unit", actorId: "gm", combatantId: actor }, overlay);
  const r = resolvedOrThrow(resolveActivate({ state, intent: { type: "request_activate", actor, action, sites: [site] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
  const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
  if (spawned.length !== 1) throw new Error(`expected one mine, got ${spawned.length}`);
  state = unwrap(applyEncounter(state, r.command)).state;
  state = walkInto({ state, mover: actor, to: away, overlay, dice: [] }).finalState;
  state = run(state, { type: "end_turn", actorId: "gm", combatantId: actor }, overlay);
  return { state, mineId: spawned[0]!.combatant.id };
}

/**
 * Walk the active `mover` to `to` (along `path` when given) with `request_move`, running the post-move
 * chain (the mine trigger) on `dice`. `choices` answers the move's prompts, as a re-submitted intent does.
 */
export function walkInto(args: { state: EncounterState; mover: string; to: Cell; path?: Cell[]; overlay: LoadedOverlay; dice: number[]; choices?: Record<string, string> }): RefereePlan {
  const { state, mover, to, path, overlay, dice, choices } = args;
  return refereeMove(state, { type: "request_move", combatantId: mover, to, ...(path ? { path } : {}), ...(choices ? { choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });
}

/** `mover` takes its turn and walks to `to` (see {@link walkInto}). */
export function turnAndWalk(args: { state: EncounterState; mover: string; to: Cell; path?: Cell[]; overlay: LoadedOverlay; dice: number[]; choices?: Record<string, string> }): RefereePlan {
  const { mover, overlay } = args;
  return walkInto({ ...args, state: run(args.state, { type: "activate_unit", actorId: "gm", combatantId: mover }, overlay) });
}

/** Every resolution warning a plan's broadcasts carry. */
export function planWarnings(plan: RefereePlan): string[] {
  return plan.entries.map((e) => e.broadcastRider).filter(isResolutionBroadcastRider).flatMap((r) => r.resolution.warnings ?? []);
}
