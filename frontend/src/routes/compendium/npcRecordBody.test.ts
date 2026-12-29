/**
 * NPC record bodies — what a feature sheet actually renders, over the REAL shipped packs.
 *
 * Two jobs. First, pin item 2.2: a v3 feature's rules text lives in `actions[]`, not `effect`, and
 * `buildDetail` now reads it. Second, item 2.4's guard: sweep every NPC record in both packs and
 * assert that a record with no renderable body is one of a small, *declared* set of categories,
 * each owed to a later phase — so the remaining blanks are a shrinking, named list rather than an
 * unknown.
 *
 * The guard is deliberately CATEGORY-based, not a list of ~90 record ids. A hand-listed id set
 * would be unreadable, would churn on every pack update, and would not say *why* each entry is
 * owed. Categories with exact counts drain themselves in both directions: when Phase 3 renders the
 * weapon block, the weapon category's count must fall to 0 and this test fails until the entry is
 * updated — which is the signal the phase landed, the same shape `EXPECTED_RED_FLOWS` uses for e2e flows.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip, type Pack } from "@lancer-vtt/compendium";
import { CompendiumSource, INITIAL_STATE } from "./compendiumData";
import { buildDetail, computeBrowse, type Detail, type NpcActionView } from "./compendiumView";
import { NPC_TIERS, type NpcTier } from "../../lib/npcTierText";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures");
const V2_LCP = "lancer-core-npcs-v2.lcp";
const V3_LCP = "lancer-npc-data-v3.lcp";

function packOf(file: string): Pack {
  return loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, file))));
}
function sourceOf(pack: Pack): CompendiumSource {
  return new CompendiumSource(new Compendium([pack]));
}

const v3Pack = packOf(V3_LCP);
const v2Pack = packOf(V2_LCP);
const v3 = sourceOf(v3Pack);
const v2 = sourceOf(v2Pack);

function featureDetail(source: CompendiumSource, id: string, tier: NpcTier = 1): Detail {
  const d = buildDetail(source, { type: "npc_feature", id }, tier);
  if (!d) throw new Error(`no detail for ${id}`);
  return d;
}

/**
 * The feature's Nth action, asserted present. A helper rather than `!`: under
 * `noUncheckedIndexedAccess` every index read is `T | undefined`, and a bare non-null assertion
 * would turn "the action list is empty" — the exact defect this file exists to catch — into an
 * unhelpful `undefined` property error instead of a named failure.
 */
function actionAt(source: CompendiumSource, id: string, at: { index?: number; tier?: NpcTier } = {}): NpcActionView {
  const index = at.index ?? 0;
  const actions = featureDetail(source, id, at.tier ?? 1).npcActions ?? [];
  const action = actions[index];
  if (!action) throw new Error(`${id} has no action at index ${index} (got ${actions.length})`);
  return action;
}

// ---- 2.2 — actions[] reaches the sheet ------------------------------------------------

describe("2.2 — a v3 feature's actions[] renders", () => {
  test("Strafe, the reported blank body, now carries its action", () => {
    // npcf_strafe_ace has NO `effect` at all — 1.1 confirmed v3 is the pack the app resolves for
    // this id — so before this item its whole body was empty.
    const raw = v3Pack.items.npc_feature.find((f) => f.id === "npcf_strafe_ace");
    expect((raw as { effect?: unknown }).effect).toBeUndefined();

    const d = featureDetail(v3, "npcf_strafe_ace");
    expect(d.effectHtml).toBe("");
    expect(d.npcActions).toHaveLength(1);
    const action = actionAt(v3, "npcf_strafe_ace");
    expect(action.name).toBe("Strafe");
    expect(action.activation).toBe("Quick");
    expect(action.frequency).toBe("1/round");
    // 2.3: the tokens are resolved, not printed as braces. `{speed}` reads the Ace's own speed.
    expect(action.detailHtml).toBe(
      "Fly 5 in any direction, automatically dealing 3 Kinetic damage to one character below or adjacent to the path taken.",
    );
  });

  test("the same action re-reads at tier 3 — both token shapes move together", () => {
    const t3 = actionAt(v3, "npcf_strafe_ace", { tier: 3 });
    // Ace speed [5,6,7] -> 7; the damage list {3/4/6} -> 6.
    expect(t3.detailHtml).toContain("Fly 7 in any direction");
    expect(t3.detailHtml).toContain("6 Kinetic damage");
    // Non-vacuity: the tier-1 and tier-3 renderings must actually differ.
    expect(t3.detailHtml).not.toBe(actionAt(v3, "npcf_strafe_ace", { tier: 1 }).detailHtml);
  });

  test("a reaction's trigger is carried, not dropped", () => {
    // Barrel Roll is a Reaction; its `trigger` is the whole point of the record and lives only
    // inside actions[]. v2 put it on the feature itself, which is why 3.1 still owes that reader.
    const action = actionAt(v3, "npcf_barrel_roll_ace");
    expect(action.activation).toBe("Reaction");
    expect(action.trigger).toBe("A melee or ranged attack hits the Ace.");
    expect(action.detailHtml).toBeTruthy();
  });

  test("an action carrying `effect` instead of `detail` is kept too", () => {
    // Six v3 records use `effect` as the action's prose key. Reading only `detail` blanks them —
    // the same failure mode in miniature, which is why both keys are carried.
    const withEffectOnly = v3Pack.items.npc_feature.filter((f) => {
      const actions = (f as { actions?: unknown }).actions;
      return Array.isArray(actions) && actions.some((a) => {
        const o = a as Record<string, unknown>;
        return typeof o.effect === "string" && typeof o.detail !== "string";
      });
    });
    expect(withEffectOnly.length).toBeGreaterThan(0);
    for (const f of withEffectOnly) {
      const d = featureDetail(v3, f.id);
      expect({ id: f.id, hasEffectText: d.npcActions?.some((a) => !!a.effectHtml) ?? false })
        .toEqual({ id: f.id, hasEffectText: true });
    }
  });

  test("a v2 feature is untouched — no actions, effect still renders", () => {
    // v2 has no `actions[]` anywhere; its prose stays where it was. This is the don't-fix-v3-by-
    // breaking-v2 guard for this item.
    const d = featureDetail(v2, "npcf_strafe_ace");
    expect(d.npcActions).toBeUndefined();
    expect(d.effectHtml).toContain("the Ace can fly spaces equal to Speed");
    // v2 spells the stat out in prose where v3 uses a `{speed}` token — which is why v2 carries no
    // stat-reference tokens at all, and why its unresolvable `origin` object costs it nothing.
    expect(d.effectHtml).not.toContain("{");
  });

  test("class flavor/tactics and template description are tier-interpolated too", () => {
    // Tokens are not confined to feature text; a class's own prose carries them as well.
    for (const tier of NPC_TIERS) {
      for (const c of v3Pack.items.npc_class) {
        const d = buildDetail(v3, { type: "npc_class", id: c.id }, tier)!;
        expect({ id: c.id, braces: /\{[^{}]*\}/.test(`${d.npcFlavorHtml}${d.npcTacticsHtml}`) })
          .toEqual({ id: c.id, braces: false });
      }
    }
  });
});

// ---- 2.4 — the no-blank-body guard ----------------------------------------------------

/**
 * What counts as a rendered rules body — the union of every source that puts content on a feature
 * sheet. Tags alone are NOT a body: they label a record, they don't explain it, and a sheet
 * showing only a tag row is the blank body a reader complains about.
 *
 * Each clause was added by the phase that made it renderable, and each was independently
 * load-bearing for the project goal: prose (`effect`/`description`) was always there, `actions[]`
 * arrived with 2.2, the weapon block with 3.1, and `deployables[]` with 3.4.
 */
function hasRenderedBody(d: Detail): boolean {
  return !!(
    d.effectHtml ||
    d.descHtml ||
    (d.npcActions && d.npcActions.length > 0) ||
    d.npcWeapon ||
    (d.npcDeployables && d.npcDeployables.length > 0)
  );
}

/**
 * The categories a still-bodiless record may fall into, each owed to a named later item.
 *
 * **Both have now drained to zero, and the registry is kept rather than deleted.** It was seeded
 * at the end of Phase 2 with `weapon-stat-only` at 33 v2 / 44 v3 and `deployable-only` at 13 v3 —
 * the two independent reasons the project's "no NPC record renders an empty body" goal could not
 * be true then. 3.1 drained the first and 3.4 the second, and the exact counts are what turned
 * each landing into a test failure that had to be acknowledged rather than a claim someone had to
 * remember to re-check. Zeroes are the healthy resting state: the entries still describe which
 * reader is load-bearing for which population, and if either regresses the count moves off 0 and
 * fails here with the category named.
 */
const OWED_CATEGORIES = [
  {
    key: "weapon-stat-only",
    owed: "3.1 — the weapon stat block (weapon_type / damage / range / attack_bonus / on_hit) — LANDED",
    match: (f: Record<string, unknown>): boolean =>
      !!(f.weapon_type || f.damage || f.range || f.attack_bonus || f.on_hit || f.on_crit),
    expect: { v2: 0, v3: 0 },
  },
  {
    key: "deployable-only",
    owed: "3.4 — the deployables[] stat block; these features ARE their deployable — LANDED (promoted from 4.1)",
    match: (f: Record<string, unknown>): boolean => Array.isArray(f.deployables) && f.deployables.length > 0,
    expect: { v2: 0, v3: 0 },
  },
] as const;

function bodilessFeatures(source: CompendiumSource, pack: Pack): Record<string, unknown>[] {
  return pack.items.npc_feature
    .filter((f) => !hasRenderedBody(featureDetail(source, f.id)))
    .map((f) => f as unknown as Record<string, unknown>);
}

describe("2.4 — every NPC record's blank body is accounted for", () => {
  test("no class or template renders an empty body, in either pack", () => {
    // Classes and templates are fully covered as of Phase 1 + 2.2 — no owed categories here, so
    // this half of the guard is unconditional.
    for (const [label, source, pack] of [["v2", v2, v2Pack], ["v3", v3, v3Pack]] as const) {
      for (const c of pack.items.npc_class) {
        const d = buildDetail(source, { type: "npc_class", id: c.id }, 1)!;
        const body = !!(d.npcFlavorHtml || d.npcTacticsHtml || (d.npcStats && d.npcStats.length > 0));
        expect({ label, id: c.id, body }).toEqual({ label, id: c.id, body: true });
      }
      for (const t of pack.items.npc_template) {
        const d = buildDetail(source, { type: "npc_template", id: t.id }, 1)!;
        const body = !!(d.descHtml || (d.featureGroups && d.featureGroups.length > 0));
        expect({ label, id: t.id, body }).toEqual({ label, id: t.id, body: true });
      }
    }
  });

  test("every bodiless FEATURE matches exactly one declared owed category", () => {
    for (const [label, source, pack] of [["v2", v2, v2Pack], ["v3", v3, v3Pack]] as const) {
      for (const f of bodilessFeatures(source, pack)) {
        const matched: string[] = OWED_CATEGORIES.filter((c) => c.match(f)).map((c) => c.key);
        // Exactly one: zero means an unaccounted-for blank record (the real regression this
        // guards), and two would make the counts below ambiguous. Asserted as a length so a
        // failure prints the record id and which categories it hit.
        expect({ label, id: f.id, matched }).toEqual({
          label,
          id: f.id,
          matched: matched.length === 1 ? matched : ["exactly one owed category"],
        });
      }
    }
  });

  test("the owed counts are exactly as measured — this registry drains itself", () => {
    for (const [label, source, pack] of [["v2", v2, v2Pack], ["v3", v3, v3Pack]] as const) {
      const bodiless = bodilessFeatures(source, pack);
      for (const category of OWED_CATEGORIES) {
        const n = bodiless.filter((f) => category.match(f)).length;
        // When the owed phase lands, this drops and the test fails HERE, naming what to update.
        expect({ label, category: category.key, n }).toEqual({
          label,
          category: category.key,
          n: category.expect[label],
        });
      }
    }
  });

  test("THE GOAL: not one NPC record in either shipped pack renders an empty body", () => {
    // The project's stated goal, now true and enforced. It became true at the end of Phase 3, not
    // Phase 2 — the weapon block (3.1) and the deployables block (3.4) were each independently
    // load-bearing for it, which is why 3.4 was promoted out of the Phase 4 tail.
    expect(bodilessFeatures(v3, v3Pack)).toEqual([]);
    expect(bodilessFeatures(v2, v2Pack)).toEqual([]);
    // Non-vacuity: the sweep really did drive every record in both packs.
    expect(v3Pack.items.npc_feature.length + v2Pack.items.npc_feature.length).toBe(815);
  });

  test("each phase's reader is load-bearing for a NAMED population — the goal is not one fix", () => {
    // Guards against a later refactor quietly dropping one reader and leaving the goal true only
    // by luck. Counted off the raw records, so it reports what each reader is responsible for
    // rather than what it currently returns.
    const onlyBody = (f: Record<string, unknown>, key: "actions" | "weapon" | "deployables"): boolean => {
      const text = !!(f.effect || f.description);
      const actions = Array.isArray(f.actions) && f.actions.length > 0;
      const weapon = !!(f.weapon_type || f.damage || f.range || f.attack_bonus || f.on_hit || f.on_crit);
      const deployables = Array.isArray(f.deployables) && f.deployables.length > 0;
      if (text) return false;
      if (key === "actions") return actions;
      if (key === "weapon") return !actions && weapon;
      return !actions && !weapon && deployables;
    };
    const v3f = v3Pack.items.npc_feature.map((f) => f as unknown as Record<string, unknown>);
    expect(v3f.filter((f) => onlyBody(f, "actions")).length).toBe(114);
    expect(v3f.filter((f) => onlyBody(f, "weapon")).length).toBe(44);
    expect(v3f.filter((f) => onlyBody(f, "deployables")).length).toBe(13);
    const v2f = v2Pack.items.npc_feature.map((f) => f as unknown as Record<string, unknown>);
    expect(v2f.filter((f) => onlyBody(f, "weapon")).length).toBe(33);
  });
});

/**
 * Deprecated tombstones — five v3 features whose whole text says the rule moved elsewhere.
 *
 * **Developer's ruling, 2026-09-06: show them, with a marker.** Massif ships them in the pack, and
 * a GM who meets the name in an older stat block or a third-party module needs to be able to look
 * it up and learn that it is retired. Suppressing them would hand that GM a blank result with no
 * explanation. So: nothing leaves the archive, and the record sheet says the rule is dead.
 *
 * They are therefore in scope for 2.4's guard like any other record — a tombstone's `effect` is
 * real text, so it renders a body and is never counted as bodiless.
 */
describe("deprecated tombstones — browsable, and badged", () => {
  const tombstones = v3Pack.items.npc_feature.filter(
    (f) => (f as { deprecated?: unknown }).deprecated === true,
  );

  test("the population is the five 2.1 measured, and v2 has none", () => {
    expect(tombstones.map((f) => f.id).sort()).toEqual([
      "npcf_blip_mirage",
      "npcf_got_your_back_archer",
      "npcf_moving_target_archer",
      "npcf_reflexive_blow_sentinel",
      "npcf_relocation_sniper",
    ]);
    expect(v2Pack.items.npc_feature.filter((f) => (f as { deprecated?: unknown }).deprecated === true)).toEqual([]);
  });

  test("every tombstone is REACHABLE in the browse list — nothing filters them out", () => {
    // The ruling's load-bearing half. `npcf_got_your_back_archer` is the specimen: it is also the
    // one feature Phase 1's linkage could not group (it declares no `origin`), so if anything were
    // going to make a tombstone reachable only by direct link, it would be this one.
    const browse = computeBrowse(v3, { ...INITIAL_STATE, section: "NPCS", category: "npc_feature" });
    const rows = browse.listRows.map((r) => r.id);
    expect(rows).toHaveLength(v3Pack.items.npc_feature.length);
    for (const f of tombstones) {
      expect({ id: f.id, inBrowse: rows.includes(f.id) }).toEqual({ id: f.id, inBrowse: true });
    }
    // And the ungrouped one is genuinely ungrouped — reachable ONLY because browse lists it.
    const archer = v3Pack.items.npc_feature.find((f) => f.id === "npcf_got_your_back_archer");
    expect((archer as { origin?: unknown }).origin).toBeUndefined();
    const grouped = v3Pack.items.npc_class
      .concat(v3Pack.items.npc_template)
      .some((o) => [...(o.base_features ?? []), ...(o.optional_features ?? [])].includes("npcf_got_your_back_archer"));
    expect(grouped).toBe(false);
  });

  test("the record sheet badges the RECORD, not just a line in the body", () => {
    // Someone landing here from a search must see it without reading the rules text, so the badge
    // leads the header chip row rather than sitting inside the prose.
    for (const f of tombstones) {
      const d = featureDetail(v3, f.id);
      expect({ id: f.id, first: d.chips?.[0]?.t }).toEqual({ id: f.id, first: "DEPRECATED" });
      expect({ id: f.id, flag: d.npcDeprecated }).toEqual({ id: f.id, flag: true });
      // It is a filled badge, not another outlined type chip — it must not read as a peer of TRAIT.
      expect(d.chips?.[0]?.bg).not.toBe("transparent");
      // The type chip is still there, after it.
      expect(d.chips?.length).toBe(2);
    }
  });

  test("a live feature carries NO badge — the marker discriminates", () => {
    // Without this, a badge rendered unconditionally would pass every assertion above.
    const live = featureDetail(v3, "npcf_strafe_ace");
    expect(live.npcDeprecated).toBe(false);
    expect(live.chips?.map((c) => c.t)).toEqual(["TRAIT"]);
  });

  test("the tombstones still render a body, so the 2.4 guard covers them unconditionally", () => {
    for (const f of tombstones) {
      const d = featureDetail(v3, f.id);
      expect({ id: f.id, body: hasRenderedBody(d) }).toEqual({ id: f.id, body: true });
      expect(d.effectHtml).toContain("can be safely removed from your NPCs");
    }
  });
});
