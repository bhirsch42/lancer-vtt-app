/**
 * Unit proof for {@link deriveResolutionWait} — ordinary `bun test`, no DOM (the file exports a
 * pure function, the same exported-for-testability convention as `overwatchTakeAckMatches`,
 * `overwatchTakeAck.test.ts`).
 *
 * Case (d) — the GM backstop bystander whose own unit is the halted resolution's source — is where
 * the "a GM bystander keeps seeing the wait" invariant is proven, against the derivation directly
 * rather than against a prompt-arrival side effect.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { GameDecisionMessage } from "@lancer-vtt/shared";
import { deriveResolutionWait } from "./resolutionWait";

function combatant(id: string, over: Partial<Combatant> & { kind: Combatant["kind"] }): Combatant {
  return {
    id,
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    ...over,
  };
}

function stateWith(...combatants: Combatant[]): EncounterState {
  const s = emptyEncounter("enc-1", "Fight");
  return { ...s, combatants: Object.fromEntries(combatants.map((c) => [c.id, c])) };
}

function decision(over: Partial<GameDecisionMessage> & { promptId: string; who: string }): GameDecisionMessage {
  return {
    type: "game_decision",
    kind: "React?",
    options: [{ id: "accept", label: "Accept" }, { id: "decline", label: "Decline" }],
    names: { [over.who]: over.who },
    ...over,
  };
}

describe("deriveResolutionWait — the truthful, server-derived attacker waiting-state", () => {
  test("(a) NPC-target third-party halt, source mine → banner names the third-party decider", () => {
    const state = stateWith(
      combatant("ally", { kind: "mech", controllerSlotId: "actor-1" }),
      combatant("enemy-npc", { kind: "npc", controllerSlotId: null }),
      combatant("exemplar", { kind: "npc", controllerSlotId: null }),
    );
    const decisions = {
      "valiant-aid:exemplar": decision({
        promptId: "valiant-aid:exemplar",
        who: "exemplar",
        whoSlotIds: ["player-2"],
        source: "ally",
        names: { exemplar: "The Exemplar", ally: "Ally" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player" })).toEqual({
      promptId: "valiant-aid:exemplar",
      deciderName: "The Exemplar",
      outstanding: 1,
    });
  });

  test("(b) mech Brace halt, source mine → banner names the defender", () => {
    const state = stateWith(
      combatant("attacker", { kind: "mech", controllerSlotId: "actor-1" }),
      combatant("defender", { kind: "mech", controllerSlotId: "player-2" }),
    );
    const decisions = {
      "brace:defender": decision({
        promptId: "brace:defender",
        who: "defender",
        whoSlotIds: ["player-2"],
        source: "attacker",
        names: { defender: "Defender" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player" })).toEqual({
      promptId: "brace:defender",
      deciderName: "Defender",
      outstanding: 1,
    });
  });

  test("(c) I am the decider (whoSlotId mine) → null (the modal supersedes, not a self-wait)", () => {
    const state = stateWith(
      combatant("attacker", { kind: "mech", controllerSlotId: "actor-1" }),
      combatant("defender", { kind: "mech", controllerSlotId: "actor-1" }),
    );
    const decisions = {
      "brace:defender": decision({
        promptId: "brace:defender",
        who: "defender",
        whoSlotIds: ["actor-1"],
        source: "attacker",
        names: { defender: "Defender" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player" })).toBeNull();
  });

  test("(d) GM backstop bystander whose own unit is the source → banner PERSISTS — replaces the retired overwatch-brace Phase 2.1a `pendingReaction_` survival pin", () => {
    // The GM's NPC watcher fired the halted shot (source = "watcher", GM-owned); the decider is
    // the mover's OWN controller slot ("player-1"), and the GM merely receives the decision as
    // the AFK backstop recipient (whoSlotId names a DIFFERENT slot, not the GM's). Under the old
    // optimistic mechanism this was `remoteEncounterController.test.ts`'s "a backstop-routed
    // prompt whose decider is NOT us must NOT clear pendingReaction_" — that pin is retired
    // because the derivation never consults prompt arrival at all; this is its replacement,
    // proven directly against `deriveResolutionWait`.
    const state = stateWith(
      combatant("watcher", { kind: "npc", controllerSlotId: null }),
      combatant("mover", { kind: "mech", controllerSlotId: "player-1" }),
    );
    const decisions = {
      "brace:mover": decision({
        promptId: "brace:mover",
        who: "mover",
        whoSlotIds: ["player-1"],
        source: "watcher",
        names: { mover: "Mover" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "gm", myRole: "gm" })).toEqual({
      promptId: "brace:mover",
      deciderName: "Mover",
      outstanding: 1,
    });
  });

  test("(e) whoSlotId === undefined + GM → null (a GM-unowned decider still supersedes with the modal)", () => {
    const state = stateWith(
      combatant("attacker", { kind: "npc", controllerSlotId: "gm" }),
      combatant("defender", { kind: "npc", controllerSlotId: null }),
    );
    const decisions = {
      "brace:defender": decision({
        promptId: "brace:defender",
        who: "defender",
        // whoSlotId omitted — the decider combatant has no controller slot at all.
        source: "attacker",
        names: { defender: "Defender" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "gm", myRole: "gm" })).toBeNull();
  });

  test("(f) move-checkpoint decision → null (TablePausedBanner/MoveHoldBanner already cover it)", () => {
    const state = stateWith(
      combatant("watcher", { kind: "npc", controllerSlotId: null }),
      combatant("mover", { kind: "mech", controllerSlotId: "actor-1" }),
    );
    const decisions = {
      "move_checkpoint:watcher:overwatch": decision({
        promptId: "move_checkpoint:watcher:overwatch",
        who: "watcher",
        whoSlotIds: undefined,
        source: "mover",
        names: { watcher: "Watcher" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player" })).toBeNull();
  });

  test("(g) decision resolved/absent from the map → null", () => {
    const state = stateWith(combatant("attacker", { kind: "mech", controllerSlotId: "actor-1" }));
    expect(deriveResolutionWait({ decisions: {}, state, myActorId: "actor-1", myRole: "player" })).toBeNull();
  });

  test("(h) source not mine → null", () => {
    const state = stateWith(
      combatant("someone-elses-mech", { kind: "mech", controllerSlotId: "player-2" }),
      combatant("defender", { kind: "mech", controllerSlotId: "player-3" }),
    );
    const decisions = {
      "brace:defender": decision({
        promptId: "brace:defender",
        who: "defender",
        whoSlotIds: ["player-3"],
        source: "someone-elses-mech",
        names: { defender: "Defender" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player" })).toBeNull();
  });

  test("newest matching entry wins (map insertion order) AND `outstanding` counts both matches (Phase 3 queue-depth)", () => {
    const state = stateWith(
      combatant("attacker", { kind: "mech", controllerSlotId: "actor-1" }),
      combatant("defender-1", { kind: "mech", controllerSlotId: "player-2" }),
      combatant("defender-2", { kind: "mech", controllerSlotId: "player-3" }),
    );
    const decisions = {
      "brace:defender-1": decision({
        promptId: "brace:defender-1",
        who: "defender-1",
        whoSlotIds: ["player-2"],
        source: "attacker",
        names: { "defender-1": "First" },
      }),
      "brace:defender-2": decision({
        promptId: "brace:defender-2",
        who: "defender-2",
        whoSlotIds: ["player-3"],
        source: "attacker",
        names: { "defender-2": "Second" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player" })).toEqual({
      promptId: "brace:defender-2",
      deciderName: "Second",
      outstanding: 2,
    });
  });

  test("(i) non-matching entries (move-checkpoint, uncontrolled source, self-decided) do NOT inflate `outstanding` — only the one real match counts", () => {
    const state = stateWith(
      combatant("attacker", { kind: "mech", controllerSlotId: "actor-1" }),
      combatant("defender-1", { kind: "mech", controllerSlotId: "player-2" }),
      combatant("watcher", { kind: "npc", controllerSlotId: null }),
      combatant("mover", { kind: "mech", controllerSlotId: "actor-1" }),
      combatant("someone-elses-mech", { kind: "mech", controllerSlotId: "player-3" }),
      combatant("defender-2", { kind: "mech", controllerSlotId: "player-4" }),
      combatant("self-defender", { kind: "mech", controllerSlotId: "actor-1" }),
    );
    const decisions = {
      // The one real match — a Brace halt this client's own attacker caused, decided by someone else.
      "brace:defender-1": decision({
        promptId: "brace:defender-1",
        who: "defender-1",
        whoSlotIds: ["player-2"],
        source: "attacker",
        names: { "defender-1": "First" },
      }),
      // Move-checkpoint decision — excluded regardless of source control.
      "move_checkpoint:watcher:overwatch": decision({
        promptId: "move_checkpoint:watcher:overwatch",
        who: "watcher",
        whoSlotIds: undefined,
        source: "mover",
        names: { watcher: "Watcher" },
      }),
      // Source this client does NOT control — excluded.
      "brace:defender-2": decision({
        promptId: "brace:defender-2",
        who: "defender-2",
        whoSlotIds: ["player-4"],
        source: "someone-elses-mech",
        names: { "defender-2": "Second" },
      }),
      // This client is the decider — excluded (the prompt/modal supersedes the banner).
      "brace:self-defender": decision({
        promptId: "brace:self-defender",
        who: "self-defender",
        whoSlotIds: ["actor-1"],
        source: "attacker",
        names: { "self-defender": "SelfDefender" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player" })).toEqual({
      promptId: "brace:defender-1",
      deciderName: "First",
      outstanding: 1,
    });
  });

  /**
   * The one deliberate behavior NARROWING in `unit-control-assignment` Phase A's otherwise
   * behavior-neutral twelve-site fold onto {@link controlsCombatant}.
   *
   * `iControlSource`'s slot-membership half used to be a bare `sourceSlot === myActorId`,
   * which is `null === null` — and therefore TRUE — for a client that has no `actorId` yet
   * looking at a GM-owned source (`controllerSlotId: null`). That is reachable in the real
   * app: `CombatApp.tsx` passes `encounter.actorId`, which is `null` in the window between
   * the game login resolving `session.role` to `"player"` and the encounter socket binding
   * the slot. A player mid-connect would render a waiting banner for a GM-owned unit that is
   * in no sense theirs.
   *
   * The shared predicate answers "a null slot controls nothing," which closes it. The GM
   * branch beside it is unaffected — a GM genuinely IS the audience for an unowned source,
   * and states that as its own rule rather than leaning on the null coincidence.
   */
  test("a player with no actorId yet does not 'control' a GM-owned source (Phase A narrowing)", () => {
    const state = stateWith(combatant("gm-npc", { kind: "npc", controllerSlotId: null }));
    const decisions = {
      "brace:gm-npc": decision({
        promptId: "brace:gm-npc",
        who: "gm-npc",
        whoSlotIds: ["player-2"],
        source: "gm-npc",
        names: { "gm-npc": "Grunt" },
      }),
    };
    expect(deriveResolutionWait({ decisions, state, myActorId: null, myRole: "player" })).toBeNull();
    // The control: the SAME unowned source still raises the banner for a GM, because that
    // leg is a separate, explicit rule and not the null coincidence this test closes.
    expect(deriveResolutionWait({ decisions, state, myActorId: null, myRole: "gm" })).toEqual({
      promptId: "brace:gm-npc",
      deciderName: "Grunt",
      outstanding: 1,
    });
  });

  test("(j) a decision holding the move the table is paused on (a watcher's Rapid Response) → null; the move-hold surfaces cover it", () => {
    const state = stateWith(combatant("mover", { kind: "mech", controllerSlotId: "actor-1" }), combatant("ace", { kind: "npc", controllerSlotId: null }));
    const decisions = { "npcf_rapid_response_ace#move#0:ace": decision({ promptId: "npcf_rapid_response_ace#move#0:ace", who: "ace", source: "mover", names: { ace: "Shai" } }) };
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player", pausedMoverId: "mover" })).toBeNull();
    expect(deriveResolutionWait({ decisions, state, myActorId: "actor-1", myRole: "player", pausedMoverId: null })?.deciderName).toBe("Shai");
  });
});
