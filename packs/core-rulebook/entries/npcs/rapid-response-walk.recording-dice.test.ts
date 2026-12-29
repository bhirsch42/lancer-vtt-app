/**
 * A resolution's own walk runs its hazards (move trigger, dangerous terrain, mines) BEFORE the
 * observed-move window, and that window can halt (Rapid Response's offer). A halt-and-replay only
 * reproduces if every die drawn before the halt was recorded (`decisions/0164` Decision 1), so the
 * hazards must draw off the intent's recording source, not the raw `ctx.dice`.
 *
 * The case: a PC-side Ace Strafes onto dangerous ground in a hostile Ace's sight. The terrain's
 * ENGINEERING save is drawn, then Rapid Response halts the whole activation. The answer re-runs it
 * with the echoed `recordedDice` and a fresh source that would roll differently; the save must come
 * out as it did the first time (`event-engine-baseline` 1.1).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, customTerrainCell, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import {
  MOVE_CHECKPOINT_CONSUMERS,
  reactionPromptId,
  refereeIntent,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  type DiceSource,
  type LoadedOverlay,
  type NpcClassBlock,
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
const OFFER = reactionPromptId(`${RR}#move#0`, "ace");

function ace(id: string, feature: string, pos: Cell): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;
  const r = spawnNpc({ combatantId: id, npcClass, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [feature] });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos };
}

/** `rapid-response-walk.test.ts`'s arena, with every cell the Strafe can end on made dangerous and the round at 1 (the terrain's once-per-round cap is unspent only when `round !== 0`). */
function arena(): EncounterState {
  const striker = ace("striker", STRAFE, squareCell(5, 0));
  const pcStriker: Combatant = { ...striker, base: { ...striker.base, allegiance: "pc" } };
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 30 };
  for (const c of [ace("ace", RR, squareCell(0, 0)), pcStriker]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (let y = 1; y <= 20; y++) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(5, y), terrain: customTerrainCell({ dangerous: true }) })).state;
  s = { ...s, activation: { ...s.activation, activeSide: "pc", round: 1 } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "striker" })).state;
}

function strafe(state: EncounterState, dice: DiceSource, extra: { choices?: Record<string, string>; recordedDice?: number[] } = {}): RefereePlan {
  const intent: RequestActivate = { type: "request_activate", actor: "striker", action: `${STRAFE}:0`, toward: squareCell(5, 20), ...extra };
  return refereeIntent(state, intent, { actorId: "gm", dice, overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
}

/** The ENGINEERING save the dangerous-terrain followup rolled, read off the plan's applied steps. */
function hazardSaveD20(plan: RefereePlan): number | undefined {
  for (const e of plan.entries) {
    const c = e.command as { steps?: { op: string; against?: string; d20?: number }[] };
    const save = c.steps?.find((s) => s.op === "save" && s.against === "engineering");
    if (save?.d20 !== undefined) return save.d20;
  }
  return undefined;
}

describe("a resolution's walk: hazards drawn before the observed-move halt replay on the answer", () => {
  // 18 passes the save, 1 fails it, so the two outcomes differ in the applied steps, not only in the die.
  const FIRST = 18;
  const FRESH = 1;

  test("the halt echoes the terrain save's die drawn before it", () => {
    const halted = strafe(arena(), scriptedDiceSource([FIRST]));
    expect(halted.needsDecision).toMatchObject({ who: "ace", promptId: OFFER });
    expect((halted.needsDecision!.intent as RequestActivate).recordedDice).toEqual([FIRST]);
  });

  test("the answered re-run replays the recorded save rather than drawing fresh", () => {
    const answered = strafe(arena(), scriptedDiceSource([FRESH, FRESH, FRESH, FRESH]), { choices: { [OFFER]: "decline" }, recordedDice: [FIRST] });
    expect(answered.rejection).toBeUndefined();
    expect(hazardSaveD20(answered)).toBe(FIRST);
  });

  test("control: with no recorded dice, the same answered Strafe draws the save fresh", () => {
    const plan = strafe(arena(), scriptedDiceSource([FRESH, FRESH, FRESH, FRESH]), { choices: { [OFFER]: "decline" } });
    expect(hazardSaveD20(plan)).toBe(FRESH);
  });
});
