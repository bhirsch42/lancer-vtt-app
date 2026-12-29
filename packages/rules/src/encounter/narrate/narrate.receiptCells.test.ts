/**
 * The receipt's structured cells (`comms-attack-reaction-cards` 2.2): `narrateResolution({
 * structured: true })` adds a `value` (the right-hand running number) and a `detail` (the
 * unpadded explanation) to every row that ends on a number, so a card can lay the receipt out as a
 * label / explanation / number grid without splitting `text` on its baked padding. The pins here:
 * the structured rows are the default rows PLUS those two cells (so `text`, and the CLI that
 * prints it, cannot move), and the cells hold the numbers the record holds.
 */
import { describe, expect, test } from "bun:test";
import type { CombatantId, ResolvedStep } from "@lancer-vtt/domain";
import { narrateResolution, type ReceiptRow } from "./narrate";
import {
  REAL_ACCURATE_ABOUT,
  REAL_ACCURATE_STEPS,
  REAL_BARRAGE_OPENER_ABOUT,
  REAL_BARRAGE_OPENER_STEPS,
  REAL_BOMBARD_ABOUT,
  REAL_BOMBARD_STEPS,
  REAL_DESTRUCTION_STEPS,
  REAL_INVADE_ABOUT,
  REAL_INVADE_STEPS,
  REAL_MORTAR_ABOUT,
  REAL_MORTAR_BLAST_STEPS,
  REAL_UNARMED_ABOUT,
} from "./narrate.fixtures";

const NAMES: Record<string, string> = { atk: "Attacker", atk2: "Atk2", def: "Defender", t1: "Tgt One", t2: "Tgt Two", t3: "Tgt Three" };
const names = (id: CombatantId) => NAMES[id] ?? id;

const FIXTURES = [
  ["Barrage opener", REAL_BARRAGE_OPENER_STEPS, REAL_BARRAGE_OPENER_ABOUT],
  ["Variable Sword", REAL_ACCURATE_STEPS, REAL_ACCURATE_ABOUT],
  ["Bombard (flat damage)", REAL_BOMBARD_STEPS, REAL_BOMBARD_ABOUT],
  ["Mortar Blast (area)", REAL_MORTAR_BLAST_STEPS, REAL_MORTAR_ABOUT],
  ["Invade (tech)", REAL_INVADE_STEPS, REAL_INVADE_ABOUT],
  ["destruction (save)", REAL_DESTRUCTION_STEPS, REAL_UNARMED_ABOUT],
] as const;

const strip = ({ value: _v, detail: _d, accuracy: _a, noChange: _n, ...rest }: ReceiptRow): ReceiptRow => rest;

describe("narrateResolution({ structured: true }) — the receipt's value/detail cells", () => {
  for (const [label, steps, about] of FIXTURES) {
    test(`${label}: the structured rows are the default rows plus cells — text is untouched`, () => {
      const plain = narrateResolution({ steps, about, names });
      const structured = narrateResolution({ steps, about, names, structured: true });
      expect(structured!.receipt.map(strip)).toEqual(plain!.receipt);
      expect(structured!.story).toBe(plain!.story);
      // The default output carries no cells at all (the golden tests pin it whole).
      expect(plain!.receipt.some((r) => "value" in r || "detail" in r || "accuracy" in r || "noChange" in r)).toBe(false);
      for (const row of structured!.receipt) {
        // Both cells or neither, and the number is the one the row's text lands on.
        expect({ row: row.text, both: (row.value === undefined) === (row.detail === undefined) }).toEqual({ row: row.text, both: true });
        if (row.value !== undefined) expect({ row: row.text, has: row.text.includes(row.value) }).toEqual({ row: row.text, has: true });
      }
    });
  }

  test("a REAL Barrage opener through armor 1: TO HIT / DAMAGE / ARMOR carry their numbers, RESULT carries none", () => {
    const rows = narrateResolution({ steps: REAL_BARRAGE_OPENER_STEPS, about: REAL_BARRAGE_OPENER_ABOUT, names, structured: true })!.receipt;
    expect(rows.map((r) => ({ label: r.label, value: r.value, detail: r.detail }))).toEqual([
      { label: "BARRAGE", value: undefined, detail: undefined },
      { label: "TO HIT", value: "18", detail: "d20 15 + 3 attack bonus beats Evasion 8" },
      { label: "DAMAGE", value: "5", detail: "Assault Rifle 1d6 kinetic   [5]" },
      { label: "ARMOR", value: "4", detail: "Tgt One armor 1, Assault Rifle 5 →" },
      { label: "RESULT", value: undefined, detail: undefined },
    ]);
  });

  test("a RESIST row lands on the post-resistance figure", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
      { op: "damage", dtype: "kinetic", dice: [5], sides: 6, bonus: 0, preMitigation: 5, ap: false, armor: 0, resisted: true, final: 3, crit: false, target: "def", source: { kind: "weapon", name: "Rifle" } },
      { op: "hp_delta", target: "def", delta: -3 },
    ];
    const resist = narrateResolution({ steps, about: { actor: "atk", weapon: { name: "Rifle" } }, names, structured: true })!.receipt.find((r) => r.label === "RESIST");
    expect(resist).toEqual({ label: "RESIST", text: "Defender resists kinetic   5 → 3", value: "3", detail: "Defender resists kinetic 5 →" });
  });

  test("a rolled SAVE lands on its total", () => {
    const save = narrateResolution({ steps: REAL_DESTRUCTION_STEPS, about: REAL_UNARMED_ABOUT, names, structured: true })!.receipt.find((r) => r.label === "SAVE");
    expect({ value: save?.value, detail: save?.detail }).toEqual({ value: "4", detail: "Defender Hull save d20 4 short of DC 11 — FAIL" });
  });

  test("an accuracy provenance sub-row carries its signed net and each named source (3.2)", () => {
    const rows = narrateResolution({ steps: REAL_ACCURATE_STEPS, about: REAL_ACCURATE_ABOUT, names, structured: true })!.receipt;
    const prov = rows.find((r) => r.sub === true && r.text.includes("net"));
    expect(prov?.accuracy).toEqual({ net: 1, sources: ["Accurate +1"] });
  });

  test("a Difficulty net is negative, and a named cover source is one source (3.2)", () => {
    const steps: ResolvedStep[] = [
      {
        op: "to_hit", attacker: "atk", target: "def", d20: 9, accuracy: -2, bonus: 0, total: 7, vs: "evasion", defense: 8, result: "miss", cover: "soft",
        statusAccuracy: { intent: 0, attacker: 0, target: -1, cover: -1 },
        accuracyContributions: [{ name: "Impaired", carrier: "atk", side: "attacker", value: -1 }],
      },
    ];
    const prov = narrateResolution({ steps, about: { actor: "atk", weapon: { name: "Rifle" } }, names, structured: true })!.receipt.find((r) => r.accuracy !== undefined);
    expect(prov?.accuracy).toEqual({ net: -2, sources: ["Impaired −1", "soft cover −1"] });
  });

  test("a RESIST row whose halving changed nothing (1 → 1) is flagged noChange; a real halving is not (settled item 9)", () => {
    const resisted = (pre: number, final: number): ResolvedStep[] => [
      { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
      { op: "damage", dtype: "kinetic", dice: [pre], sides: 6, bonus: 0, preMitigation: pre, ap: false, armor: 0, resisted: true, final, crit: false, target: "def", source: { kind: "weapon", name: "Rifle" } },
      { op: "hp_delta", target: "def", delta: -final },
    ];
    const resistOf = (steps: ResolvedStep[]) => narrateResolution({ steps, about: { actor: "atk", weapon: { name: "Rifle" } }, names, structured: true })!.receipt.find((r) => r.label === "RESIST");
    expect(resistOf(resisted(1, 1))?.noChange).toBe(true);
    expect(resistOf(resisted(5, 3))?.noChange).toBeUndefined();
  });
});
