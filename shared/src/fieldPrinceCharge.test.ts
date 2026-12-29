/**
 * `scripts/field-prince-charge.ts` — the one-shot migration that gives landing-zone's Prince
 * (`boss-prince`, Elite Cataphract T1) the optional feature Charge without respawning him. It
 * lives here because `scripts/` is in no test shard. The Prince fixture is a real spawn against
 * the v3 NPC fixture pack, aged to the live Prince's older freeze; no prod data.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "../../packages/compendium/src";
import { emptyEncounter, loadEncounter } from "../../packages/domain/src/encounter/migrate";
import { spawnNpc, type NpcClassBlock } from "../../packages/rules/src/encounter/spawn/npc";
import { CHARGE_ID, fieldPrinceCharge } from "../../scripts/field-prince-charge";

type Obj = Record<string, any>;

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);

/**
 * The Prince as the live world holds him: spawned without Charge by an older freeze (no
 * `FrozenNpcFeature.id`, no weapon `eitherMode`/`mount`), mid-fight (1 HP, Engaged, placed).
 */
function prince(): Obj {
  const npcClass = compendium.getById("npc_class", "npcc_cataphract") as NpcClassBlock;
  const r = spawnNpc({ combatantId: "boss-prince", npcClass, tier: 1, compendium, templateIds: ["npct_elite"] });
  if (!r.ok) throw new Error(r.error);
  const c = structuredClone(r.value) as Obj;
  c.base.npcFeatures = c.base.npcFeatures.map(({ id: _id, ...f }: Obj) => f);
  c.base.weapons = c.base.weapons.map(({ eitherMode: _e, mount: _m, ...w }: Obj) => w);
  return { ...c, current: { ...c.current, hp: 1 }, statuses: [{ name: "Engaged", expiry: { kind: "until_removed" } }], pos: { grid: "square", x: 12, y: 20 } };
}

function file(p: Obj = prince()): Obj {
  const state: Obj = { ...emptyEncounter("landing-zone", "landing-zone", "2d-square"), mapRadius: 20 };
  const other = { ...prince(), id: "wave-other" };
  const combatants = { "boss-prince": p, "wave-other": other };
  return { state: { ...state, combatants, order: Object.keys(combatants) } };
}

const CHARGE_AFFORDANCE = { key: `${CHARGE_ID}:0`, source: { kind: "granted", itemId: CHARGE_ID, index: 0 }, recharge: 5, name: "Charge" };

describe("fieldPrinceCharge", () => {
  test("appends exactly Charge's feature row, effect id and affordance, and nothing else changes", () => {
    const before = file();
    const r = fieldPrinceCharge(before, compendium);
    if (r.kind !== "fielded") throw new Error(JSON.stringify(r));
    expect(r.delta.map((d) => d.key)).toEqual(["npcFeatures", "npcFeatureEffectIds", "affordances"]);

    const was = before.state.combatants["boss-prince"];
    const after = r.file.state.combatants as Obj;
    const now = after["boss-prince"];
    expect(now.base.affordances).toEqual([...was.base.affordances, CHARGE_AFFORDANCE]);
    expect(now.base.npcFeatureEffectIds).toEqual([...was.base.npcFeatureEffectIds, CHARGE_ID]);
    // The older rows keep their older shape; only the appended Charge row carries today's `id`.
    expect(now.base.npcFeatures.slice(0, -1)).toEqual(was.base.npcFeatures);
    expect(now.base.npcFeatures.at(-1)).toMatchObject({ id: CHARGE_ID, name: "Charge", type: "Trait", tags: [{ id: "tg_recharge", val: 5 }] });
    // Every other base field is untouched, even where today's freeze would write it differently.
    const { npcFeatures: _f, npcFeatureEffectIds: _e, affordances: _a, ...restNow } = now.base;
    const { npcFeatures: _f2, npcFeatureEffectIds: _e2, affordances: _a2, ...restWas } = was.base;
    expect(restNow).toEqual(restWas);
    expect(now.base.weapons[0].eitherMode).toBeUndefined();
    expect({ ...now, base: undefined }).toEqual({ ...was, base: undefined });
    expect(after["wave-other"]).toEqual(before.state.combatants["wave-other"]);
    expect({ ...r.file.state, combatants: undefined }).toEqual({ ...before.state, combatants: undefined });

    const loaded = loadEncounter(r.file.state, "landing-zone");
    expect(loaded.ok && loaded.value.combatants["boss-prince"]!.base.affordances?.map((a) => a.key)).toEqual(["npcf_impale_cataphract:0", `${CHARGE_ID}:0`]);
  });

  test("is idempotent: a fielded file is reported as already done", () => {
    const r = fieldPrinceCharge(file(), compendium);
    if (r.kind !== "fielded") throw new Error("expected fielded");
    expect(fieldPrinceCharge(r.file, compendium)).toEqual({ kind: "already" });
  });

  test("refuses anything unexpected, naming each problem", () => {
    const p = prince();
    const withBase = (patch: Obj) => file({ ...p, base: { ...p.base, ...patch } });
    const cases: [Obj, string][] = [
      [{ ...file(), state: { ...file().state, combatants: { "wave-other": prince() } } }, "boss-prince: missing"],
      [file({ ...p, tier: 2 }), "tier is 2, expected 1"],
      [file({ ...p, templateIds: ["npct_elite", "npct_veteran"] }), "templateIds is"],
      [file({ ...p, sourceRef: "npcc_assault" }), `sourceRef is "npcc_assault"`],
      [withBase({ affordances: [{ ...p.base.affordances[0], recharge: 4 }] }), "base.affordances: the Prince's"],
      [withBase({ npcFeatureEffectIds: [...p.base.npcFeatureEffectIds, CHARGE_ID] }), "half-fielded"],
      [{ nope: true }, "not an encounter snapshot"],
    ];
    for (const [input, message] of cases) {
      const r = fieldPrinceCharge(input, compendium);
      expect(r.kind).toBe("refused");
      expect(r.kind === "refused" && r.errors.join("\n")).toContain(message);
    }
  });
});
