/**
 * `npc-features-fielded-roster` 13.3a — **Trample fires on an activation's move**, not only on a
 * `request_move`. Charge and Impale move the Cataphract with `move_self_toward_target`, a
 * `forced_move` step inside the activation's own resolution; `resolveActivate` now reports that
 * walk (`Resolved.movePath`) and `refereeIntent` runs the same `trampleInto` sweep the
 * `move_token` chain runs, reading who stood on the path off the PRE-resolution state (Impale's
 * pull may have moved them since).
 *
 * A real Cataphract (tier 1: Size 1, Speed 8, Armor 0) from the purchased v3 fixture, with
 * test-local overlay entries: the Phase 5.1 Trample literal (turn-start Trampling grant, a flat 2
 * kinetic `damage` per crossed character), a Charge-shaped body on `npcf_charge_cataphract` (the
 * move alone), and the 15.2 Impale body on `npcf_impale_cataphract`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, TRAMPLE_SWEEP_RESOURCE, type Cell, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** An echoed prompt intent with recorded answers — assigned through a variable, as the room re-submits it. */
function withChoices(intent: EncounterIntent, choices: Record<string, string>): EncounterIntent {
  const prior = "choices" in intent ? intent.choices : undefined;
  const answered = { ...intent, choices: { ...prior, ...choices } };
  return answered;
}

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
const TRAMPLE_ID = "npcf_trample_cataphract";
const CHARGE_ID = "npcf_charge_cataphract";
const IMPALE_ID = "npcf_impale_cataphract";

const TRAMPLE: OverlayEntry = {
  id: TRAMPLE_ID,
  effects: [
    {
      kind: "triggered",
      on: "start_turn",
      condition: { op: "not", pred: { op: "has_status", who: "self", status: "Trampling" } },
      effect: [{ op: "add_status", status: "Trampling", target: "self", until: { kind: "until_removed" } }],
    },
    { kind: "triggered", on: "trample", effect: [{ op: "damage", amount: 2, dtype: "kinetic", target: "target" }] },
  ],
};

const CHARGE: OverlayEntry = {
  id: CHARGE_ID,
  effects: [{ kind: "action", activation: "quick", effect: [{ op: "move_self_toward_target", dist: 8, toward: "chosen", upTo: true }] }],
};

const IMPALE: OverlayEntry = {
  id: IMPALE_ID,
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        { op: "move_self_toward_target", dist: 8, toward: "chosen", upTo: true },
        {
          op: "choose_from_area",
          prompt: "impale_target",
          in: { shape: "disk", size: 1, origin: "site", select: "character", passed_through: true },
          as: "target",
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              cause: "impale",
              accuracy: -1,
              on_fail: [
                { op: "add_status", status: "Grappled", target: "target", partner: "self", until: { kind: "until_removed" } },
                { op: "add_status", status: "Grappled", target: "self", partner: "target", until: { kind: "until_removed" } },
                { op: "place_adjacent", target: "target", to: "self" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

function cataphract(overlayIds: { charge?: boolean }): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cls) throw new Error("npcc_cataphract not in the v3 fixture");
  const r = spawnNpc({ combatantId: "cat", npcClass: cls, tier: 1, compendium: new Compendium([pack]), ...(overlayIds.charge ? { optionalFeatureIds: [CHARGE_ID] } : {}) });
  if (!r.ok) throw new Error(r.error);
  expect(r.value.base.npcFeatureEffectIds).toContain(TRAMPLE_ID);
  return { ...r.value, pos: squareCell(0, 0) };
}

function playerMech(id: string, pos: Cell): Combatant {
  return {
    id, kind: "mech", name: id, pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [] },
    current: { hp: 20, heat: 0 }, statuses: [],
  };
}

function room(args: { dice: number[]; overlay: Record<string, OverlayEntry>; cs: Combatant[] }) {
  const r = new EncounterRoom({ encounterId: "trample-act", initial: { ...emptyEncounter("trample-act", "trample-act", "2d-square"), mapRadius: 20 }, dice: scriptedDiceSource(args.dice), overlay: args.overlay });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  for (const c of args.cs) r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
  r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "cat" } });
  return { room: r, gm, gmId };
}

/** Fire `action` and answer its direction prompt with `toward`. */
function activateToward(r: ReturnType<typeof room>, action: string, toward: Cell): void {
  r.room.handle(r.gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "cat", action } });
  const prompt = r.gm.last("encounter_prompt")!;
  expect(prompt.prompt.answerKind).toBe("direction");
  const echoed = prompt.prompt.intent;
  if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);
  r.room.handle(r.gmId, { type: "encounter_intent", intent: { ...echoed, toward } });
}

describe("Trample on an activation's move (Charge, Impale)", () => {
  test("Charge through an occupied cell: the Cataphract ends beyond it and the crossed mech takes the Trample hit once", () => {
    const r = room({ dice: [99], overlay: { ...SEED_OVERLAY, [TRAMPLE_ID]: TRAMPLE, [CHARGE_ID]: CHARGE }, cs: [cataphract({ charge: true }), playerMech("pc1", squareCell(3, 0))] });
    expect(r.room.state.combatants.cat!.statuses.some((s) => s.name === "Trampling")).toBe(true);

    activateToward(r, `${CHARGE_ID}:0`, squareCell(8, 0));

    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(8, 0));
    expect(r.room.state.combatants.pc1!.current.hp).toBe(18);
    expect(r.room.state.combatants.pc1!.pos).toEqual(squareCell(3, 0));
    expect(r.room.state.combatants.cat!.current.resources?.[TRAMPLE_SWEEP_RESOURCE]).toBe(1);
    const sweep = r.room.retainedLog().filter((e) => e.kind === "trample_sweep_mark");
    expect(sweep).toHaveLength(1);
  });

  test("the sweep is still 1/turn: a request_move back through the same mech after the Charge deals nothing", () => {
    const r = room({ dice: [99], overlay: { ...SEED_OVERLAY, [TRAMPLE_ID]: TRAMPLE, [CHARGE_ID]: CHARGE }, cs: [cataphract({ charge: true }), playerMech("pc1", squareCell(3, 0))] });
    // A 4-space Charge crosses pc1; the remaining move budget carries it back across.
    activateToward(r, `${CHARGE_ID}:0`, squareCell(4, 0));
    expect(r.room.state.combatants.pc1!.current.hp).toBe(18);

    r.room.handle(r.gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "cat", to: squareCell(1, 0) } });
    // Leaving pc1's reach offers it Overwatch; it declines.
    const offer = r.gm.last("encounter_prompt")!;
    expect(offer.prompt.promptId).toBe("move_checkpoint:overwatch:pc1");
    r.room.handle(r.gmId, { type: "encounter_intent", intent: withChoices(offer.prompt.intent, { [offer.prompt.promptId]: "decline" }) });

    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(1, 0));
    expect(r.room.state.combatants.pc1!.current.hp).toBe(18);
  });

  test("Impale: the passed-through mech is pulled to the endpoint AND takes the Trample hit — read off where it stood before the pull", () => {
    // Draws: pc1's HULL save d20 (1), then the +1 Difficulty d6 (6) — a fail.
    const r = room({ dice: [1, 6, 99], overlay: { ...SEED_OVERLAY, [TRAMPLE_ID]: TRAMPLE, [IMPALE_ID]: IMPALE }, cs: [cataphract({}), playerMech("pc1", squareCell(3, 0))] });

    activateToward(r, `${IMPALE_ID}:0`, squareCell(8, 0));
    // Two landing cells tie beside the endpoint; the GM picks (7,1), off the walked line, so only the pre-pull position says pc1 was crossed.
    const tie = r.gm.last("encounter_prompt")!;
    expect(tie.prompt.promptId).toBe("place_adjacent:pc1");
    r.room.handle(r.gmId, { type: "encounter_intent", intent: withChoices(tie.prompt.intent, { "place_adjacent:pc1": "7,1" }) });

    expect(r.room.state.combatants.cat!.pos).toEqual(squareCell(8, 0));
    const pc1 = r.room.state.combatants.pc1!;
    expect(pc1.statuses.some((s) => s.name === "Grappled")).toBe(true);
    expect(pc1.pos).toEqual(squareCell(7, 1)); // pulled beside the Cataphract
    expect(pc1.current.hp).toBe(18);
  });

  test("control: a Cataphract without the Trample entry charges up to the occupant and deals nothing", () => {
    const r = room({ dice: [99], overlay: { ...SEED_OVERLAY, [CHARGE_ID]: CHARGE }, cs: [cataphract({ charge: true }), playerMech("pc1", squareCell(3, 0))] });
    expect(r.room.state.combatants.cat!.statuses.some((s) => s.name === "Trampling")).toBe(false);

    activateToward(r, `${CHARGE_ID}:0`, squareCell(8, 0));

    expect(r.room.state.combatants.pc1!.current.hp).toBe(20);
    expect(r.room.retainedLog().some((e) => e.kind === "trample_sweep_mark")).toBe(false);
  });
});
