/**
 * Unit proof for `CombatApp.tsx`'s floating `PromptModal` render gate —
 * {@link suppressPromptModalForGmBystander}.
 *
 * The wire `encounter_prompt` goes to the decider slot **and every GM slot**
 * (`backend/src/encounterRoom.ts`'s `sendDecisionPrompt`), so the GM's own
 * `RemoteEncounterController.prompt_` always populates and its COMMS card stays clickable. This
 * gate controls only whether the *floating window* renders — it must show for the actual decider
 * and hide for a GM bystander resolving someone else's reaction. The card's own state
 * (`prompt_`/`encounter.prompt`) is separate and unaffected by this predicate.
 *
 * Pinned as a pure predicate: there is no jsdom/headless renderer here to mount `CombatApp` and
 * drive the gate through a real render (same convention as `skirmishKeepAim.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import type { RequestAttack } from "@lancer-vtt/shared";
import { suppressPromptModalForGmBystander } from "./CombatApp";
import { opensPromptWindow } from "./combatApp/predicates";

const OPTIONS_PROMPT = { answerKind: "options" as const, whoSlotIds: ["bob"] };
const DIRECTION_PROMPT = { answerKind: "direction" as const, whoSlotIds: ["bob"] };
const NO_SLOT_PROMPT = { answerKind: "options" as const }; // NPC decider, no controller slot

// A SAME-ACTOR ammo `choose` on a PC mech's own attack, delivered to a GM driving it: the decider
// `who` IS the acting source (`intent.attacker`), so there is no COMMS card.
const attack = (attacker: string): RequestAttack => ({ type: "request_attack", attacker, target: { kind: "unit", id: "tgt" }, accuracy: 0 });
const SAME_ACTOR_PROMPT = { answerKind: "options" as const, whoSlotIds: ["player-one"], who: "a4-prototype", intent: attack("a4-prototype") };
const CROSS_ACTOR_PROMPT = { answerKind: "options" as const, whoSlotIds: ["bob"], who: "bmech", intent: attack("amech") };

describe("suppressPromptModalForGmBystander — the floating PromptModal's GM-bystander render gate (B2)", () => {
  test("REQUIREMENT 1 — a GM-as-DECIDER (whoSlotIds contains actorId, e.g. an NPC-side Brace routed to the GM's own slot) is NEVER suppressed: the window renders", () => {
    expect(suppressPromptModalForGmBystander(OPTIONS_PROMPT, "gm", "bob")).toBe(false);
  });

  test("REQUIREMENT 1 — a GM-as-BYSTANDER (whoSlotIds omits actorId) on an options-type prompt IS suppressed: the window hides, the card is the only surface", () => {
    expect(suppressPromptModalForGmBystander(OPTIONS_PROMPT, "gm", "gm")).toBe(true);
  });

  test("SAME-ACTOR carve-out (Session A item 4a) — a GM driving a PC mech's own attack `choose` (who === source, whoSlotIds omits actorId) is NEVER suppressed: it has no COMMS card, so the floating window must show", () => {
    // The naive `whoSlotId !== actorId` clause suppresses this — and a same-actor prompt never
    // mints a COMMS card, so the ammo prompt would vanish with no surface at all.
    expect(suppressPromptModalForGmBystander(SAME_ACTOR_PROMPT, "gm", "gm")).toBe(false);
  });

  test("a CROSS-actor prompt (decider !== source) carrying who/intent is STILL suppressed for a GM bystander — the card is its surface", () => {
    expect(suppressPromptModalForGmBystander(CROSS_ACTOR_PROMPT, "gm", "gm")).toBe(true);
  });

  test("the direction-type carve-out: a GM bystander on a DIRECTION prompt is never suppressed (the card has no click-a-cell affordance yet — deferred follow-on)", () => {
    expect(suppressPromptModalForGmBystander(DIRECTION_PROMPT, "gm", "gm")).toBe(false);
  });

  test("a player viewer is never suppressed, decider or not (only a GM viewer can be)", () => {
    expect(suppressPromptModalForGmBystander(OPTIONS_PROMPT, "player", "bob")).toBe(false);
    expect(suppressPromptModalForGmBystander(OPTIONS_PROMPT, "player", "alice")).toBe(false);
  });

  test("an absent whoSlotIds (NPC decider with no controller slot, or a bare/test room) is never suppressed", () => {
    expect(suppressPromptModalForGmBystander(NO_SLOT_PROMPT, "gm", "gm")).toBe(false);
  });

  test("a null prompt (no live decision) is never suppressed", () => {
    expect(suppressPromptModalForGmBystander(null, "gm", "gm")).toBe(false);
  });

  test("a null role/actorId (unauthenticated) is never suppressed", () => {
    expect(suppressPromptModalForGmBystander(OPTIONS_PROMPT, null, null)).toBe(false);
  });
});

describe("opensPromptWindow — a board pick opens no window (developer ruling 2026-09-30, board-pick-prompts)", () => {
  test("a cell or combatant prompt never opens the window: its banner asks on the board", () => {
    expect(opensPromptWindow({ answerKind: "cell" }, false)).toBe(false);
    expect(opensPromptWindow({ answerKind: "combatant" }, false)).toBe(false);
  });

  test("every other prompt opens it unless suppressed, and no prompt opens nothing", () => {
    expect(opensPromptWindow({}, false)).toBe(true);
    expect(opensPromptWindow({ answerKind: "options" }, false)).toBe(true);
    expect(opensPromptWindow({ answerKind: "direction" }, false)).toBe(true);
    expect(opensPromptWindow({ answerKind: "options" }, true)).toBe(false);
    expect(opensPromptWindow(null, false)).toBe(false);
  });
});
