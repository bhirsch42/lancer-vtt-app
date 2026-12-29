/**
 * Unit proof for the floating `PromptModal`'s decider line — {@link promptDeciderName}, the helper
 * that turns `PromptRequest.who` (a COMBATANT id) into the name the modal prints as "For <name>".
 * Also {@link promptSourceName}, its sibling that names the attacker in a damage reaction's
 * question ("Brace against Ronin's hit?", `comms-attack-reaction-cards` 4.2).
 *
 * Why the line exists (`area-attack-reaction-offers`, foreman ruling 2026-09-17): `prompt.prompt` is
 * the authored, generic RAW sentence — Brace's names nobody — so before this, two sequential Brace
 * prompts raised by ONE area attack (D1: every caught mech is asked in turn, on the same client)
 * rendered identical modals. The decider could not tell which of their mechs was being asked about.
 *
 * Pinned as a pure helper: there is no jsdom/headless renderer here to mount `CombatApp` and read
 * the rendered line (the same convention as `promptModalGmGate.test.ts` / `skirmishKeepAim.test.ts`).
 * The rendered half — that the `.pm-for` element actually carries this string, and re-keys from the
 * first caught mech to the second — is asserted in real Chrome by `frontend/e2e/area-brace.e2e.ts`.
 */
import { describe, expect, test } from "bun:test";
import type { EncounterState } from "@lancer-vtt/domain";
import type { EncounterIntent } from "@lancer-vtt/shared";
import { promptDeciderName, promptSourceName } from "./CombatApp";

/** Two caught mechs with distinct names — the shape an area attack's prompt chain asks about in turn. */
const STATE = {
  combatants: {
    def1: { name: "Castor" },
    def2: { name: "Pollux" },
    atk: { name: "Ronin" },
  },
} as unknown as Pick<EncounterState, "combatants">;

describe("promptDeciderName — the PromptModal's 'For <name>' decider line", () => {
  test("resolves the decider combatant id to its display name", () => {
    expect(promptDeciderName(STATE, { who: "def1" })).toBe("Castor");
  });

  test("the SECOND caught mech of one area attack resolves to its OWN name — the whole point of the line", () => {
    expect(promptDeciderName(STATE, { who: "def2" })).toBe("Pollux");
  });

  test("a decider this client cannot see resolves to undefined, NOT the raw id — the line then doesn't render", () => {
    expect(promptDeciderName(STATE, { who: "hidden-npc" })).toBeUndefined();
  });

  test("no prompt / no state / a prompt without `who` all resolve to undefined", () => {
    expect(promptDeciderName(STATE, null)).toBeUndefined();
    expect(promptDeciderName(STATE, {})).toBeUndefined();
    expect(promptDeciderName(null, { who: "def1" })).toBeUndefined();
  });
});

/** The echoed intent of an attack by `attacker` — the prompt's source is its attacker. */
const attackBy = (attacker: string): EncounterIntent => ({ type: "request_attack", attacker, target: { kind: "unit", id: "def1" }, accuracy: 0 });

describe("promptSourceName — the attacker a damage reaction's question names ('Brace against Ronin's hit?')", () => {
  test("resolves the echoed intent's source to its display name", () => {
    expect(promptSourceName(STATE, { who: "def1", intent: attackBy("atk") })).toBe("Ronin");
  });

  test("a same-actor prompt (the decider IS the source) has no 'against' — undefined", () => {
    expect(promptSourceName(STATE, { who: "atk", intent: attackBy("atk") })).toBeUndefined();
  });

  test("GM damage (no source combatant) and a source this client cannot see resolve to undefined, not an id", () => {
    expect(promptSourceName(STATE, { who: "def1", intent: { type: "request_gm_damage", target: "def1", amount: 3, damageType: "kinetic" } })).toBeUndefined();
    expect(promptSourceName(STATE, { who: "def1", intent: attackBy("hidden-npc") })).toBeUndefined();
  });

  test("no prompt / no state / no intent all resolve to undefined", () => {
    expect(promptSourceName(STATE, null)).toBeUndefined();
    expect(promptSourceName(STATE, { who: "def1" })).toBeUndefined();
    expect(promptSourceName(null, { who: "def1", intent: attackBy("atk") })).toBeUndefined();
  });
});
