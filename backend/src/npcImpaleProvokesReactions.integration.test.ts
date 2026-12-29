/**
 * **Impale's move provokes reactions; Charge's does not** (`landing-zone-full-automation` Q7).
 * Impale (Cataphract, Core p.297) has no "ignoring reactions" clause, and the tactics text says
 * "Cataphracts still provoke reactions when they move." So before Impale's walk the room gathers the
 * same offers a `request_move` would from the Cataphract's start cell, and halts: nothing commits.
 * The watcher's answer re-runs the whole activation against the post-shot state. A decline holds for
 * the rest of the Cataphract's turn. Charge says "ignoring reactions", so it halts for nobody.
 *
 * A real tier-1 Cataphract from the purchased v3 fixture with the SHIPPED Impale and Charge entries
 * (read from the built sidecar). The watcher is a PC mech beside the Cataphract's starting cell with
 * a Threat 1 axe.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, type Cell, type Combatant } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const IMPALE_ID = "npcf_impale_cataphract";
const CHARGE_ID = "npcf_charge_cataphract";

function shippedEntry(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${id}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped sidecar entry "${id}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

const OVERLAY = { ...SEED_OVERLAY, [IMPALE_ID]: shippedEntry(IMPALE_ID), [CHARGE_ID]: shippedEntry(CHARGE_ID) };

function cataphract(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cls) throw new Error("npcc_cataphract not in the v3 fixture");
  const r = spawnNpc({ combatantId: "cat", npcClass: cls, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [CHARGE_ID] });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, name: "Cataphract", pos: squareCell(0, 0) };
}

const AXE: NonNullable<Combatant["base"]["weapons"]>[number] = {
  id: "mw_test_axe", name: "Axe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0,
};

function watcher(pos: Cell): Combatant {
  return {
    id: "pc1", kind: "mech", name: "Lancelot", pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [AXE] },
    current: { hp: 20, heat: 0 }, statuses: [],
  };
}

function room(cs: Combatant[], dice: number[] = []) {
  const r = new EncounterRoom({ encounterId: "impale-reactions", initial: { ...emptyEncounter("impale-reactions", "impale-reactions", "2d-square"), mapRadius: 20 }, dice: scriptedDiceSource(dice), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  const command = (c: Record<string, unknown>) => r.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...c } as never });
  for (const c of cs) command({ type: "add_combatant", combatant: c });
  command({ type: "set_activation", activation: freshActivation("npc") });
  command({ type: "activate_unit", combatantId: "cat" });
  return { room: r, gm, gmId, command };
}

/** Fire `action` toward `toward`, answering the direction prompt. */
function activateToward(r: ReturnType<typeof room>, action: string, toward: Cell): void {
  r.room.handle(r.gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "cat", action } });
  const prompt = r.gm.last("encounter_prompt")!;
  expect(prompt.prompt.answerKind).toBe("direction");
  const echoed = prompt.prompt.intent;
  if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);
  r.room.handle(r.gmId, { type: "encounter_intent", intent: { ...echoed, toward } });
}

const OVERWATCH_PROMPT = "move_checkpoint:overwatch:pc1";

/** The last prompt the GM received: the move-checkpoint offer the watcher (slotless, so the GM backstop) answers. */
function lastPrompt(gm: FakeSocket) {
  return gm.last("encounter_prompt")?.prompt;
}

/** Re-submit the halted activation with `answer` recorded on the Overwatch offer. */
function answer(r: ReturnType<typeof room>, option: string): void {
  const echoed = lastPrompt(r.gm)!.intent;
  if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);
  r.room.handle(r.gmId, { type: "encounter_intent", intent: { ...echoed, choices: { ...echoed.choices, [OVERWATCH_PROMPT]: option } } });
}

describe("Impale's move halts for the reactions it provokes", () => {
  test("Impale away from a hostile whose Axe threatens the start: the activation halts on his Overwatch offer, nothing moves", () => {
    const r = room([cataphract(), watcher(squareCell(0, 1))]);

    activateToward(r, `${IMPALE_ID}:0`, squareCell(4, 0));

    const prompt = lastPrompt(r.gm)!;
    expect(prompt.promptId).toBe(OVERWATCH_PROMPT);
    expect(prompt.who).toBe("pc1");
    expect(prompt.intent.type).toBe("request_activate");
    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(0, 0));
    expect(r.gm.last("encounter_move_paused_event")?.combatantId).toBe("cat");
  });

  test("take: the Axe fires at the Cataphract on its start cell, then Impale resolves", () => {
    // d20 20 hits, d6 5 damage (a crit rolls a second d6: 5).
    const r = room([cataphract(), watcher(squareCell(0, 1))], [20, 5, 5]);
    activateToward(r, `${IMPALE_ID}:0`, squareCell(4, 0));
    const hpBefore = r.room.state.combatants.cat!.current.hp;

    r.room.handle(r.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "pc1", target: { kind: "unit", id: "cat" }, weapon: "mw_test_axe", accuracy: 0, reaction: true } });
    expect(r.room.state.combatants.cat!.current.hp).toBeLessThan(hpBefore);
    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(0, 0));

    answer(r, "take");
    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    expect(r.gm.last("encounter_move_paused_event")?.combatantId).toBeNull();
  });

  test("decline: Impale resolves at once, and the decline holds for the rest of the Cataphract's turn", () => {
    const r = room([cataphract(), watcher(squareCell(0, 1))]);
    activateToward(r, `${IMPALE_ID}:0`, squareCell(4, 0));

    answer(r, "decline");
    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    expect(r.room.state.combatants.pc1!.current.hp).toBe(20);

    // Back beside the watcher on the same turn: a plain move from there is not offered to him again.
    r.command({ type: "place_token", combatantId: "cat", to: squareCell(1, 1) });
    const prompts = r.gm.received.filter((m) => m.type === "encounter_prompt").length;
    r.room.handle(r.gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "cat", to: squareCell(3, 1) } });
    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(3, 1));
    expect(r.gm.received.filter((m) => m.type === "encounter_prompt").length).toBe(prompts);
  });

  test("Charge on the same board ignores reactions: no halt", () => {
    const r = room([cataphract(), watcher(squareCell(0, 1))]);

    activateToward(r, `${CHARGE_ID}:0`, squareCell(4, 0));

    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    expect(lastPrompt(r.gm)?.promptId).not.toBe(OVERWATCH_PROMPT);
  });

  test("control: a hostile out of threat at the start is not offered", () => {
    const r = room([cataphract(), watcher(squareCell(0, 3))]);

    activateToward(r, `${IMPALE_ID}:0`, squareCell(4, 0));

    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(4, 0));
    expect(lastPrompt(r.gm)?.promptId).not.toBe(OVERWATCH_PROMPT);
  });
});
