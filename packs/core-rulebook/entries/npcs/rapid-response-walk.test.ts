/**
 * Entry test — `npcf_rapid_response_ace` on a resolution's own walk (`npc-gaps` 2.12). A hostile's
 * activation that walks (Strafe: "Fly SPEED in any direction") moves it as surely as a drag does,
 * so the observed-move window runs on the walk too, through `refereeIntent`, when the walk provokes
 * reactions (`provokesReactions`, as the Overwatch checkpoint reads it); Charge's "ignoring
 * reactions" walk does not.
 *
 * Two REAL tier-1 Aces off the purchased v3 fixture: the watcher with Rapid Response, and a striker
 * with Strafe moved to the other side.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import {
  MOVE_CHECKPOINT_CONSUMERS,
  moveSpacesPromptId,
  REACTION_BOOST_STATUS,
  reactionPromptId,
  refereeIntent,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  type LoadedOverlay,
  type NpcClassBlock,
  type OverlayEntry,
  type RefereePlan,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const RR = "npcf_rapid_response_ace";
const STRAFE = "npcf_strafe_ace";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [RR]: loadEntry(RR), [STRAFE]: loadEntry(STRAFE) };

function ace(id: string, feature: string, pos: Cell): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;
  const r = spawnNpc({ combatantId: id, npcClass, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [feature] });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos };
}

/** The striker on the PC side, its turn open; the watcher Ace 5 spaces off. */
function arena(): EncounterState {
  const striker = ace("striker", STRAFE, squareCell(5, 0));
  const pcStriker: Combatant = { ...striker, base: { ...striker.base, allegiance: "pc" } };
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 30 };
  for (const c of [ace("ace", RR, squareCell(0, 0)), pcStriker]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = { ...s, activation: { ...s.activation, activeSide: "pc" } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "striker" })).state;
}

const strafe = (state: EncounterState, args: { choices?: Record<string, string>; overlay?: LoadedOverlay } = {}): RefereePlan => {
  const intent: RequestActivate = { type: "request_activate", actor: "striker", action: `${STRAFE}:0`, toward: squareCell(5, 20), ...(args.choices ? { choices: args.choices } : {}) };
  return refereeIntent(state, intent, { actorId: "gm", dice: scriptedDiceSource([1, 1, 1, 1]), overlay: args.overlay ?? OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
};

const OFFER = reactionPromptId(`${RR}#move#0`, "ace");

describe("npcf_rapid_response_ace — a hostile's Strafe walks in the Ace's line of sight", () => {
  test("OFFERED: the walk halts the whole activation on the Ace's offer, nothing committed", () => {
    const plan = strafe(arena());
    expect(plan.needsDecision).toMatchObject({ who: "ace", promptId: OFFER, title: "Rapid Response" });
    expect(plan.entries).toEqual([]);
  });

  test("Use: the Strafe commits, the Ace holds its Reaction Boost, and the plan asks its landing (the Ace's own request_move)", () => {
    const plan = strafe(arena(), { choices: { [OFFER]: "use" } });
    expect(plan.rejection).toBeUndefined();
    expect(plan.entries.length).toBeGreaterThan(0);
    expect(plan.finalState.combatants["striker"]!.pos).not.toEqual(squareCell(5, 0));
    expect(plan.finalState.combatants["ace"]!.statuses.map((s) => s.name)).toContain(REACTION_BOOST_STATUS);
    expect(plan.needsDecision).toMatchObject({ who: "ace", promptId: moveSpacesPromptId("ace"), answerKind: "cell", intent: { type: "request_move", combatantId: "ace" } });
  });

  test("NOT OFFERED: a walk that ignores reactions (the same Strafe without provokesReactions, as Charge is authored)", () => {
    const shipped = loadEntry(STRAFE);
    const quiet: OverlayEntry = JSON.parse(JSON.stringify(shipped).replace('"provokesReactions":true,', "").replace(',"provokesReactions":true', ""));
    expect(JSON.stringify(quiet)).not.toContain("provokesReactions");
    const plan = strafe(arena(), { overlay: { ...OVERLAY, [STRAFE]: quiet } });
    expect(plan.needsDecision).toBeUndefined();
  });
});
