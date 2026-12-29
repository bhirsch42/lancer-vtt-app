/**
 * Entry test — `ms_tear_firmament` (Wandering Nightmare, Long Rim, Lich LL1), Full Tech: "You
 * generate a Blast 2 zone of distorted timeflow within SENSORS and line of sight that affects all
 * characters other than you. Characters within the affected area cannot take reactions, and if they
 * start their turn within it, they must succeed on a Systems save or take 2 Heat and become Slowed
 * until the end of their next turn. This effect lasts until this action is taken again or the scene
 * ends."
 *
 * Nyx (the caster, save target 10) opens the zone at (5,0) on her turn through `refereeIntent`.
 * Ward is her ally inside it, Ronin a hostile inside it. Overwatch is read through the real move
 * checkpoint (`refereeMove`), the turn-start save through the real `activate_unit` chain
 * (`refereeCommand`).
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Cell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import {
  checkReactionStatusLegality,
  areaCleanupSteps,
  MOVE_CHECKPOINT_CONSUMERS,
  moveCheckpointPromptId,
  OVERWATCH_CHECKPOINT_ID,
  refereeCommand,
  refereeIntent,
  refereeMove,
  scriptedDiceSource,
  SEED_OVERLAY,
  type GenericResolutionIntent,
  type LoadedOverlay,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_tear_firmament";
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const SYSTEM = [{ id: ENTITY_ID, instanceId: "system:0", name: "Wandering Nightmare" }];
const LANCE: WeaponProfile = {
  id: "mw_test_lance", name: "Lance", mount: "Main", type: "Melee",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 3 }],
};
const SITE = squareCell(5, 0);

/** Nyx at (4,1) inside the zone, Ward (ally) at (6,0) inside, Ronin (hostile, 20 heat) at (5,2) inside, Outsider (ally) at (5,7) and Drifter (hostile) at (12,6) outside. */
function field(opts: { system?: boolean } = {}): EncounterState {
  return arena(
    combatant("Nyx", { weapons: [LANCE], ...(opts.system === false ? {} : { equippedSystems: SYSTEM }), pos: squareCell(4, 1) }),
    combatant("Ward", { weapons: [LANCE], pos: squareCell(6, 0) }),
    combatant("Ronin", { allegiance: "npc", kind: "mech", maxHeat: 20, pos: squareCell(5, 2) }),
    combatant("Outsider", { weapons: [LANCE], pos: squareCell(5, 7) }),
    combatant("Drifter", { allegiance: "npc", kind: "mech", pos: squareCell(12, 6) }),
  );
}

const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY };
const command = (state: EncounterState, cmd: Parameters<typeof refereeCommand>[1], dice: number[] = []): EncounterState => {
  const plan = refereeCommand(state, cmd, { ...ctx, dice: scriptedDiceSource(dice) });
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
};

/** Nyx takes the action at `site` (on her own turn, already open). */
function cast(state: EncounterState, site: Cell = SITE) {
  const intent: RequestActivate = { type: "request_activate", actor: "Nyx", action: ENTITY_ID, site };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
}

function opened(state = command(field(), { type: "activate_unit", actorId: "gm", combatantId: "Nyx" })): EncounterState {
  const plan = cast(state);
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
}

/** Nyx ends her turn and `id` starts its own, the turn-start save drawing `dice`. */
const turnOf = (state: EncounterState, id: string, dice: number[]) =>
  command(command(state, { type: "end_turn", actorId: "gm", combatantId: "Nyx" }), { type: "activate_unit", actorId: "gm", combatantId: id }, dice);

const areas = (state: EncounterState) => Object.values(state.areaEffects ?? {});
const heat = (state: EncounterState, id: string) => state.combatants[id]!.current.heat ?? 0;
const slowed = (state: EncounterState, id: string) => state.combatants[id]!.statuses.find((s) => s.name === "Slowed");

describe("ms_tear_firmament — the zone", () => {
  test("the action opens one Blast 2 no-reactions zone at the picked site, sourced by Nyx, for the scene", () => {
    expect(areas(opened())).toEqual([expect.objectContaining({ origin: SITE, size: 2, grants: "no_reactions", source: "Nyx", entry: ENTITY_ID, expiry: { kind: "scene" } })]);
  });

  test("an ally inside can't take reactions; the caster inside and an ally outside can", () => {
    const state = opened();
    expect(checkReactionStatusLegality(state, "Ward").ok).toBe(false);
    expect(checkReactionStatusLegality(state, "Ronin").ok).toBe(false);
    expect(checkReactionStatusLegality(state, "Nyx").ok).toBe(true);
    expect(checkReactionStatusLegality(state, "Outsider").ok).toBe(true);
  });

  test("through the move checkpoint: Ronin's move offers Overwatch to Nyx, never to Ward beside it", () => {
    const state = turnOf(opened(), "Ronin", [15]);
    const plan = refereeMove(state, { type: "request_move", combatantId: "Ronin", to: squareCell(5, 3) }, { actorId: "authority", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
    expect(plan.needsDecision?.promptId).toBe(moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "Nyx"));
    const answered = refereeMove(
      state,
      { type: "request_move", combatantId: "Ronin", to: squareCell(5, 3), choices: { [moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "Nyx")]: "decline" } },
      { actorId: "authority", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS },
    );
    expect(answered.needsDecision).toBeUndefined();
    expect(answered.rejection).toBeUndefined();
  });

  test("retaking the action moves the zone", () => {
    const state = opened();
    const plan = cast(state, squareCell(12, 0));
    if (plan.rejection) throw new Error(plan.rejection.message);
    expect(areas(plan.finalState).map((a) => a.origin)).toEqual([squareCell(12, 0)]);
  });

  test("the scene's end clears it", () => {
    expect(areaCleanupSteps(opened(), { kind: "scene_end" })).toEqual([expect.objectContaining({ op: "area_remove" })]);
  });
});

describe("ms_tear_firmament — the turn-start save", () => {
  test("Ronin starts its turn inside and fails its Systems save (5 vs 10): 2 Heat and Slowed until the end of its next turn", () => {
    const state = opened();
    const after = turnOf(state, "Ronin", [5]);
    expect(heat(after, "Ronin") - heat(state, "Ronin")).toBe(2);
    expect(slowed(after, "Ronin")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
  });

  test("a passed save (15) takes nothing", () => {
    const state = opened();
    const after = turnOf(state, "Ronin", [15]);
    expect(heat(after, "Ronin")).toBe(heat(state, "Ronin"));
    expect(slowed(after, "Ronin")).toBeUndefined();
  });

  test("a character starting its turn outside the zone makes no save", () => {
    // No dice scripted: a save would throw.
    const after = turnOf(opened(), "Drifter", []);
    expect(slowed(after, "Drifter")).toBeUndefined();
  });

  test("the caster starting her turn inside her own zone makes no save", () => {
    // A fresh round's board with Nyx's zone already standing; no dice scripted, so a save would throw.
    const zoned = { ...field(), areaEffects: opened().areaEffects };
    const after = command(zoned, { type: "activate_unit", actorId: "gm", combatantId: "Nyx" });
    expect(heat(after, "Nyx")).toBe(0);
    expect(slowed(after, "Nyx")).toBeUndefined();
  });
});

describe("ms_tear_firmament — the wrong carrier", () => {
  test("a mech without the system can't take the action", () => {
    const state = command(field({ system: false }), { type: "activate_unit", actorId: "gm", combatantId: "Nyx" });
    expect(cast(state).rejection?.message).toContain(ENTITY_ID);
    expect(areas(cast(state).finalState)).toEqual([]);
  });
});
