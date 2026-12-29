/**
 * Adapter tests — the COMPENDIUM view-models over the real base compendium. These pin the
 * reconstructed catalogs (manufacturer / background / synthesized license) and the
 * cross-link resolution the brutalist sheets render off, so a data-shape drift in
 * `@massif/lancer-data` surfaces here rather than as a blank pane in the window.
 */
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip, Compendium, type Pack } from "@lancer-vtt/compendium";
import { CompendiumSource, INITIAL_STATE, type CompendiumState } from "./compendiumData";
import { buildDetail, computeBrowse, computeSearch, layoutFor, moveFocus, orderedRefs, COMPACT_W, RAIL_FOLD_W } from "./compendiumView";

const source = new CompendiumSource(loadCoreCompendium());
const state = (over: Partial<CompendiumState> = {}): CompendiumState => ({ ...INITIAL_STATE, ...over });

describe("CompendiumSource catalogs", () => {
  test("the five core manufacturers resolve with id + name", () => {
    const ids = source.manufacturers.map((m) => m.id).sort();
    expect(ids).toEqual(["GMS", "HA", "HORUS", "IPS-N", "SSC"]);
    expect(source.manufacturer("GMS")?.name).toBeTruthy();
  });

  test("backgrounds and core compendium types are non-empty; NPCs are empty", () => {
    expect(source.count("background")).toBeGreaterThan(0);
    expect(source.count("frame")).toBeGreaterThan(10);
    expect(source.count("weapon")).toBeGreaterThan(10);
    expect(source.count("tag")).toBeGreaterThan(0);
    expect(source.count("npc_class")).toBe(0);
  });

  test("licenses are synthesized: GMS exists and a frame-named license carries its frame", () => {
    const gms = source.licenses.find((l) => l.name === "GMS");
    expect(gms).toBeDefined();
    // Everest (GMS frame) is unlocked under the GMS license.
    const everestUnlocked = gms!.unlocks.some((u) => u.refs.some((r) => r.type === "frame" && r.id === "mf_standard_pattern_i_everest"));
    expect(everestUnlocked).toBe(true);

    const nelson = source.licenses.find((l) => l.name === "Nelson");
    expect(nelson).toBeDefined();
    expect(nelson!.source).toBe("IPS-N");
    const hasNelsonFrame = nelson!.unlocks.some((u) => u.refs.some((r) => r.id === "mf_nelson"));
    expect(hasNelsonFrame).toBe(true);
  });

  test("subFor folds maker name + license level for gear", () => {
    const everest = source.list("frame").find((e) => e.id === "mf_standard_pattern_i_everest")!;
    const sub = source.subFor("frame", everest);
    expect(sub).toContain("LL 0");
    expect(sub.length).toBeGreaterThan(4);
  });
});

describe("detail builder", () => {
  test("frame detail groups all 14 stats into four labelled bands plus the tracks footer", () => {
    const d = buildDetail(source, { type: "frame", id: "mf_standard_pattern_i_everest" })!;
    expect(d.kind).toBe("frame");
    expect(d.statGroups!.map((g) => g.label)).toEqual(["DURABILITY", "DEFENSES", "SYSTEMS", "CHASSIS"]);
    // Every stat lands in exactly one band (or the tracks footer) — no stat dropped, none duplicated.
    const labels = [...d.statGroups!.flatMap((g) => g.cells), ...d.statTracks!].map((s) => s.k);
    expect(labels.length).toBe(14);
    expect(new Set(labels).size).toBe(14);
    expect(labels.toSorted()).toEqual([
      "ARMOR", "E-DEF", "EVASION", "HEAT", "HP", "REPAIR", "SAVE", "SENSORS",
      "SIZE", "SP", "SPEED", "STRESS", "STRUCTURE", "TECH ATK",
    ]);
    // Values still resolve off the real frame, and land in the band they belong to.
    expect(d.statGroups![0]!.cells.find((s) => s.k === "HP")!.v).toBe(10);
    expect(d.statGroups![1]!.cells.find((s) => s.k === "E-DEF")!.v).toBe(8);
    expect(d.mounts!.length).toBeGreaterThan(0);
    expect(d.mfrId).toBe("GMS");
  });

  test("weapon detail resolves damage, range, and tag labels (no {VAL} left)", () => {
    const amr = source.list("weapon").find((e) => e.id === "mw_anti_materiel_rifle");
    expect(amr).toBeDefined();
    const d = buildDetail(source, { type: "weapon", id: "mw_anti_materiel_rifle" })!;
    expect(d.damage!.length).toBeGreaterThan(0);
    expect(d.range!.length).toBeGreaterThan(0);
    expect(d.tags!.length).toBeGreaterThan(0);
    for (const t of d.tags!) expect(t.label).not.toContain("{VAL}");
  });

  test("a parameterized tag substitutes its value into the label", () => {
    // Assault Rifle carries Reliable 2 → label should read "Reliable 2".
    const d = buildDetail(source, { type: "weapon", id: "mw_assault_rifle" })!;
    const reliable = d.tags!.find((t) => t.label.toLowerCase().includes("reliable"));
    expect(reliable?.label).toContain("2");
  });

  // ── multi-`profiles[]` weapons ──────────────────────────────────────────────
  //
  // Five core weapons keep their stats inside `profiles[]`, and for all but the Raleigh's they are
  // the ONLY place the damage/range live — the record has no top-level `damage`/`range` at all. A
  // detail pane that reads only the top level renders those with two empty stat panels; three of
  // the five (Assault Cannon, Leviathan, Siege Cannon) are ordinary licensed weapons anyone can
  // buy, so this is not an integrated-gear-only symptom.

  test("a profiles-only weapon has NO top-level damage/range — the shape that used to render blank", () => {
    const raw = source.raw("weapon", "mw_assault_cannon")!;
    expect(raw.damage).toBeUndefined();
    expect(raw.range).toBeUndefined();
    const d = buildDetail(source, { type: "weapon", id: "mw_assault_cannon" })!;
    expect(d.damage).toEqual([]);
    expect(d.range).toEqual([]);
  });

  test("the Assault Cannon's two firing profiles carry their own damage, range and tags", () => {
    const d = buildDetail(source, { type: "weapon", id: "mw_assault_cannon" })!;
    expect(d.weaponProfiles!.map((p) => p.name)).toEqual(["Standard", "Spin-Up Mode"]);
    const standard = d.weaponProfiles![0]!;
    expect(standard.damage.map((x) => `${x.val} ${x.type}`)).toEqual(["1d6+2 KINETIC"]);
    expect(standard.range.map((x) => `${x.type} ${x.val}`)).toEqual(["RANGE 8"]);
    // Per-profile tags are real content, not a copy of the record's: Overkill applies in Standard.
    expect(standard.tags.some((t) => t.label.toLowerCase().includes("overkill"))).toBe(true);
    // The two profiles' effects differ, so neither is hoisted to the record's EFFECT section.
    expect(standard.effectHtml).toContain("spin up");
    expect(d.weaponProfiles![1]!.effectHtml).toContain("Reliable 3");
  });

  test("ZF4 SOLIDCORE renders its four Charge steps, and its one repeated effect is hoisted once", () => {
    // All four profiles repeat an identical `effect` describing the charge ladder as a whole —
    // printing it four times would be noise, so it lifts to EFFECT.
    const d = buildDetail(source, { type: "weapon", id: "mw_sherman_integrated" })!;
    expect(d.weaponProfiles!.map((p) => p.name)).toEqual(["1 Charge", "2 Charges", "3 Charges", "4 Charges"]);
    expect(d.weaponProfiles!.map((p) => p.damage[0]!.val)).toEqual(["1d6", "2d6", "3d6", "4d6"]);
    expect(d.weaponProfiles!.map((p) => p.range[0]!.val)).toEqual([4, 8, 12, 16]);
    expect(d.effectHtml).toContain("determined by the number of Charges");
    expect(d.weaponProfiles!.every((p) => p.effectHtml === undefined)).toBe(true);
    // It has no `description` at all, so the `effect` read is the record's only prose.
    expect(source.raw("weapon", "mw_sherman_integrated")!.description).toBeUndefined();
  });

  test("a weapon's `effect` string is surfaced (weapons carry rules text there, not in description)", () => {
    // Nineteen core weapons have one.
    const d = buildDetail(source, { type: "weapon", id: "mw_raleigh_integrated" })!;
    expect(d.effectHtml).toBeTruthy();
  });

  test("an ordinary weapon gets an empty profiles array and keeps its flat damage/range", () => {
    const d = buildDetail(source, { type: "weapon", id: "mw_assault_rifle" })!;
    expect(d.weaponProfiles).toEqual([]);
    expect(d.damage!.length).toBeGreaterThan(0);
    expect(d.range!.length).toBeGreaterThan(0);
  });

  test("no core weapon is left with nothing to show — every one has flat stats or profiles", () => {
    const blank = source.list("weapon").filter((e) => {
      const d = buildDetail(source, { type: "weapon", id: e.id })!;
      return d.damage!.length === 0 && d.range!.length === 0 && d.weaponProfiles!.length === 0;
    });
    expect(blank.map((e) => e.id)).toEqual([]);
  });

  test("the Gravity Gun's damage is reachable, and reads as the save-gated AoE rider it is", () => {
    // The Gravity Gun has NO top-level `damage` — its 1d6 lives under `on_attack.damage`, dealt
    // only to whoever fails a Hull save inside the Blast. Two halves, and both matter:
    const d = buildDetail(source, { type: "weapon", id: "mw_gravity_gun" })!;
    //  (a) the number is reachable at all, under the trigger that fires it…
    const clause = d.triggered!.find((t) => t.trigger === "ON ATTACK")!;
    expect(clause.damage.map((x) => `${x.val} ${x.type}`)).toEqual(["1d6 ENERGY"]);
    expect(clause.quals).toEqual(["HULL SAVE", "AOE"]);
    expect(clause.detailHtml).toContain("Hull save");
    //  (b) …and it deliberately does NOT land in the flat DAMAGE panel, which means "damage on a
    //  hit". Nothing here is unconditional, so that panel stays empty and the detail pane drops it
    //  rather than asserting a zero. The range is real and still shows.
    expect(d.damage).toEqual([]);
    expect(d.range!.map((x) => `${x.type} ${x.val}`)).toEqual(["RANGE 8", "BLAST 3"]);
  });

  test("every weapon/mod carrying an on_attack/on_hit/on_crit clause surfaces it", () => {
    // The family behind the Gravity Gun: 25 weapons + 1 mod (Thermal Charge) across core + Long
    // Rim hang a conditional rider off one of these three keys — 28 clauses. Only two carry
    // structured `damage`; the rest carry prose, or a structured `add_status`/`save`/
    // `bonus_damage` whose prose already states it in full. Derived from the raw records rather
    // than a hand-list, so a pack that adds a carrier is covered too.
    const KEYS = ["on_attack", "on_hit", "on_crit"] as const;
    const carries = (raw: Record<string, unknown> | undefined) =>
      raw != null && (KEYS.some((k) => raw[k] != null) || ((raw.profiles as Record<string, unknown>[] | undefined) ?? []).some((p) => KEYS.some((k) => p[k] != null)));

    const dropped: string[] = [];
    let carriers = 0;
    for (const type of ["weapon", "mod"] as const) {
      for (const e of source.list(type)) {
        if (!carries(source.raw(type, e.id))) continue;
        carriers++;
        const d = buildDetail(source, { type, id: e.id })!;
        // "Surfaced" means the clause has something to render — its own prose, or a structured
        // rider (the Thermal Charge's prose is suppressed as a duplicate of its `effect`).
        const shown = (d.triggered ?? []).filter((t) => t.detailHtml || t.damage.length > 0 || t.quals.length > 0);
        if (shown.length === 0) dropped.push(e.id);
      }
    }
    expect(dropped).toEqual([]);
    expect(carriers).toBe(26);
  });

  test("a mod's on_hit rider renders, and doesn't reprint the effect string it duplicates", () => {
    // Thermal Charge is the only non-weapon carrier, and lancer-data spells its detonator
    // identically in `effect` and in `on_hit.detail` — so the block keeps the structured half
    // (+1d6 explosive, a Free activation) and drops the sentence the EFFECT section already shows.
    const d = buildDetail(source, { type: "mod", id: "wm_thermal_charge" })!;
    const clause = d.triggered![0]!;
    expect(clause.trigger).toBe("ON HIT");
    expect(clause.activation).toBe("Free");
    expect(clause.damage.map((x) => `${x.val} ${x.type}`)).toEqual(["1d6 EXPLOSIVE"]);
    expect(clause.detailHtml).toBeUndefined();
    expect(d.effectHtml).toContain("explosive bonus damage");
  });

  test("a clause with a save but no damage still shows what it's gated on", () => {
    // The Magnetic Cannon forces a save and deals nothing — the qualifiers come off a clause-level
    // `save` object rather than off a damage entry, and must read the same either way.
    const d = buildDetail(source, { type: "weapon", id: "mw_magnetic_cannon" })!;
    const clause = d.triggered![0]!;
    expect(clause.damage).toEqual([]);
    expect(clause.quals).toEqual(["HULL SAVE", "AOE"]);
  });

  test("profile-carried clauses: identical ones collapse, a mode-specific one keeps its profile", () => {
    // The Siege Cannon repeats one identical `on_attack` on both profiles (it describes the choice
    // BETWEEN the modes), so it shows once, unattributed…
    const siege = buildDetail(source, { type: "weapon", id: "mw_siege_cannon" })!;
    expect(siege.triggered!.length).toBe(1);
    expect(siege.triggered![0]!.profile).toBeUndefined();
    expect(siege.triggered![0]!.detailHtml).toContain("siege mode");
    // …while the D/D 288's on_hit belongs to its Charged profile ALONE, so it keeps the profile
    // name — otherwise a mode-specific rider would read as applying to the whole weapon.
    const dd = buildDetail(source, { type: "weapon", id: "mw_d_d_288" })!;
    expect(dd.triggered!.map((t) => t.profile)).toEqual(["Charged"]);
  });

  test("manufacturer detail carries quote, lore, and a non-empty catalog", () => {
    const d = buildDetail(source, { type: "manufacturer", id: "GMS" })!;
    expect(d.kind).toBe("manufacturer");
    expect(d.quoteHtml).toBeTruthy();
    expect(d.descHtml).toBeTruthy();
    expect(d.catalog!.length).toBeGreaterThan(0);
  });

  test("tag detail back-links to the gear that references it", () => {
    const d = buildDetail(source, { type: "tag", id: "tg_accurate" })!;
    expect(d.kind).toBe("tag");
    expect(d.refs!.length).toBeGreaterThan(0);
  });

  test("system whose rules live in actions[] surfaces them (StunCrown — action-only, empty effect)", () => {
    // StunCrown's whole mechanic is a Quick action; it has no flat `effect` string. The detail
    // must carry the action (activation + rules prose), not just tags + flavor description.
    const d = buildDetail(source, { type: "system", id: "ms_stuncrown" })!;
    expect(d.effectHtml).toBe("");
    expect(d.actions!.length).toBe(1);
    const a = d.actions![0]!;
    expect(a.activation).toBe("Quick");
    expect(a.detailHtml).toContain("Jammed");
  });

  test("an Ammo Case surfaces the ammo[] its effect string points at, with charge costs", () => {
    // The effect ends "…apply one of the following effects to your attack at the listed cost" —
    // so the options themselves have to be on the record, or it names a list it never shows.
    const d = buildDetail(source, { type: "system", id: "ms_walking_armory_1" })!;
    expect(d.effectHtml).toContain("one of the following effects");
    expect(d.ammo!.map((a) => a.name)).toEqual(["Thumper", "Shock", "Mag"]);
    expect(d.ammo![1]!.detailHtml).toContain("Energy damage");
    // lancer-data omits `cost` on the base options (RAW: 1 charge) and only spells out the
    // 2-charge ones that rank II unlocks — the view normalizes the omitted case to 1.
    expect(d.ammo!.every((a) => a.cost === 1)).toBe(true);
    const two = buildDetail(source, { type: "system", id: "ms_walking_armory_2" })!;
    expect(two.ammo!.find((a) => a.name === "Sabot")!.cost).toBe(2);
  });

  test("a system with no ammo[] gets an empty ammo array (not undefined)", () => {
    expect(buildDetail(source, { type: "system", id: "ms_stuncrown" })!.ammo).toEqual([]);
  });

  test("a system with no actions[] gets an empty actions array (not undefined)", () => {
    const d = buildDetail(source, { type: "system", id: source.list("system").find((e) => !("actions" in (source.raw("system", e.id) ?? {})))!.id })!;
    expect(d.actions).toEqual([]);
  });

  test("core bonus detail carries effect, mounted effect, description, and a maker link", () => {
    const d = buildDetail(source, { type: "core_bonus", id: "cb_auto_stabilizing_hardpoints" })!;
    expect(d.kind).toBe("core_bonus");
    expect(d.effectHtml).toContain("Accuracy");
    expect(d.mountedHtml).toContain("Accuracy");
    expect(d.descHtml).toBeTruthy();
    expect(d.mfrId).toBe("GMS");
  });

  test("missing record yields null", () => {
    expect(buildDetail(source, { type: "frame", id: "nope" })).toBeNull();
    expect(buildDetail(source, null)).toBeNull();
  });

  // ── pilot armor: bonuses[], not damage/range ────────────────────────────────
  //
  // Pilot armor carries its numbers in `bonuses[]` (pilot_hp/pilot_armor/pilot_evasion/
  // pilot_edef/pilot_speed), never `damage`/`range` — so the damage/range-only profile loop
  // that serves weapons/gear would render an armor card with an empty `profile` array. Expected
  // values below are HAND-TRANSCRIBED from lancer-data's `pilot_gear.json`, not derived from the
  // reader under test.
  //
  // `replace: true` bonuses (evasion/edef/speed on every armor) are NOT additive — they set the
  // stat, displacing the pilot's base, so they must render distinguishably from a `+N` add
  // (here: a bare/`=`-prefixed value, no plus sign). pilot_hp (Light/Assault/Heavy) is the one
  // additive outlier riding alongside three replace bonuses on the same item.
  test.each([
    [
      "pg_light_hardsuit",
      [
        { k: "HP", v: "+3" },
        { k: "EVASION", v: "=10" },
        { k: "E-DEF", v: "=10" },
        { k: "SPEED", v: "=4" },
      ],
    ],
    [
      "pg_assault_hardsuit",
      [
        { k: "HP", v: "+3" },
        { k: "ARMOR", v: "+1" },
        { k: "EVASION", v: "=8" },
        { k: "E-DEF", v: "=8" },
        { k: "SPEED", v: "=4" },
      ],
    ],
    [
      "pg_heavy_hardsuit",
      [
        { k: "HP", v: "+3" },
        { k: "ARMOR", v: "+2" },
        { k: "EVASION", v: "=6" },
        { k: "E-DEF", v: "=8" },
        { k: "SPEED", v: "=3" },
      ],
    ],
    // Replace-only: no pilot_hp, no pilot_armor — exercises the formatter with zero additive rows.
    [
      "pg_mobility_hardsuit",
      [
        { k: "EVASION", v: "=10" },
        { k: "E-DEF", v: "=10" },
        { k: "SPEED", v: "=5" },
      ],
    ],
    [
      "pg_stealth_hardsuit",
      [
        { k: "EVASION", v: "=8" },
        { k: "E-DEF", v: "=8" },
        { k: "SPEED", v: "=4" },
      ],
    ],
  ])("%s renders its full bonus profile, replace vs additive distinguishable", (id, expected) => {
    const d = buildDetail(source, { type: "pilot_gear", id: id as string })!;
    expect(d.kind).toBe("pilot_gear");
    expect(d.profile).toEqual(expected);
  });

  // ── pilot weapons: damage/range loop covers every type the 8 `Weapon` entries use ──
  //
  // Unlike armor, none of the 8 `type: "Weapon"` pilot-gear entries carry `bonuses[]` — they're
  // covered entirely by the damage/range loop. This pins that the loop's generic
  // `String(x.type).toUpperCase()` handles both
  // damage.type values used in the data (`Kinetic` AND the lowercase `variable` on the three
  // Signature weapons) and both range.type values (`Threat`, `Range`) without special-casing.
  // Expected values HAND-TRANSCRIBED from lancer-data's `pilot_gear.json`.
  test.each([
    ["pg_archaic_melee", [{ k: "KINETIC", v: 1 }, { k: "THREAT", v: 1 }]],
    ["pg_archaic_ranged", [{ k: "KINETIC", v: 1 }, { k: "RANGE", v: 5 }]],
    ["pg_light_a_c", [{ k: "KINETIC", v: 1 }, { k: "THREAT", v: 1 }]],
    ["pg_medium_a_c", [{ k: "KINETIC", v: 2 }, { k: "THREAT", v: 1 }]],
    ["pg_heavy_a_c", [{ k: "KINETIC", v: 3 }, { k: "THREAT", v: 1 }]],
    // "variable" (lowercase in source data, unlike every other damage type) exercises the
    // generic uppercase-and-pass-through path with no dedicated "variable" handling anywhere.
    ["pg_light_signature", [{ k: "VARIABLE", v: 1 }, { k: "RANGE", v: 3 }]],
    ["pg_medium_signature", [{ k: "VARIABLE", v: 2 }, { k: "RANGE", v: 5 }]],
    ["pg_heavy_signature", [{ k: "VARIABLE", v: 4 }, { k: "RANGE", v: 10 }]],
  ])("%s renders its damage + range profile", (id, expected) => {
    const d = buildDetail(source, { type: "pilot_gear", id: id as string })!;
    expect(d.kind).toBe("pilot_gear");
    expect(d.profile).toEqual(expected);
  });
});

// Manufacturer theming: accents resolve from the REAL brand `manufacturer.dark`, with a neutral
// fallback for unknown makers.
describe("manufacturer theming — brand-color accent resolution (§8, decision 0021)", () => {
  // Ground truth from `@massif/lancer-data` manufacturers.json (`.dark` field).
  const GMS_DARK = "#db1a2d";
  const IPSN_DARK = "#1c9ae8";
  const SSC_DARK = "#d1920a";
  const NEUTRAL = "#5a5a5a";

  test("a core maker resolves to its real brand `.dark` color, not the old curated palette", () => {
    // The brand `.dark` is SSC gold and IPS-N sky-blue — a hand-curated palette that tinted them
    // green (#1f8a6d) / slate-blue (#2f5f8c) would fail here, which is what makes this discriminate.
    expect(source.accentOf("frame", "GMS")).toBe(GMS_DARK);
    expect(source.accentOf("weapon", "IPS-N")).toBe(IPSN_DARK);
    expect(source.accentOf("weapon", "SSC")).toBe(SSC_DARK);
    expect(source.accentOf("frame", "SSC")).not.toBe("#1f8a6d"); // not the curated green
  });

  test("a manufacturer record resolves to its own brand color", () => {
    expect(source.accentOf("manufacturer", "GMS")).toBe(GMS_DARK);
    expect(source.accentOf("manufacturer", "SSC")).toBe(SSC_DARK);
  });

  test("an unknown maker (e.g. a community pack with no brand record) falls back to neutral, not red", () => {
    expect(source.accentOf("frame", "ACME-PACK-MAKER")).toBe(NEUTRAL);
    expect(source.accentOf("weapon", undefined)).toBe(NEUTRAL);
    expect(source.accentOf("frame", "ACME-PACK-MAKER")).not.toBe("#c0240f"); // not the old default red
  });

  test("non-maker record types fall back to the neutral accent (theming guarded to real makers, §3)", () => {
    // Talents/tags/skills have no manufacturer — they must NOT pick up a brand color.
    expect(source.accentOf("talent", undefined)).toBe(NEUTRAL);
    expect(source.accentOf("tag", undefined)).toBe(NEUTRAL);
    expect(source.accentOf("skill", "anything")).toBe(NEUTRAL);
  });

  test("buildDetail flags `tinted` only for real-maker records (frame/weapon always; sourced system/mod/license)", () => {
    const frame = buildDetail(source, { type: "frame", id: "mf_standard_pattern_i_everest" })!;
    expect(frame.tinted).toBe(true);
    expect(frame.accent).toBe(GMS_DARK); // the real GMS brand color flows into the header
    const tag = buildDetail(source, { type: "tag", id: "tg_accurate" })!;
    expect(tag.tinted).toBe(false); // glossary keeps the ink header
  });
});

describe("browse + search views", () => {
  test("browse over frames yields rail, list rows, and maker facets", () => {
    const v = computeBrowse(source, state({ section: "MECHS", category: "frame", selected: null }));
    expect(v.rail.find((r) => r.type === "frame")?.on).toBe(true);
    expect(v.listRows.length).toBeGreaterThan(10);
    expect(v.hasFacets).toBe(true);
    const maker = v.facetAxes.find((ax) => ax.key === "maker")!;
    expect(maker.chips.some((f) => f.val === "GMS")).toBe(true);
  });

  test("group-by-maker buckets frames under their manufacturer", () => {
    const v = computeBrowse(source, state({ section: "MECHS", category: "frame", groupBy: true }));
    expect(v.showGrouped).toBe(true);
    expect(v.groups.length).toBeGreaterThan(1);
    expect(v.groups[0]!.items.length).toBeGreaterThan(0);
  });

  test("empty NPC category flags the empty state", () => {
    const v = computeBrowse(source, state({ section: "NPCS", category: "npc_class" }));
    expect(v.isEmptyCat).toBe(true);
  });

  test("search matches across types and reports a total", () => {
    const v = computeSearch(source, "rifle");
    expect(v.total).toBeGreaterThan(0);
    expect(v.groups.length).toBeGreaterThan(0);
    expect(v.summary).toContain("RECORD");
  });

  test("search for nonsense yields zero records", () => {
    expect(computeSearch(source, "zzzxyq").total).toBe(0);
  });
});

// ---- facet-chip coverage --------------------------------------------------------------
//
// Beyond maker, each marquee type carries type-specific facet axes — weapons chip by
// BOTH mount and SP (multi-axis, AND-combined), frames by license level, mods by weapon-fit,
// NPC classes by role. These drive off the real core corpus (frames/weapons/mods) + the real
// NPC `.lcp` fixture (NPC role), so a data-shape drift surfaces here.

describe("facet axes — type-specific filter dimensions (§6.2)", () => {
  const axisOf = (v: ReturnType<typeof computeBrowse>, key: string) => v.facetAxes.find((ax) => ax.key === key);

  test("weapons expose THREE facet axes: maker, mount, and SP (multi-axis)", () => {
    const v = computeBrowse(source, state({ section: "MECHS", category: "weapon", selected: null }));
    expect(v.facetAxes.map((ax) => ax.key).sort()).toEqual(["maker", "mount", "sp"]);
    const mount = axisOf(v, "mount")!;
    // real core mounts include Auxiliary / Main / Heavy
    expect(mount.chips.some((c) => c.val === "Auxiliary")).toBe(true);
    expect(mount.chips.some((c) => c.val === "Main")).toBe(true);
    const sp = axisOf(v, "sp")!;
    expect(sp.chips.map((c) => c.val)).toEqual(["1", "2"]); // numeric-sorted
    expect(sp.chips[0]!.label).toBe("1 SP");
  });

  test("a weapon mount facet narrows the list to that mount only", () => {
    const all = computeBrowse(source, state({ category: "weapon", selected: null }));
    const filtered = computeBrowse(source, state({ category: "weapon", selected: null, facets: { mount: "Auxiliary" } }));
    expect(filtered.listCount).toBeGreaterThan(0);
    expect(filtered.listCount).toBeLessThan(all.listCount);
    // the chosen chip reads `on`
    expect(filtered.facetAxes.find((ax) => ax.key === "mount")!.chips.find((c) => c.val === "Auxiliary")!.on).toBe(true);
  });

  test("weapon mount + SP facets AND-combine (both narrow further than either alone)", () => {
    const mountOnly = computeBrowse(source, state({ category: "weapon", selected: null, facets: { mount: "Auxiliary" } }));
    const both = computeBrowse(source, state({ category: "weapon", selected: null, facets: { mount: "Auxiliary", sp: "1" } }));
    expect(both.listCount).toBeGreaterThan(0);
    expect(both.listCount).toBeLessThanOrEqual(mountOnly.listCount);
    // every surviving row really is Auxiliary AND 1 SP
    for (const id of both.listRows.map((r) => r.id)) {
      const w = source.list("weapon").find((e) => e.id === id)!;
      expect(w.mount).toBe("Auxiliary");
      expect(w.sp).toBe(1);
    }
  });

  test("frames expose a license-level axis, numeric-sorted, that filters", () => {
    const v = computeBrowse(source, state({ category: "frame", selected: null }));
    const ll = axisOf(v, "ll")!;
    expect(ll.chips.map((c) => c.val)).toEqual(["0", "2"]); // real core LLs, ascending
    expect(ll.chips[0]!.label).toBe("LL 0");
    const filtered = computeBrowse(source, state({ category: "frame", selected: null, facets: { ll: "2" } }));
    expect(filtered.listCount).toBeGreaterThan(0);
    for (const id of filtered.listRows.map((r) => r.id)) {
      expect(source.list("frame").find((e) => e.id === id)!.license_level).toBe(2);
    }
  });

  test("mods expose a weapon-fit axis (from allowed_types) that filters", () => {
    const v = computeBrowse(source, state({ category: "mod", selected: null }));
    const fit = axisOf(v, "fit")!;
    // real core mod fits include Rifle / Melee
    expect(fit.chips.some((c) => c.val === "Rifle")).toBe(true);
    const filtered = computeBrowse(source, state({ category: "mod", selected: null, facets: { fit: "Rifle" } }));
    expect(filtered.listCount).toBeGreaterThan(0);
    for (const id of filtered.listRows.map((r) => r.id)) {
      const m = source.list("mod").find((e) => e.id === id)!;
      expect(m.allowedTypes).toContain("Rifle");
    }
  });

  test("systems still facet by maker only; skills expose no facet axis", () => {
    const sys = computeBrowse(source, state({ category: "system", selected: null }));
    expect(sys.facetAxes.map((ax) => ax.key)).toEqual(["maker"]);
    const sk = computeBrowse(source, state({ section: "PILOTS", category: "skill", selected: null }));
    expect(sk.facetAxes).toEqual([]);
  });
});

// ---- NPC detail -------------------------------------------------------------------------
//
// NPC content is paid `.lcp` — the core corpus has 0 NPC records — so these drive off a
// seeded source. We use BOTH a hand-built synthetic pack (stable ids/fields to assert
// shape precisely) and the real official NPC `.lcp` fixture (the bytes a GM downloads),
// so a real-data drift surfaces here rather than as a blank pane.

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");
const NPC_LCP = join(REPO_ROOT, "packages/compendium/test/fixtures/lancer-core-npcs-v2.lcp");

/** A minimal pack carrying just enough NPC content to exercise the detail builders. */
function syntheticNpcPack(): Pack {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)));
  // Replace the NPC item arrays with a tiny, fully-known fixture; keep the rest empty.
  return {
    id: "test-npc@1.0.0",
    manifest: pack.manifest,
    items: {
      frame: [], weapon: [], system: [], mod: [], talent: [], skill: [], background: [], tag: [],
      license: [], pilot_gear: [], core_bonus: [], rollable_table: [],
      npc_class: [
        {
          id: "npcc_test_ace",
          name: "TEST ACE",
          role: "striker",
          info: { flavor: "<p>A daring duelist.</p>", tactics: "<p>Strike fast.</p>" },
          stats: {
            hp: [10, 12, 14],
            evade: [12, 15, 18],
            size: [[1], [1], [1]],
            activations: [1, 1, 1],
          },
          base_features: ["npcf_test_flight"],
          optional_features: ["npcf_test_swarm"],
        },
      ] as never,
      npc_template: [
        {
          id: "npct_test_commander",
          name: "TEST COMMANDER",
          description: "<p>Leads from the front.</p>",
          base_features: ["npcf_test_flight"],
          optional_features: [],
        },
      ] as never,
      npc_feature: [
        { id: "npcf_test_flight", name: "FLIGHT SYSTEM", type: "System", tags: [], effect: "<p>Can fly when moving.</p>" },
        { id: "npcf_test_swarm", name: "MISSILE SWARM", type: "Weapon", tags: [], effect: "<p>Launches a swarm.</p>" },
      ] as never,
    },
  };
}

describe("NPC detail builder (seeded — paid content absent from core corpus)", () => {
  const npcSource = new CompendiumSource(new Compendium([syntheticNpcPack()]));

  test("npc_class detail carries role, a tiered stat array, and base/optional feature cross-links", () => {
    const d = buildDetail(npcSource, { type: "npc_class", id: "npcc_test_ace" })!;
    expect(d).not.toBeNull();
    expect(d.kind).toBe("npc_class");
    expect(d.name).toBe("TEST ACE");
    expect(d.npcRole).toBe("STRIKER");
    // The stat array resolves ONE tier at a time (the developer's T1/T2/T3 toggle call,
    // 2026-09-05) — `buildDetail` defaults to tier 1 and `npcTier` reports which is shown.
    expect(d.npcTier).toBe(1);
    expect(d.npcStats!.find((r) => r.k === "HP")!.v).toBe("10");
    expect(buildDetail(npcSource, { type: "npc_class", id: "npcc_test_ace" }, 3)!.npcStats!.find((r) => r.k === "HP")!.v).toBe("14");
    // A stat that moves across tiers is marked, so the sheet can show what the toggle changes.
    expect(d.npcStats!.find((r) => r.k === "HP")!.varies).toBe(true);
    // nested `size` arrays flatten for display, and this one reads the same at every tier
    const size = d.npcStats!.find((r) => r.k === "SIZE")!;
    expect(size.v).toBe("1");
    expect(size.varies).toBe(false);
    // features render as cross-links into npc_feature records
    const base = d.featureGroups!.find((g) => g.label === "BASE FEATURES")!;
    expect(base.items[0]).toMatchObject({ type: "npc_feature", id: "npcf_test_flight", name: "FLIGHT SYSTEM" });
    const opt = d.featureGroups!.find((g) => g.label === "OPTIONAL FEATURES")!;
    expect(opt.items.map((i) => i.id)).toEqual(["npcf_test_swarm"]);
  });

  test("npc_feature detail renders its effect prose and a type chip", () => {
    const d = buildDetail(npcSource, { type: "npc_feature", id: "npcf_test_flight" })!;
    expect(d.kind).toBe("npc_feature");
    expect(d.npcType).toBe("SYSTEM");
    expect(d.effectHtml).toContain("fly");
  });

  test("npc_template detail carries its description and feature cross-links", () => {
    const d = buildDetail(npcSource, { type: "npc_template", id: "npct_test_commander" })!;
    expect(d.kind).toBe("npc_template");
    expect(d.descHtml).toContain("front");
    const base = d.featureGroups!.find((g) => g.label === "BASE FEATURES")!;
    expect(base.items[0]!.id).toBe("npcf_test_flight");
  });

  test("subFor surfaces the NPC class role + feature type as list subtitles", () => {
    const cls = npcSource.list("npc_class").find((e) => e.id === "npcc_test_ace")!;
    expect(npcSource.subFor("npc_class", cls)).toBe("STRIKER");
    const feat = npcSource.list("npc_feature").find((e) => e.id === "npcf_test_flight")!;
    expect(npcSource.subFor("npc_feature", feat)).toBe("system");
  });

  test("computeSearch now surfaces NPC records across all three NPC types", () => {
    const v = computeSearch(npcSource, "test");
    expect(v.total).toBe(4); // ace + commander + flight + swarm
    const labels = v.groups.map((g) => g.label);
    expect(labels).toContain("CLASSES");
    expect(labels).toContain("TEMPLATES");
    expect(labels).toContain("FEATURES");
  });
});

describe("NPC detail builder — real official `.lcp` fixture", () => {
  const realSource = new CompendiumSource(new Compendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]));

  test("the fixture seeds real NPC content (so this is real-data verification, not just synthetic)", () => {
    expect(realSource.count("npc_class")).toBe(33);
    expect(realSource.count("npc_feature")).toBeGreaterThan(0);
  });

  test("the real ACE class builds a populated detail: striker role, hp stat row, and resolved features", () => {
    const d = buildDetail(realSource, { type: "npc_class", id: "npcc_ace" })!;
    expect(d).not.toBeNull();
    expect(d.kind).toBe("npc_class");
    expect(d.npcRole).toBe("STRIKER");
    expect(d.npcTier).toBe(1);
    expect(d.npcStats!.find((r) => r.k === "HP")!.v).toBeTruthy();
    // base features resolve to real npc_feature names, not bare ids
    const base = d.featureGroups!.find((g) => g.label === "BASE FEATURES")!;
    expect(base.items.length).toBeGreaterThan(0);
    expect(base.items.every((i) => i.type === "npc_feature")).toBe(true);
    expect(base.items.some((i) => i.name !== i.id)).toBe(true);
  });

  test("a real NPC feature resolves its effect text", () => {
    const d = buildDetail(realSource, { type: "npc_feature", id: "npcf_ssc_flight_system_ace" })!;
    expect(d.kind).toBe("npc_feature");
    expect(d.effectHtml).toBeTruthy();
  });

  test("global search reaches real NPC content", () => {
    const v = computeSearch(realSource, "ace");
    const classes = v.groups.find((g) => g.label === "CLASSES");
    expect(classes).toBeDefined();
    expect(classes!.items.some((i) => i.id === "npcc_ace")).toBe(true);
  });

  // NPC-class role facet — verified at the unit + real-`.lcp`-fixture level only (the dev corpus
  // has 0 NPC records, so this never reaches a browser).
  test("NPC classes expose a role facet axis that filters to that role", () => {
    const v = computeBrowse(realSource, state({ section: "NPCS", category: "npc_class", selected: null }));
    const role = v.facetAxes.find((ax) => ax.key === "role")!;
    expect(role).toBeDefined();
    // real core NPC roles include striker / controller / artillery
    expect(role.chips.some((c) => c.val === "striker")).toBe(true);
    expect(role.chips.some((c) => c.val === "controller")).toBe(true);
    const filtered = computeBrowse(realSource, state({ section: "NPCS", category: "npc_class", selected: null, facets: { role: "striker" } }));
    expect(filtered.listCount).toBeGreaterThan(0);
    expect(filtered.listCount).toBeLessThan(v.listCount);
    for (const id of filtered.listRows.map((r) => r.id)) {
      expect(realSource.list("npc_class").find((e) => e.id === id)!.role).toBe("striker");
    }
  });
});

describe("responsive layout derivation (§9 — reflow from measured width)", () => {
  test("compact single column below the COMPACT_W breakpoint", () => {
    const l = layoutFor(COMPACT_W - 1);
    expect(l.wide).toBe(false);
    expect(l.showRail).toBe(false);
  });

  test("at COMPACT_W it goes three-pane but the rail is still folded", () => {
    const l = layoutFor(COMPACT_W);
    expect(l.wide).toBe(true);
    expect(l.showRail).toBe(false);
  });

  test("between the breakpoints: three-pane, rail folded (rail folds first)", () => {
    const l = layoutFor(Math.floor((COMPACT_W + RAIL_FOLD_W) / 2));
    expect(l.wide).toBe(true);
    expect(l.showRail).toBe(false);
  });

  test("at/above RAIL_FOLD_W the rail unfolds — full three-pane", () => {
    expect(layoutFor(RAIL_FOLD_W)).toEqual({ wide: true, showRail: true });
    expect(layoutFor(RAIL_FOLD_W + 400)).toEqual({ wide: true, showRail: true });
  });

  test("the breakpoints are ordered so a fold-first monotonic reflow holds", () => {
    // Narrowing never re-shows the rail before collapsing, nor goes compact while the rail shows.
    expect(COMPACT_W).toBeLessThan(RAIL_FOLD_W);
    for (const w of [400, 699, 700, 800, 899, 900, 1200]) {
      const l = layoutFor(w);
      if (l.showRail) expect(l.wide).toBe(true); // rail only when wide
      if (!l.wide) expect(l.showRail).toBe(false); // compact never shows the rail
    }
  });
});

describe("keyboard roving focus (§10 — arrow-nav across the three list shapes)", () => {
  // moveFocus — the pure clamp the ArrowDown/ArrowUp handler drives. No wrap (ends clamp); a
  // fresh/out-of-range cursor lands on the first row going down, the last going up.
  describe("moveFocus clamp", () => {
    test("an empty list has no focusable row", () => {
      expect(moveFocus(0, -1, 1)).toBe(-1);
      expect(moveFocus(0, 0, -1)).toBe(-1);
    });

    test("first ArrowDown from -1 lands on row 0; first ArrowUp lands on the last row", () => {
      expect(moveFocus(5, -1, 1)).toBe(0);
      expect(moveFocus(5, -1, -1)).toBe(4);
    });

    test("ArrowDown advances within bounds and clamps at the bottom (no wrap)", () => {
      expect(moveFocus(3, 0, 1)).toBe(1);
      expect(moveFocus(3, 1, 1)).toBe(2);
      expect(moveFocus(3, 2, 1)).toBe(2); // clamp, not wrap to 0
    });

    test("ArrowUp retreats within bounds and clamps at the top (no wrap)", () => {
      expect(moveFocus(3, 2, -1)).toBe(1);
      expect(moveFocus(3, 1, -1)).toBe(0);
      expect(moveFocus(3, 0, -1)).toBe(0); // clamp, not wrap to 2
    });

    test("an out-of-range index (list shrank under the cursor) snaps back in bounds", () => {
      expect(moveFocus(3, 9, 1)).toBe(0);
      expect(moveFocus(3, 9, -1)).toBe(2);
    });
  });

  // orderedRefs — flattens whichever list shape is showing into one ordered ref sequence, so the
  // roving cursor (and Enter→select) spans flat / maker-grouped / search uniformly.
  describe("orderedRefs spans all three list shapes", () => {
    test("FLAT list: ordered refs are the listRows, in order", () => {
      const v = computeBrowse(source, state({ section: "MECHS", category: "frame", selected: null }));
      const refs = orderedRefs(v);
      expect(refs.length).toBe(v.listRows.length);
      expect(refs.length).toBeGreaterThan(0);
      expect(refs.map((r) => r.id)).toEqual(v.listRows.map((r) => r.id));
      expect(refs.every((r) => r.type === "frame")).toBe(true);
      // Enter maps focused index → that ref; index 0 is the first list row.
      expect(refs[0]).toEqual({ type: "frame", id: v.listRows[0]!.id });
    });

    test("GROUPED list: ordered refs are the groups flattened in group order", () => {
      const v = computeBrowse(source, state({ section: "MECHS", category: "frame", groupBy: true, selected: null }));
      expect(v.showGrouped).toBe(true);
      expect(v.groups.length).toBeGreaterThan(1);
      const refs = orderedRefs(v);
      const flat = v.groups.flatMap((g) => g.items);
      expect(refs.length).toBe(flat.length);
      expect(refs.map((r) => r.id)).toEqual(flat.map((it) => it.id));
      // the first ref is the first item of the first group
      const first = v.groups[0]!.items[0]!;
      expect(refs[0]).toEqual({ type: first.type, id: first.id });
    });

    test("SEARCH results: ordered refs are the result groups flattened in group order", () => {
      const v = computeSearch(source, "rifle");
      expect(v.total).toBeGreaterThan(0);
      const refs = orderedRefs(v);
      const flat = v.groups.flatMap((g) => g.items);
      expect(refs.length).toBe(flat.length);
      expect(refs.map((r) => `${r.type}/${r.id}`)).toEqual(flat.map((it) => `${it.type}/${it.id}`));
    });

    test("an empty search yields no focusable refs (cursor stays at -1)", () => {
      const v = computeSearch(source, "zzzxyq");
      expect(v.total).toBe(0);
      expect(orderedRefs(v)).toEqual([]);
      expect(moveFocus(orderedRefs(v).length, -1, 1)).toBe(-1);
    });
  });

  test("Enter-at-focus selects the focused row across a full ArrowDown walk (flat)", () => {
    // Models the handler: a fresh cursor (-1), three ArrowDowns, then Enter maps focused→select.
    const v = computeBrowse(source, state({ section: "MECHS", category: "frame", selected: null }));
    const refs = orderedRefs(v);
    expect(refs.length).toBeGreaterThan(3);
    let i = -1;
    i = moveFocus(refs.length, i, 1); // 0
    i = moveFocus(refs.length, i, 1); // 1
    i = moveFocus(refs.length, i, 1); // 2
    expect(i).toBe(2);
    // "Enter" — the ref the window would dispatch as `select`.
    expect(refs[i]).toEqual({ type: "frame", id: v.listRows[2]!.id });
  });
});
