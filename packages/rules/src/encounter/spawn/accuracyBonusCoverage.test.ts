/**
 * Every roll-time bonus in the base packs has a core-rulebook overlay entry (`rv2-accuracy-only-traits`).
 *
 * lancer-data writes "+1 Accuracy / +1 Difficulty on <HASE> checks and saves" and "+1 Accuracy on
 * tech attacks" as a compendium bonus with an `accuracy` term and no `val`. `applyBonus` skips it
 * (it shifts a roll, not a stat), so nothing applies it unless the core-rulebook pack authors an
 * entry under the carrier's overlay id. This walks the frames' traits, the core bonuses and the
 * talent ranks of every base pack and names each such bonus the shipped sidecar leaves unapplied,
 * or whose overlay applies it to another stat or with another sign than lancer-data's.
 *
 * A bonus keyed to a HASE stat counts even when it carries a `val`: no stat reads a `hull`/`agility`/
 * `systems`/`engineering` bonus id, so the Barbarossa's typoed Slow (`{ id: "agility", val: -1 }`)
 * would otherwise do nothing. Reserves carry the same shape but the app does not model reserves yet.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadBasePacks, loadPackFromZip } from "@lancer-vtt/compendium";
import { frameTraitEffectEntries } from "./effectFreeze";

type RawBonus = { id?: unknown; val?: unknown; accuracy?: unknown };

const HASE = new Set(["hull", "agility", "systems", "engineering"]);

function isRollTimeBonus(b: RawBonus): boolean {
  return b.accuracy != null || (typeof b.id === "string" && HASE.has(b.id));
}

function bonusesOf(x: unknown): RawBonus[] {
  const bonuses = (x as { bonuses?: unknown } | null)?.bonuses;
  return Array.isArray(bonuses) ? (bonuses as RawBonus[]) : [];
}

/** `[overlay id, bonus]` for every roll-time bonus a base-pack carrier holds. */
function rollTimeBonuses(): [string, RawBonus][] {
  const out: [string, RawBonus][] = [];
  for (const pack of loadBasePacks()) {
    for (const frame of pack.items.frame) {
      const f = frame as Record<string, unknown>;
      const traits = Array.isArray(f["traits"]) ? (f["traits"] as unknown[]) : [];
      for (const t of traits) {
        const id = frameTraitEffectEntries({ name: f["name"], traits: [t] })[0]?.id ?? `${String(f["id"])} (unnamed trait)`;
        for (const b of bonusesOf(t)) if (isRollTimeBonus(b)) out.push([id, b]);
      }
    }
    for (const cb of pack.items.core_bonus) {
      for (const b of bonusesOf(cb)) if (isRollTimeBonus(b)) out.push([cb.id, b]);
    }
    for (const talent of pack.items.talent) {
      const ranks = (talent as { ranks?: unknown }).ranks;
      if (!Array.isArray(ranks)) continue;
      ranks.forEach((r, i) => {
        for (const b of bonusesOf(r)) if (isRollTimeBonus(b)) out.push([`${talent.id}:${i + 1}`, b]);
      });
    }
  }
  return out;
}

const SIDECAR = join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar");
const V3_LCP = join(import.meta.dir, "../../../../compendium/test/fixtures/lancer-npc-data-v3.lcp");

/**
 * NPC features whose roll-time bonus is not authored yet, each with its reason. An entry for one of
 * these would clear the feature's GM marker while its other clauses stay unautomated.
 */
const NPC_UNAUTHORED: ReadonlyMap<string, string> = new Map([
  ["npcf_kai_bioplating_assassin", "its climbing, swimming and jumping are unautomated (`npc-gaps` Phase 4.2, Assassin)"],
]);

/** `[feature id, bonus]` for every roll-time bonus a v3 NPC feature holds (`npc-gaps` 1.4). */
function npcRollTimeBonuses(): [string, RawBonus][] {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  return (pack.items.npc_feature as { id: string; bonuses?: unknown }[]).flatMap((f) => bonusesOf(f).filter(isRollTimeBonus).map((b): [string, RawBonus] => [f.id, b]));
}

const shippedEntries = new Set(
  (JSON.parse(readFileSync(join(SIDECAR, "manifest.json"), "utf8")) as { entries: string[] }).entries,
);

type OverlayEffect = { kind?: string; match?: Record<string, unknown>; mod?: Record<string, unknown> };

function overlayEffects(id: string): OverlayEffect[] {
  return (JSON.parse(readFileSync(join(SIDECAR, "overlay", `${id}.json`), "utf8")) as { effects: OverlayEffect[] }).effects;
}

/**
 * Whether the shipped overlay applies `b` with lancer-data's stat and sign: a HASE bonus as a
 * `saveCheckBonus` of its `accuracy` (or, for the typoed `val` carriers, its `val`) scoped to that
 * stat; a `tech_attack` bonus as a tech-attack `attackerAccuracy`.
 */
function appliesBonus(effects: OverlayEffect[], b: RawBonus): boolean {
  const amount = b.accuracy ?? b.val;
  return effects.some((e) => {
    if (e.kind !== "modifier" || !e.mod) return false;
    if (typeof b.id === "string" && HASE.has(b.id)) {
      const scope = e.mod["saveScope"] as { stat?: unknown } | undefined;
      return scope?.stat === b.id && e.mod["saveCheckBonus"] === amount;
    }
    if (b.id === "tech_attack") {
      return e.match?.["family"] === "attack" && e.match?.["tech"] === true && e.mod["attackerAccuracy"] === amount;
    }
    if (b.id === "melee") {
      return e.match?.["family"] === "attack" && e.match?.["ranged"] === false && e.match?.["tech"] === false && e.mod["attackerAccuracy"] === amount;
    }
    return false;
  });
}

describe("roll-time compendium bonuses", () => {
  test("the base packs still carry the accuracy-only bonuses this guards (the walk finds them)", () => {
    const ids = rollTimeBonuses().map(([id]) => id);
    expect(ids).toContain("goblin_fragile");
    expect(ids).toContain("barbarossa_slow");
    expect(ids).toContain("cb_gyges_frame");
  });

  test("each one has a core-rulebook overlay entry that applies it at roll time", () => {
    const missing = rollTimeBonuses()
      .filter(([id]) => !shippedEntries.has(id))
      .map(([id, b]) => `${id} ${JSON.stringify(b)}`);
    expect(missing).toEqual([]);
  });

  test("each entry applies its bonus with lancer-data's stat and sign", () => {
    const wrong = rollTimeBonuses()
      .filter(([id]) => shippedEntries.has(id))
      .filter(([id, b]) => !appliesBonus(overlayEffects(id), b))
      .map(([id, b]) => `${id} ${JSON.stringify(b)} -> ${JSON.stringify(overlayEffects(id))}`);
    expect(wrong).toEqual([]);
  });

  test("each v3 NPC feature's roll-time bonus has an entry that applies it, or a stated reason it has none", () => {
    const bonuses = npcRollTimeBonuses();
    expect(bonuses.map(([id]) => id)).toContain("npcf_fortress_operator");
    const missing = bonuses.filter(([id]) => !shippedEntries.has(id) && !NPC_UNAUTHORED.has(id)).map(([id, b]) => `${id} ${JSON.stringify(b)}`);
    expect(missing).toEqual([]);
    const wrong = bonuses.filter(([id]) => shippedEntries.has(id)).filter(([id, b]) => !appliesBonus(overlayEffects(id), b)).map(([id, b]) => `${id} ${JSON.stringify(b)}`);
    expect(wrong).toEqual([]);
    for (const id of NPC_UNAUTHORED.keys()) expect([id, shippedEntries.has(id)]).toEqual([id, false]);
  });

  test("a Systems-save trait also gives tech attacks against its carrier the same Difficulty (the half lancer-data's bonus does not encode)", () => {
    const wrong = npcRollTimeBonuses()
      .filter(([id, b]) => b.id === "systems" && shippedEntries.has(id))
      .filter(([id, b]) => !overlayEffects(id).some((e) => e.kind === "modifier" && e.match?.["tech"] === true && e.mod?.["targetAccuracy"] === -(b.accuracy as number)))
      .map(([id]) => id);
    expect(wrong).toEqual([]);
  });
});
