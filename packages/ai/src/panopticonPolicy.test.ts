/**
 * The prompt policy's Panopticon class (`ll1-features` 9.5): `decidePromptAnswer` had no answer for
 * Spotter 2's `panopticon` / `panopticon_target` End Turn prompts, so a policy-driven Spotter halted
 * on them. Driven through `answerPrompt` over a real `DirectRefereeHandle` (the referee's own End
 * Turn): with a hostile in Sensors and line of
 * sight the Spotter takes the free Lock On on the nearest one; with none it skips; a target stage
 * that offers no hostile halts rather than Lock On an ally.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type PromptRequest } from "@lancer-vtt/shared";
import spotter from "../../../packs/core-rulebook/entries/talents/spotter";
import { DirectRefereeHandle } from "./directRefereeHandle";
import { answerPrompt, decidePanopticon, PANOPTICON_PROMPT, PANOPTICON_TARGET_PROMPT } from "./promptPolicy";

const RANK2 = (spotter as OverlayEntry[]).find((e) => e.id === "t_spotter:2")!;
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [RANK2.id]: RANK2 };

function mech(id: string, at: [number, number], over: { npc?: boolean; sensors?: number; ready?: boolean } = {}): Combatant {
  return {
    id,
    kind: over.npc ? "npc" : "mech",
    name: id,
    pos: squareCell(...at),
    base: { allegiance: over.npc ? "npc" : "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: over.sensors ?? 10, weapons: [], ...(id === "A" ? { pilotEffectIds: [RANK2.id] } : {}) },
    current: { hp: 10, heat: 0 },
    statuses: over.ready ? [{ name: "Panopticon Ready", expiry: { kind: "until_removed" } }] : [],
  };
}

/** The ready Spotter A at (0,0) on its turn (Sensors `sensors`); hostiles B (3,0) and C (6,0). */
function field(sensors = 10): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of [mech("A", [0, 0], { sensors, ready: true }), mech("B", [3, 0], { npc: true }), mech("C", [6, 0], { npc: true })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

async function endTurn(state: EncounterState) {
  const handle = new DirectRefereeHandle({ state, dice: scriptedDiceSource([]), overlay: OVERLAY });
  // A PLAY-mode End Turn (`request_end_turn`, the browser's and the CLI's) raises the prompt; a raw
  // `end_turn` command takes the clause's first options without asking.
  const asked = await handle.submit({ kind: "intent", intent: { type: "request_end_turn", combatantId: "A" } });
  expect(asked.prompt?.promptId).toBe(PANOPTICON_PROMPT);
  const out = await answerPrompt({ handle, observation: asked, overlay: OVERLAY });
  expect(out.kind).toBe("resolved");
  const s = await handle.getState();
  return (id: string) => s.combatants[id]!.statuses.some((x) => x.name === "Lock On");
}

describe("the Panopticon prompts under autoplay", () => {
  test("a hostile in Sensors and line of sight: the Spotter Locks On the nearest, B", async () => {
    const locked = await endTurn(field());
    expect([locked("B"), locked("C")]).toEqual([true, false]);
  });

  test("no hostile within Sensors 2: the Spotter skips, and nothing is Locked On", async () => {
    const ask = { promptId: PANOPTICON_PROMPT, who: "A", prompt: "Panopticon", options: [{ id: "lock_on", label: "Lock On" }, { id: "skip", label: "Skip" }], intent: { type: "request_end_turn", combatantId: "A" } } as PromptRequest;
    expect([decidePanopticon({ prompt: ask, state: field(2) }), decidePanopticon({ prompt: ask, state: field() })]).toEqual(["skip", "lock_on"]);
    const locked = await endTurn(field(2));
    expect([locked("B"), locked("C")]).toEqual([false, false]);
  });

  test("a target stage that offers no hostile is unhandled — never a Lock On on an ally", () => {
    let state = field();
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: mech("D", [1, 0]) })).state;
    const prompt = { promptId: PANOPTICON_TARGET_PROMPT, who: "A", prompt: "Lock On", options: [{ id: "D", label: "D" }], intent: { type: "request_end_turn", combatantId: "A" } } as PromptRequest;
    expect(decidePanopticon({ prompt, state })).toBeUndefined();
  });
});
