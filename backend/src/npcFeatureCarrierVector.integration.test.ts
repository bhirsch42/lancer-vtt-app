/**
 * The Gap A demo (`npc-features-fielded-roster` Phase 1, tracker step 1.4c) — a REAL Berserker
 * spawned from the purchased v3 fixture, carrying a test-local overlay entry keyed
 * `npcf_stampede_defense_berserker` (a `Trait`-typed feature) with a `turn_start` `add_status`
 * marker, starts a driven turn — through a real `EncounterRoom`, a real `activate_unit` command
 * — with the marker in `statuses`.
 *
 * This is the Terraforming-Treads measurement (`docs/agents/memories/pack-authoring.md` "NPC
 * overlay entries: the carrier type gate") replayed for a Trait rather than a re-typed System:
 * before Gap A closed, a Trait/Reaction/Tech NPC feature had NO gather vector at all — the
 * overlay entry loaded and validated but its `turn_start` clause never fired for a real spawn.
 * `CombatantBase.npcFeatureEffectIds` (frozen by `spawnNpc`) is what gives it one, riding
 * `PILOT_EFFECT_VECTOR` via `combatantEffectIds`.
 *
 * `activate_unit` is the real driver: `refereeCommand`'s `driveActivation` hook chain fires
 * `turn_start` lifecycle triggers (`fireLifecycleTriggerInto`) for the newly-activated
 * combatant, which is what actually exercises the gather this phase adds — not a hand-called
 * `resolveLifecycleTrigger` unit call.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket that records nothing but satisfies `RoomSocket` (mirrors `npcEncounter.integration.test.ts`). */
class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

const FIXTURES = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

const STAMPEDE_ID = "npcf_stampede_defense_berserker";
const MARKER_STATUS = "Stampede Defense Test Marker";

/**
 * A test-local overlay entry keyed on the real Berserker Trait feature id, never a status/action
 * name — the exact seam Gap A closes. `on: "start_turn"`
 * mirrors `npcf_terraforming_treads`'s own shipped turn-start clause shape exactly
 * (`packs/session-one/sidecar/overlay/npcf_terraforming_treads.json`), the worked precedent for
 * "grants a marker at turn start."
 */
const STAMPEDE_TURN_START_MARKER: OverlayEntry = {
  id: STAMPEDE_ID,
  effects: [
    {
      kind: "triggered",
      on: "start_turn",
      effect: [{ op: "add_status", status: MARKER_STATUS, target: "self" }],
    },
  ],
};
const OVERLAY_WITH_STAMPEDE = { ...SEED_OVERLAY, [STAMPEDE_ID]: STAMPEDE_TURN_START_MARKER };

/** Spawn the REAL Berserker class off the purchased v3 fixture at tier 1. */
function spawnRealBerserker(combatantId: string) {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const berserkerClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker");
  if (!berserkerClass) throw new Error("npcc_berserker not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: berserkerClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_berserker: ${r.error}`);
  return r.value;
}

describe("Gap A demo — a real Berserker's Trait feature (Stampede Defense) fires its turn_start clause through a real activate_unit", () => {
  test("Stampede Defense's overlay entry actually authors a turn_start clause on the Trait feature id, and the class really carries it — non-vacuity for the demo below", () => {
    const berserker = spawnRealBerserker("berserker-1");
    expect(berserker.base.npcFeatureEffectIds).toContain(STAMPEDE_ID);
    expect(berserker.statuses).toEqual([]); // freshly spawned, before any turn has run
  });

  test("a driven turn starts with the Stampede Defense marker in statuses", () => {
    const berserker = spawnRealBerserker("berserker-1");
    const room = new EncounterRoom({
      encounterId: "gap-a-demo",
      initial: emptyEncounter("gap-a-demo", "gap-a-demo"),
      dice: scriptedDiceSource([]),
      overlay: OVERLAY_WITH_STAMPEDE,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: berserker } });
    // Flip whose turn it is to the npc side — a Tier-2 `set_activation` override, the wire
    // sibling of the CLI's `set-activation --side npc` (WITHOUT `--activating`, which forces the
    // mid-turn slot wholesale and bypasses the hook that raises turn-start —
    // `docs/agents/memories/pack-authoring.md` "NPC overlay entries: the carrier type gate").
    // `activation.turn.phase` stays "idle" here; only the gameplay `activate_unit` below raises it.
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });

    // Before the turn: no marker (the spawn is inert on its own — the trigger needs a turn to fire).
    expect(room.state.combatants[berserker.id]!.statuses).toEqual([]);

    // The real driver: `activate_unit` composes `refereeCommand`'s start-of-turn hook chain,
    // which fires `turn_start` lifecycle triggers for the newly-activated combatant.
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: berserker.id } });

    const statuses = room.state.combatants[berserker.id]!.statuses;
    expect(statuses.some((s) => s.name === MARKER_STATUS)).toBe(true);
  });
});
