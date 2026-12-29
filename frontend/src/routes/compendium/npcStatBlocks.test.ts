/**
 * Phase 3 — the weapon block (3.1), the tier selector + the scalar-stat defect (3.2), and the
 * deployables block promoted out of the Phase 4 tail (3.4). Driven over the REAL shipped packs.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip, type Pack } from "@lancer-vtt/compendium";
import { CompendiumSource } from "./compendiumData";
import { buildDetail, type Detail } from "./compendiumView";
import { NPC_TIERS, type NpcTier } from "../../lib/npcTierText";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures");
const packOf = (f: string): Pack => loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, f))));
const v3Pack = packOf("lancer-npc-data-v3.lcp");
const v2Pack = packOf("lancer-core-npcs-v2.lcp");
const v3 = new CompendiumSource(new Compendium([v3Pack]));
const v2 = new CompendiumSource(new Compendium([v2Pack]));

function detail(source: CompendiumSource, ref: { type: "npc_class" | "npc_feature"; id: string }, tier: NpcTier = 1): Detail {
  const d = buildDetail(source, ref, tier);
  if (!d) throw new Error(`no detail for ${ref.type}/${ref.id}`);
  return d;
}
/** Curried shorthands — the ref bag above keeps the helper inside the 3-param lint. */
const feat = (source: CompendiumSource, id: string, tier: NpcTier = 1): Detail =>
  detail(source, { type: "npc_feature", id }, tier);
const cls = (source: CompendiumSource, id: string, tier: NpcTier = 1): Detail =>
  detail(source, { type: "npc_class", id }, tier);

// ---- 3.1 — the weapon stat block -------------------------------------------------------

describe("3.1 — weapon features render their stat block", () => {
  test("the Ace's MISSILE LAUNCHER reads its printed numbers, and the tier moves them", () => {
    // The tracker's own acceptance case: Main Launcher, +1/+2/+3 attack, 4/6/8 Explosive,
    // Range 10 / Blast 1. Numbers come from the pack, never hand-typed (decisions/0122).
    const w1 = feat(v3, "npcf_missile_launcher_ace").npcWeapon!;
    expect(w1.weaponType).toBe("Main Launcher");
    expect(w1.attackBonus).toBe("+1");
    expect(w1.damage).toEqual([{ type: "Explosive", value: "4", aoe: undefined, ap: undefined, save: undefined, saveHalf: undefined }]);
    expect(w1.range.map((r) => r.label)).toEqual(["Range 10", "Blast 1"]);

    const w3 = feat(v3, "npcf_missile_launcher_ace", 3).npcWeapon!;
    expect(w3.attackBonus).toBe("+3");
    expect(w3.damage[0]?.value).toBe("8");
    // The range bands do NOT scale — asserting they hold is what makes the tier claim specific.
    expect(w3.range.map((r) => r.label)).toEqual(["Range 10", "Blast 1"]);
  });

  test("BOTH per-tier damage key spellings are read — v2 `damage[].damage`, v3 `damage[].val`", () => {
    // Finding 2. Neither pack carries the other's spelling, so reading one silently drops every
    // weapon's damage in the other pack with no error anywhere.
    const v2Launcher = feat(v2, "npcf_missile_launcher_ace").npcWeapon!;
    const v3Launcher = feat(v3, "npcf_missile_launcher_ace").npcWeapon!;
    expect(v2Launcher.damage[0]).toMatchObject({ type: "Explosive", value: "4" });
    expect(v3Launcher.damage[0]).toMatchObject({ type: "Explosive", value: "4" });
    // And the raw records really do differ, so the assertion above is not passing by coincidence.
    const raw2 = v2Pack.items.npc_feature.find((f) => f.id === "npcf_missile_launcher_ace") as Record<string, unknown>;
    const raw3 = v3Pack.items.npc_feature.find((f) => f.id === "npcf_missile_launcher_ace") as Record<string, unknown>;
    expect(Object.keys((raw2.damage as Record<string, unknown>[])[0]!)).toContain("damage");
    expect(Object.keys((raw3.damage as Record<string, unknown>[])[0]!)).toContain("val");
  });

  test("EVERY weapon feature in both packs resolves damage — no silent drop from the key split", () => {
    // The sweep behind the two-record case above: if either spelling were unhandled, roughly half
    // of one pack's weapons would come back with an empty damage list and nothing would error.
    for (const [label, source, pack] of [["v2", v2, v2Pack], ["v3", v3, v3Pack]] as const) {
      const weapons = pack.items.npc_feature.filter((f) => {
        const dmg = (f as { damage?: unknown }).damage;
        return Array.isArray(dmg) ? dmg.length > 0 : dmg !== undefined;
      });
      expect(weapons.length).toBeGreaterThan(40);
      for (const f of weapons) {
        const w = feat(source, f.id).npcWeapon;
        const resolved = (w?.damage ?? []).every((dm) => dm.value !== "");
        expect({ label, id: f.id, damage: (w?.damage ?? []).length > 0 && resolved })
          .toEqual({ label, id: f.id, damage: true });
      }
    }
  });

  test("a non-weapon feature gets no weapon block at all", () => {
    // Returning undefined rather than an empty block is what stops a WEAPON header appearing on
    // every Trait in the archive.
    expect(feat(v3, "npcf_strafe_ace").npcWeapon).toBeUndefined();
  });

  test("on-hit prose renders from all three shapes the packs use", () => {
    // v2 writes a plain string, v3 an object under `.detail`, and one record a list of named
    // clauses. Reading one shape blanks the others.
    const v3Objects = v3Pack.items.npc_feature.filter((f) => {
      const oh = (f as { on_hit?: unknown }).on_hit;
      return oh !== null && typeof oh === "object" && !Array.isArray(oh);
    });
    expect(v3Objects.length).toBe(9);
    for (const f of v3Objects) {
      expect({ id: f.id, onHit: !!feat(v3, f.id).npcWeapon?.onHitHtml })
        .toEqual({ id: f.id, onHit: true });
    }
    // v2's non-empty strings reach the same field.
    const v2Strings = v2Pack.items.npc_feature.filter((f) => {
      const oh = (f as { on_hit?: unknown }).on_hit;
      return typeof oh === "string" && oh !== "";
    });
    expect(v2Strings.length).toBeGreaterThan(0);
    for (const f of v2Strings) {
      expect({ id: f.id, onHit: !!feat(v2, f.id).npcWeapon?.onHitHtml })
        .toEqual({ id: f.id, onHit: true });
    }
  });
});

// ---- 3.2 — the scalar-stat defect ------------------------------------------------------

describe("3.2 — the stat array shows every stat, scalar or arrayed", () => {
  /** The 14 stats both packs carry on every class. */
  const EXPECTED = [
    "HP", "ARMOR", "EVADE", "E-DEF", "HEAT", "SPEED", "SENSORS",
    "SAVE", "SIZE", "ACTIVATIONS", "HULL", "AGI", "SYS", "ENG",
  ];

  test("every class in BOTH packs renders all 14 stats, at every tier", () => {
    // The guard the foreman asked for. Before this, `npcStatArray` skipped any non-array value,
    // which is invisible on v2 (it arrays everything) and severe on v3 (it collapses
    // tier-invariant stats to scalars): `activations` was hidden on 33/33 v3 classes and `hp` on
    // 8/33. This is a defect that existed silently, so it needs a test that fails loudly.
    for (const [label, source, pack] of [["v2", v2, v2Pack], ["v3", v3, v3Pack]] as const) {
      for (const c of pack.items.npc_class) {
        for (const tier of NPC_TIERS) {
          const labels = (cls(source, c.id, tier).npcStats ?? []).map((r) => r.k);
          expect({ label, id: c.id, tier, missing: EXPECTED.filter((k) => !labels.includes(k)) })
            .toEqual({ label, id: c.id, tier, missing: [] });
        }
      }
    }
  });

  test("the Ace's six formerly-hidden scalar stats now render, with their real values", () => {
    // Named explicitly because these are the exact rows a reader was missing on the live pack.
    const rows = new Map((cls(v3, "npcc_ace").npcStats ?? []).map((r) => [r.k, r]));
    expect(rows.get("ARMOR")?.v).toBe("0");
    expect(rows.get("HEAT")?.v).toBe("8");
    expect(rows.get("SENSORS")?.v).toBe("10");
    expect(rows.get("HULL")?.v).toBe("-2");
    expect(rows.get("SIZE")?.v).toBe("1");
    expect(rows.get("ACTIVATIONS")?.v).toBe("1");
    // ARMOR 0 is the one that matters most: a reader that treated 0 as "absent" would drop it,
    // and 0 armor is a real, load-bearing number in a fight.
    expect(rows.get("ARMOR")).toBeDefined();
  });

  test("a scalar stat is tier-INVARIANT and marked as such; an arrayed one varies", () => {
    for (const tier of NPC_TIERS) {
      const rows = new Map((cls(v3, "npcc_ace", tier).npcStats ?? []).map((r) => [r.k, r]));
      expect(rows.get("HEAT")?.v).toBe("8");
      expect(rows.get("HEAT")?.varies).toBe(false);
    }
    expect(cls(v3, "npcc_ace", 1).npcStats!.find((r) => r.k === "HP")!.v).toBe("10");
    expect(cls(v3, "npcc_ace", 3).npcStats!.find((r) => r.k === "HP")!.v).toBe("14");
    expect(cls(v3, "npcc_ace").npcStats!.find((r) => r.k === "HP")!.varies).toBe(true);
  });

  /**
   * The one place the two packs genuinely print different numbers, measured rather than assumed:
   * 1 disagreeing cell out of 1386 (33 classes x 3 tiers x 14 stats). It is Massif errata between
   * pack versions, not a reader bug — v3 is the newer pack (2.0.4 vs 1.0.5) AND the one that wins
   * the id collision in the live compendium (item 1.1), so **16 is the value a reader sees**.
   * `decisions/0122` puts the packs in charge of numbers, so this is recorded, not reconciled.
   */
  const KNOWN_ERRATA = new Map([["npcc_scout|3|E-DEF", { v2: "18", v3: "16" }]]);

  test("the two packs agree on every class stat at every tier, except one known erratum", () => {
    // v2 and v3 print the same stat block for the same class in DIFFERENT storage shapes — v2
    // arrays everything, v3 collapses the tier-invariant ones. So agreeing across 1385 of 1386
    // cells is an independent check on the scalar reader that hand-types no number, which is what
    // `decisions/0122` requires. A broken reader would not miss by one cell; it would miss by
    // hundreds, or by whole rows going absent.
    const disagreements: string[] = [];
    let compared = 0;
    for (const c of v3Pack.items.npc_class) {
      if (!v2Pack.items.npc_class.some((o) => o.id === c.id)) continue;
      for (const tier of NPC_TIERS) {
        const asMap = (source: CompendiumSource): Record<string, string> =>
          Object.fromEntries((cls(source, c.id, tier).npcStats ?? []).map((r) => [r.k, r.v]));
        const [m2, m3] = [asMap(v2), asMap(v3)];
        for (const k of new Set([...Object.keys(m2), ...Object.keys(m3)])) {
          compared += 1;
          if (m2[k] === m3[k]) continue;
          const key = `${c.id}|${tier}|${k}`;
          const known = KNOWN_ERRATA.get(key);
          if (known && known.v2 === m2[k] && known.v3 === m3[k]) continue;
          disagreements.push(`${key}: v2=${m2[k]} v3=${m3[k]}`);
        }
      }
    }
    expect(disagreements).toEqual([]);
    // Non-vacuity: the sweep must actually have compared the full grid.
    expect(compared).toBe(1386);
  });

  test("the known erratum is still exactly what it was measured to be", () => {
    // Pinned separately so the allowance above cannot quietly widen: if Massif reconciles the two
    // packs, or the disagreement moves, this fails and the entry gets re-examined rather than
    // sitting there excusing a different defect.
    expect(cls(v2, "npcc_scout", 3).npcStats!.find((r) => r.k === "E-DEF")!.v).toBe("18");
    expect(cls(v3, "npcc_scout", 3).npcStats!.find((r) => r.k === "E-DEF")!.v).toBe("16");
  });

  test("`npcTier` reports the tier the record was built at", () => {
    for (const tier of NPC_TIERS) {
      expect(cls(v3, "npcc_ace", tier).npcTier).toBe(tier);
      expect(feat(v3, "npcf_strafe_ace", tier).npcTier).toBe(tier);
    }
  });
});

// ---- 3.4 — deployables -----------------------------------------------------------------

describe("3.4 — deployables render (promoted out of the Phase 4 tail)", () => {
  const deployableOnly = v3Pack.items.npc_feature.filter((f) => {
    const r = f as Record<string, unknown>;
    return (
      Array.isArray(r.deployables) &&
      !r.effect && !r.description && !r.actions && !r.active_effects &&
      !r.weapon_type && !r.damage && !r.range && !r.attack_bonus && !r.on_hit
    );
  });

  test("the 13 features whose ENTIRE content is a deployable now render a body", () => {
    expect(deployableOnly).toHaveLength(13);
    for (const f of deployableOnly) {
      const d = feat(v3, f.id);
      const deps = d.npcDeployables ?? [];
      expect({ id: f.id, deployables: deps.length > 0 }).toEqual({ id: f.id, deployables: true });
      // Not just present — carrying something a reader can use.
      const usable = deps.some((dep) => dep.name || dep.detailHtml || dep.stats.length > 0 || dep.weapon);
      expect({ id: f.id, usable }).toEqual({ id: f.id, usable: true });
    }
  });

  test("the Hardlight Wall reads its own stat line, including its non-numeric size", () => {
    const dep = feat(v3, "npcf_hardlight_cover_system_aegis").npcDeployables![0]!;
    expect(dep.name).toBe("Hardlight Wall");
    expect(dep.activation).toBe("Quick");
    expect(dep.detailHtml).toContain("hardlight wall");
    // `size_special` is prose ("Line 3") and is the honest value for a wall, which has an extent
    // rather than a footprint — it must not be dropped in favour of a missing numeric size.
    expect(dep.stats.find((st) => st.label === "SIZE")?.value).toBe("Line 3");
  });

  test("a deployable's own stats are tier-resolved", () => {
    const at = (tier: NpcTier): string | undefined =>
      feat(v3, "npcf_deployable_turret_engineer", tier)
        .npcDeployables?.[0]?.stats.find((st) => st.label === "HP")?.value;
    const [t1, t3] = [at(1), at(3)];
    expect(t1).toBeTruthy();
    expect(t3).toBeTruthy();
    expect(t1).not.toBe(t3);
  });

  test("a feature that deploys nothing gets no deployables block", () => {
    expect(feat(v3, "npcf_strafe_ace").npcDeployables).toBeUndefined();
  });
});

// ---- 4.1 — the long tail, scoped by measurement --------------------------------------

/**
 * Phase 4 turned out to be small, and that is the finding rather than a shortfall.
 *
 * Driving every remaining unrendered field against the prose the sheet already prints showed that
 * **almost the entire tail is a structured RESTATEMENT of rules text that renders**, not missing
 * content: `bonuses:[{deploy_count:1}]` beside "can print two separate cubes at a time, instead of
 * one"; `add_status:[{lockon}]` beside "also receive Lock On"; `added_damage:[{Kinetic,4}]` +
 * `added_tags:[tg_ap,tg_loading]` beside "become AP and deal +4 kinetic damage… as though it was
 * Loading"; `add_other:[{hp,1d6,self}]` beside "regain 1d6 HP"; v2's `override:{size:4}` beside
 * "The Ship is Size 4"; `immunity:[…]` beside "has Immunity to Impaired and Slowed". Those fields
 * are what the ENGINE consumes; the prose is what the reader consumes, and they are the same rule.
 * Rendering them would have duplicated the body across most of the pack while looking like parity.
 *
 * Three things were genuinely unrendered, and only those are built.
 */
describe("4.1 — the three genuine gaps in the long tail", () => {
  test("a class's one-line `info.terse` renders — it is not a restatement of flavor/tactics", () => {
    // Measured: terse is a literal substring of flavor+tactics on 1 of 33 classes, so on 32 it is
    // content the sheet had no other way to show.
    expect(cls(v3, "npcc_ace").npcTerse).toBe("Fast and evasive striker that can deal consistent damage.");
    const missing = v3Pack.items.npc_class.filter((c) => !cls(v3, c.id).npcTerse);
    expect(missing.map((c) => c.id)).toEqual([]);
    // v2 ships no `terse`, so its classes correctly have none — this must not invent one.
    expect(cls(v2, "npcc_ace").npcTerse).toBeUndefined();
  });

  test("a template's `caveat` and `tactics` render — real rules text with no other home", () => {
    const commander = buildDetail(v3, { type: "npc_template", id: "npct_commander" }, 1)!;
    expect(commander.npcCaveatHtml).toContain("do not function");
    // It carries inline markup, so it must go through the prose path rather than a text node.
    expect(commander.npcCaveatHtml).toContain("<b>");
    const ultra = buildDetail(v3, { type: "npc_template", id: "npct_ultra" }, 1)!;
    expect(ultra.npcTacticsHtml).toContain("Ultras are powerful enemies");
    // A template with neither gets neither — no empty sections.
    const grunt = buildDetail(v3, { type: "npc_template", id: "npct_grunt" }, 1)!;
    expect(grunt.npcCaveatHtml).toBeUndefined();
    expect(grunt.npcTacticsHtml).toBeUndefined();
  });

  test("`mod` renders as a navigable cross-link to the feature it modifies", () => {
    const chaff = feat(v3, "npcf_chaff_launchers_ace");
    expect(chaff.npcModifies).toMatchObject({
      type: "npc_feature",
      id: "npcf_barrel_roll_ace",
      name: "Barrel Roll",
    });
    // Every one of the 38 records carrying `mod` resolves to a real record — no dead chips.
    const withMod = v3Pack.items.npc_feature.filter((f) => typeof (f as { mod?: unknown }).mod === "string");
    expect(withMod).toHaveLength(38);
    for (const f of withMod) {
      expect({ id: f.id, link: feat(v3, f.id).npcModifies?.id }).toEqual({
        id: f.id,
        link: (f as unknown as { mod: string }).mod,
      });
    }
    // The 6 records whose prose never names their target are the reason this earns its place:
    // without the chip, their relationship to the modified feature is invisible on the sheet.
    const silent = ["npcf_mobile_turrets_engineer", "npcf_watchful_guardian_goliath", "npcf_motile_swarm_hive"];
    for (const id of silent) expect(feat(v3, id).npcModifies).toBeDefined();
    // A feature that modifies nothing gets no chip.
    expect(feat(v3, "npcf_strafe_ace").npcModifies).toBeUndefined();
  });
});
