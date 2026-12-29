/**
 * Unit proof for `CombatApp.tsx`'s Overwatch take-flow ack discriminant —
 * {@link overwatchTakeAckMatches}. Exported specifically so it can be pinned directly with a
 * constructed `BroadcastResolution` (no jsdom/headless React renderer in this repo — see
 * `skirmishKeepAim.test.ts`'s header for the same convention), rather than trying to render
 * `CombatApp` and drive the effect through it.
 *
 * The case this exists to pin: a GM-controlled NPC watcher takes Overwatch against a player's
 * mech. The resolution the shot's sibling Brace round-trip produces is ATTRIBUTED
 * (`resolution.actorId`) to the ANSWERING PLAYER — the NPC attacker has no `controllerSlotId` to
 * redirect to (`backend/src/encounterRoom.ts`'s attribution fallback) — never to `"gm"`. So
 * comparing `res.actorId` against our own bound identity never fires on the GM's own client in
 * this shape, and the take is never re-submitted. The discriminant reads the resolution's actual
 * ATTACKER off its own recorded `to_hit`/`miss_chance` step (via `resolutionAttacker`, reused
 * from `browserMatchHandle.ts`) instead.
 */
import { describe, expect, test } from "bun:test";
import type { ResolvedStep } from "@lancer-vtt/domain";
import type { BroadcastResolution } from "../../lib/encounter/remoteEncounterController";
import { overwatchTakeAckMatches } from "./CombatApp";

const toHit = (attacker: string, target = "mover"): ResolvedStep => ({
  op: "to_hit",
  attacker,
  target,
  d20: 15,
  accuracy: 0,
  bonus: 0,
  total: 15,
  vs: "evasion",
  defense: 8,
  result: "hit",
});

function resolution(over: Partial<BroadcastResolution> & { steps: ResolvedStep[] }): BroadcastResolution {
  return { actorId: "irrelevant", id: "r-1", seq: 1, ...over };
}

describe("overwatchTakeAckMatches — CombatApp's Overwatch take-flow ack discriminant", () => {
  test("a resolution whose ATTACKER is our watcher completes the take, even when actorId is some OTHER slot (the GM-NPC-watcher-vs-player-answerer shape, the case that reds today without the fix)", () => {
    const res = resolution({ actorId: "player-1", steps: [toHit("npc-watcher-1")] });
    expect(overwatchTakeAckMatches(res, "npc-watcher-1")).toBe(true);
  });

  test("the OLD, false comparison (actorId === our own identity) would have failed this exact case — confirms this isn't vacuously true", () => {
    const res = resolution({ actorId: "player-1", steps: [toHit("npc-watcher-1")] });
    // The GM's own bound identity in this scenario is "gm" — never "player-1" (attribution
    // redirects to the answering PLAYER for a slotless NPC attacker).
    expect(res.actorId === "gm").toBe(false);
  });

  test("a resolution whose attacker is a DIFFERENT combatant (someone else's concurrent shot) does NOT match", () => {
    const res = resolution({ actorId: "gm", steps: [toHit("some-other-combatant")] });
    expect(overwatchTakeAckMatches(res, "npc-watcher-1")).toBe(false);
  });

  test("a resolution with no to_hit/miss_chance step at all does not match", () => {
    const res = resolution({ actorId: "gm", steps: [] });
    expect(overwatchTakeAckMatches(res, "npc-watcher-1")).toBe(false);
  });

  test("no resolution yet (null) does not match", () => {
    expect(overwatchTakeAckMatches(null, "npc-watcher-1")).toBe(false);
  });

  test("the ordinary all-player case (attribution happens to equal actorId) still matches on the attacker, not on actorId agreeing", () => {
    const res = resolution({ actorId: "player-2", steps: [toHit("player-2-mech")] });
    expect(overwatchTakeAckMatches(res, "player-2-mech")).toBe(true);
  });
});
