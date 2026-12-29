/**
 * **An area fan-out trigger gets its own link** (`chained-resolution-sequence` 4.3). A Blast 1
 * Mortar catches B and C; B carries a test-authored automatic `on:"damage"` clause (Probe → Pinged,
 * the same shape `resolve.damageNotificationAttackHoles.test.ts` uses). The clause's steps sit
 * between B's and C's: bracketed as a `reaction` by B and a `resume` to A, C stays the attacker's
 * target, and the narrator tells the clause as its own sentence.
 */
import { expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";
import { diceInputSource, resolve } from "./resolve";
import { chainParts, narrateResolution } from "./narrate";
const BLAST: WeaponProfile = { id: "w_mortar", name: "Mortar", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }], ap: false, overkill: false, reliable: 0 };
const PROBE: OverlayEntry = { id: "Probe", effects: [{ kind: "triggered", on: "damage", effect: [{ op: "add_status", status: "Pinged", target: "self" }] }] };
function mech(id: string, x: number, st: string[] = []): Combatant {
  return { id, kind: "mech", name: id, base: { allegiance: id === "A" ? "pc" : "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [BLAST], maxStructure: 4 }, current: { hp: 20, heat: 0, structure: 4 }, statuses: st.map((name) => ({ name, expiry: { kind: "until_removed" as const } })), pos: squareCell(x, 0) };
}
test("B's on-damage clause is a reaction link between the two caught targets; C stays A's", () => {
  let s = emptyEncounter("e", "e");
  for (const c of [mech("A", 0), mech("B", 5, ["Probe"]), mech("C", 6)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  const r = resolve({ state: s, intent: { type: "request_attack", attacker: "A", target: { kind: "cell", cell: squareCell(5, 0) } as never, weapon: "w_mortar", accuracy: 0 }, input: diceInputSource(scriptedDiceSource([4, 4, 15, 15, 4, 4])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, Probe: PROBE }, interactive: false } });
  if (r.kind !== "resolved") throw new Error(r.kind);
  expect(r.steps.map((x) => (x.op === "link" ? `link:${x.cause}:${x.actor}` : `${x.op}:${(x as { target?: string }).target ?? ""}`))).toEqual([
    "to_hit:B",
    "damage:B",
    "hp_delta:B",
    "link:reaction:B",
    "status_add:B",
    "link:resume:A",
    "to_hit:C",
    "damage:C",
    "hp_delta:C",
  ]);
  expect(r.steps.find((x) => x.op === "link")).toMatchObject({ feature: { name: "Probe", carrier: "B" } });
  const [part] = chainParts(r.steps);
  expect(part!.steps.filter((x) => x.op === "to_hit").map((x) => (x.op === "to_hit" ? x.target : ""))).toEqual(["B", "C"]);
  const story = narrateResolution({ steps: r.steps, about: { actor: "A", weapon: { name: "Mortar", area: { kind: "blast", size: 1 } } } }).story;
  expect(story).toBe("A fires the Mortar (Blast 1) — B HIT 4, C HIT 4. Probe: B gains Pinged.");
});
