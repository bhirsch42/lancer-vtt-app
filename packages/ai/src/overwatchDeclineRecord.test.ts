/**
 * `overwatch-mid-move` 2.4: the AI prompt policy's Overwatch decline records the same
 * `record_move_reaction_decline` a human's does. The policy declines by re-submitting the
 * mover's intent with the "decline" choice (`answerPrompt` → `withRecordedChoice`), which is
 * the exact re-submit `refereeMove` turns into the decline record, so the bot needs no code of
 * its own; this pins that it holds through the headless `DirectRefereeHandle`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { OVERWATCH_CHECKPOINT_ID, scriptedDiceSource } from "@lancer-vtt/rules";
import { DirectRefereeHandle } from "./directRefereeHandle";
import { answerPrompt } from "./promptPolicy";

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
const SWORD: WeaponProfile = {
  id: "sword",
  name: "Sword",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 2 }],
};

function unit(args: { id: string; side: "pc" | "npc"; pos: Cell; armor: number; weapons: WeaponProfile[] }): Combatant {
  const { id, side, pos, armor, weapons } = args;
  return {
    id, kind: "mech", name: id, pos,
    base: { maxHp: 30, maxHeat: 6, armor, evasion: 5, edef: 8, speed: 6, size: 1, attackBonus: 0, saveTarget: 11, allegiance: side, weapons },
    current: { hp: 30, heat: 0 }, statuses: [],
  };
}

describe("overwatch-mid-move 2.4 — the AI policy's decline is recorded", () => {
  test("an EV-zero Overwatch offer is declined by the policy, recorded, and not raised again that turn", async () => {
    // Armor 10 against a 1d6 sword: expected damage 0, so `decideOverwatchCheckpoint` declines.
    let s: EncounterState = emptyEncounter("ai", "ai", "2d-square");
    for (const c of [unit({ id: "mover", side: "pc", pos: sq(8, 2), armor: 10, weapons: [] }), unit({ id: "ronin", side: "npc", pos: sq(10, 0), armor: 0, weapons: [SWORD] })]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mover" })).state;
    const handle = new DirectRefereeHandle({ state: s, dice: scriptedDiceSource([]) });

    const first = await handle.submit({ kind: "intent", intent: { type: "request_move", combatantId: "mover", to: sq(9, 2) } });
    expect(first.prompt?.who).toBe("ronin");
    const outcome = await answerPrompt({ handle, observation: first });
    expect(outcome.kind).toBe("resolved");
    if (outcome.kind !== "resolved") return;
    expect(outcome.observation.state.combatants["mover"]!.pos).toEqual(sq(9, 2));
    expect(outcome.observation.state.activation.moveReactionDeclines).toEqual([{ watcherId: "ronin", moverId: "mover", consumerId: OVERWATCH_CHECKPOINT_ID }]);

    const second = await handle.submit({ kind: "intent", intent: { type: "request_move", combatantId: "mover", to: sq(11, 2) } });
    expect(second.prompt).toBeNull();
    expect(second.state.combatants["mover"]!.pos).toEqual(sq(11, 2));
  });

  test("a decline on a move made outside the mover's own turn is not recorded, so the mover's real turn still asks", async () => {
    // P is acting; the GM repositions NPC X (armor 10, so the policy declines W's Overwatch).
    // Declines drop only at the MOVER's end_turn, so one recorded here would outlive P's turn and
    // silence W when X really moves later in the round.
    let s: EncounterState = emptyEncounter("ai", "ai", "2d-square");
    for (const c of [
      unit({ id: "p", side: "pc", pos: sq(0, 10), armor: 0, weapons: [] }),
      unit({ id: "x", side: "npc", pos: sq(8, 2), armor: 10, weapons: [] }),
      unit({ id: "w", side: "pc", pos: sq(10, 0), armor: 0, weapons: [SWORD] }),
    ]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "p" })).state;
    const handle = new DirectRefereeHandle({ state: s, dice: scriptedDiceSource([]) });

    const fix = await handle.submit({ kind: "intent", intent: { type: "request_move", combatantId: "x", to: sq(9, 2) } });
    expect(fix.prompt?.who).toBe("w");
    const declined = await answerPrompt({ handle, observation: fix });
    expect(declined.kind).toBe("resolved");
    if (declined.kind !== "resolved") return;
    // move_token then rejects the out-of-turn move itself; the decline must not survive it either.
    expect(declined.observation.state.combatants["x"]!.pos).toEqual(sq(8, 2));
    expect(declined.observation.state.activation.moveReactionDeclines).toBeUndefined();

    await handle.submit({ kind: "command", command: { type: "end_turn", actorId: "gm", combatantId: "p" } });
    await handle.submit({ kind: "command", command: { type: "activate_unit", actorId: "gm", combatantId: "x" } });
    const real = await handle.submit({ kind: "intent", intent: { type: "request_move", combatantId: "x", to: sq(11, 2) } });
    expect(real.prompt?.who).toBe("w");
  });
});
