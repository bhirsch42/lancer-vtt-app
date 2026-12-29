/**
 * Entry test — `npcf_drone_barrage_hive` (Hive, base Tech, Quick Tech, +2/+4/+6), Core p.301: "[rules text omitted]
 *
 *
 *
 * ."
 *
 * The carrier is a REAL Hive off the purchased v3 fixture (the fielded `hangar-bay` SPINDLE is one);
 * the Tech feature rides `npcFeatureEffectIds`, and the attack goes through the real `resolve()` as
 * `request_attack{tech:true, weapon:"npcf_drone_barrage_hive:0"}`. The target's pick is the
 * `choose` prompt keyed on the target; the heading is the Hive's (`reactionToward`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { squareCell, type Combatant, type ForcedMoveStep, type StatusAddStep } from "@lancer-vtt/domain";
import { diceInputSource, enumerateActions, resolve, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock, type OverlayEntry, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_drone_barrage_hive";
const ACTION = `${ENTITY_ID}:0`;
const PROMPT = `${ENTITY_ID}:choice`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([v3]);
const hiveClass = (v3.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_hive")!;

const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

function hive(tier: 1 | 2 | 3 = 1): Combatant {
  const r = spawnNpc({ combatantId: "hive", npcClass: hiveClass, tier, compendium });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(0, 0) };
}

/** The PC target, E-Defense 8, at (5,5). */
const pc = (): Combatant => combatant("pc", { pos: squareCell(5, 5) });

function barrage(args: { dice: number[]; choices?: Record<string, string>; toward?: ReturnType<typeof squareCell>; o?: Record<string, OverlayEntry> }) {
  const intent = {
    type: "request_attack",
    attacker: "hive",
    target: { kind: "unit", id: "pc" },
    weapon: ACTION,
    tech: true,
    accuracy: 0,
    ...(args.choices ? { choices: args.choices } : {}),
    ...(args.toward ? { reactionToward: args.toward } : {}),
  } as RequestAttack;
  return resolve({ state: arena(hive(), pc()), intent, input: diceInputSource(scriptedDiceSource(args.dice)), actorId: "authority", effects: { overlay: args.o ?? overlay, interactive: true } });
}

const statuses = (r: Resolved) => r.steps.filter((s): s is StatusAddStep => s.op === "status_add" && s.target === "pc").map((s) => [s.status, s.expiry]);

describe("npcf_drone_barrage_hive — on a hit the target picks Immobilized + Impaired, or a 5-space move the Hive aims", () => {
  test("reachability: a real Hive carries the Tech feature in npcFeatureEffectIds, its attack frozen at +2/+4/+6, and its row resolves", () => {
    const h = hive();
    expect(h.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(h), combatantId: "hive", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
    expect(h.base.techAttackActions?.[ACTION]).toEqual({ activation: "quick_tech", attackBonus: 2 });
    expect(hive(3).base.techAttackActions?.[ACTION]?.attackBonus).toBe(6);
    expect(enumerateActions({ combatant: h, compendium, overlay }).find((d) => d.id === ACTION)).toMatchObject({ route: "attack", resolvable: true });
  });

  test("a hit asks the TARGET to choose", () => {
    const r = barrage({ dice: [15] });
    expect(r.kind).toBe("needs_decision");
    if (r.kind === "needs_decision") {
      expect(r.promptId).toBe(PROMPT);
      expect(r.who).toBe("pc");
    }
  });

  test("'status': Immobilized and Impaired until the end of the target's next turn", () => {
    const r = resolvedOrThrow(barrage({ dice: [15], choices: { [PROMPT]: "status" } }));
    const until = { kind: "turn", edge: "end", who: "target" };
    expect(statuses(r)).toEqual([
      ["Immobilized", expect.objectContaining(until)],
      ["Impaired", expect.objectContaining(until)],
    ]);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("'move': the Hive picks the heading and the target moves 5 that way, with the up-to-5 advisory; no status lands", () => {
    const asks = barrage({ dice: [15], choices: { [PROMPT]: "move" } });
    expect(asks.kind).toBe("needs_decision");
    if (asks.kind === "needs_decision") expect(asks.who).toBe("hive");
    const r = resolvedOrThrow(barrage({ dice: [15], choices: { [PROMPT]: "move" }, toward: squareCell(5, 0) }));
    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(move).toEqual({ op: "forced_move", target: "pc", from: squareCell(5, 5), to: squareCell(5, 0), distance: 5 });
    expect(statuses(r)).toEqual([]);
    expect(r.warnings.some((w) => w.startsWith("DRONE BARRAGE: RAW moves the target up to 5 spaces"))).toBe(true);
  });

  test("control: a miss asks nothing and lands nothing", () => {
    const r = resolvedOrThrow(barrage({ dice: [1] }));
    expect(statuses(r)).toEqual([]);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("control: without the entry a hit lands nothing", () => {
    const r = barrage({ dice: [15], o: SEED_OVERLAY });
    expect(r.kind === "resolved" ? statuses(r) : r.kind).toEqual([]);
  });
});
