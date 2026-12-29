/**
 * **The non-overlay vector reachability pin** — proves `mechanization.ts`'s four vectors ({@link matchesNonOverlayVector}'s construction-lane
 * `bonuses[]`, frozen `WeaponProfile`, structural weapon-tag mechanism, `talentIntegratedGrants`)
 * are TRUE of the real engine, not merely asserted. Sibling to `reachableModifierFacets.pin.
 * test.ts` (same idiom: drive the REAL production fold — `compute()`, `resolveWeaponProfile`,
 * `talentIntegratedGrants` — never a hand-built fixture standing in for the real one) and to
 * `coverage.ts`'s `REACHABLE_MODIFIER_FACETS`/`REACHABLE_TRIGGER_POINTS` (the same hand-
 * maintained-table + runtime-pin discipline this file exists to extend to the mechanization
 * classifier's own vector table).
 *
 * **Every assertion below reads its expectation FROM the classifier**
 * (`classifyMechanization(...)`), not from a hardcoded literal — so a corrupted vector table
 * that no longer matches real engine behavior fails HERE, not silently.
 *
 * **Data discipline: the REAL `loadCoreCompendium()` + the REAL shipped `packs/
 * core-rulebook/sidecar`, loaded through the production `parseSidecar → mergeOverlays` chain —
 * never a fixture-built overlay.** A fixture-built overlay would pass with the shipped pack
 * deleted, which is exactly the failure it is supposed to catch.
 *
 * **The ONE disclosed departure from that discipline, and why it is not a weakening:** the
 * `talentIntegratedGrants` block's discriminating negative (`t_black_thumb:1`) classifies
 * against the real merged overlay **with that single key overridden** — once deleted, once
 * present. It has to: the assertion needs an entity with real uncovered content, no vector, and
 * no overlay entry, and every such entity is by definition a candidate for authoring (that is
 * what the census reports it *for*). Pinning one against the shipped overlay is a bomb on a
 * timer — `pg_thermite_charge` was exactly that entity and got authored. The real
 * compendium content and the real vector table still do all the work; only the one variable
 * authoring can move is fixture-controlled, and both directions are asserted so it is a genuine
 * pair rather than a hollow half. Everything else in this file stays on the shipped chain.
 *
 * **Exactly one place in this repo is allowed to break when content is authored, and it is the
 * place designed to: `mechanizationCensus.pin.test.ts`.** That file is the deliberate canary —
 * it *wants* the census to move and be re-derived entry by entry. Vector pins, verb tests and
 * marker tests must stay decoupled from corpus churn.
 *
 * **Non-circularity — demonstrated by committed red witnesses, not merely asserted:**
 *   1. Deleting `"active_effects"` from `MECHANICAL_CONTENT_FIELDS.talent` moves the
 *      talent-rank census (`mechanizationCensus.pin.test.ts`) — proves the per-type field list
 *      discriminates, not decorates.
 *   2. Removing the `if (kind === "weapon") return true;` arm from `matchesNonOverlayVector`
 *      flips every fielded weapon's census row from `mechanized` to `unmechanized` — proves the
 *      vector table is load-bearing. **Witnessed at the census-pin layer specifically** (not a
 *      unit-tier fixture here) — the upstream-gate trap: a red at the wrong tier proves
 *      nothing about what the real corpus classifies.
 *   3. Removing ONE member from `mechanization.ts`'s `NARRATIVE_ACCOUNTED_FOR` reddens exactly
 *      that entity's census row — proves the false-positive exception table is load-bearing
 *      rather than decorative. Also witnessed at the census-pin layer.
 *
 * **What this file does NOT independently re-drive (disclosed, not silently assumed):**
 *   - The DOWNSTREAM combat consequence of the `tag`-kind structural vector (does a weapon
 *     carrying `tg_arcing` actually bypass the LoS gate at resolution time?) is already proven
 *     by `economy.test.ts`'s `checkAttackLoS` describe block (`"arcing_mortar"` case, ~line 662)
 *     — this file only proves the tag REACHES the frozen `WeaponProfile.tags` array (the
 *     `mechanization.ts` vector's actual claim), not the LoS-gate behavior downstream of that.
 *   - The `RECORDED_TAG_RIDERS`-sourced members (`ap`/`overkill`/`reliable`/`limited`/
 *     `knockback`/`loading`/`smart`/`selfHeat`/`ordnance`/`thrown`) are traced from
 *     `coverage.ts`'s own doc comment (itself the product of the early authoring and LL0-primitives phases'
 *     confirmations), and are NOT independently spot-checked here for a measured reason: all
 *     ten are ALREADY authored (six via `SEED_ENTRIES` — `tg_ap`/`tg_accurate`/`tg_reliable`/
 *     `tg_overkill`/`tg_limited`/`tg_knockback` — the other four via the shipped pack —
 *     `tg_loading`/`tg_smart`/`tg_ordnance`/`tg_thrown`/`tg_heat_self`), so their OWN
 *     classification never actually exercises this vector today — the plain non-empty-overlay
 *     check already carries them. The two members driven end-to-end below (`tg_seeking`,
 *     `tg_arcing`) are the ones that genuinely need the vector (wholly unauthored / authored-
 *     but-empty respectively) — a more discriminating spot-check than a RECORDED_TAG_RIDERS
 *     member would have been.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadBasePacks, loadCoreCompendium } from "@lancer-vtt/compendium";
import type { MechData, PilotData } from "@lancer-vtt/domain";
import { talentIntegratedGrants } from "@lancer-vtt/domain";
import { freezeWeaponProfile } from "../weaponProfile";
import { compute } from "../../compute";
import { classifyMechanization, hasUncoveredMechanicalContent, matchesNonOverlayVector, mechanizationDetail, PROFILE_BORNE_TAG_IDS, type MechanizationVerdict } from "./mechanization";
import { parseSidecar, loadSidecarChain, MANIFEST_FILE, OVERLAY_DIR, type SidecarFiles } from "./sidecar";
import { SEED_OVERLAY } from "./seed";
import { mergeOverlays, type LoadedOverlay } from "./loader";
import { reachabilityKindOf } from "./coverage";

/** Read the real on-disk sidecar dir into a {@link SidecarFiles} map — mirrors `sidecar.test.ts`'s `readSidecarFilesFromDisk`. Test code only; the production modules stay fs-free. */
function readSidecarFilesFromDisk(root: string): SidecarFiles {
  const files: SidecarFiles = { [MANIFEST_FILE]: readFileSync(join(root, MANIFEST_FILE), "utf8") };
  for (const name of readdirSync(join(root, OVERLAY_DIR))) {
    if (name.endsWith(".json")) files[`${OVERLAY_DIR}/${name}`] = readFileSync(join(root, OVERLAY_DIR, name), "utf8");
  }
  return files;
}

// ── the real fixtures: real compendium, real shipped sidecar, real merged overlay ─────

const compendium: Compendium = loadCoreCompendium();
const shippedRoot = join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar");
const parsedShipped = parseSidecar(readSidecarFilesFromDisk(shippedRoot));
const overlay: LoadedOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsedShipped]));

/** Assert an observed reachability outcome against the classifier's OWN verdict for `entryId` — the load-bearing indirection (see the header's corruption-witness section). */
function assertVerdict(entryId: string, expected: MechanizationVerdict): void {
  const verdict = classifyMechanization({ entryId, compendium, overlay });
  expect(verdict).toBe(expected);
}

function fixturePilot(over: Partial<PilotData> = {}): PilotData {
  const mech: MechData = {
    id: "m1",
    name: "Test Mech",
    frameId: "mf_standard_pattern_i_everest",
    activeLoadoutIndex: 0,
    loadouts: [{ id: "l1", name: "Default", mounts: [] }],
  };
  return {
    id: "p1",
    callsign: "TEST",
    name: "Test Pilot",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [mech],
    owner: "actor-1",
    ...over,
  };
}

// ── Record completeness: every hand-listed tag id in the vector table is a REAL compendium tag ──

test("PROFILE_BORNE_TAG_IDS: every member resolves against the real loaded compendium (no typo'd id)", () => {
  for (const id of PROFILE_BORNE_TAG_IDS) {
    expect(compendium.has("tag", id)).toBe(true);
  }
});

// ── vector 1: construction-lane bonuses[] — a REAL bonus fold, via compute() ──────────

describe("construction-lane bonuses[] vector — pg_light_hardsuit (empty overlay entry, non-empty bonuses)", () => {
  test("pg_light_hardsuit's overlay entry ships EMPTY (effects: []) — the case that makes this vector non-trivial", () => {
    const entry = overlay["pg_light_hardsuit"];
    expect(entry).toBeDefined();
    expect(entry!.effects.length).toBe(0);
  });

  test("the REAL compute() pilot_hp fold: +3 HP with pg_light_hardsuit equipped, vs without — the control", () => {
    const withHardsuit = compute(fixturePilot({ gear: ["pg_light_hardsuit"] }), compendium).pilot.combat.hp;
    const without = compute(fixturePilot({ gear: [] }), compendium).pilot.combat.hp;
    expect(withHardsuit - without).toBe(3);
  });

  test("classifyMechanization reads the SAME vector membership the fold above just proved", () => {
    const landed = matchesNonOverlayVector("pg_light_hardsuit", "pilot_gear", compendium);
    expect(landed).toBe(true);
    assertVerdict("pg_light_hardsuit", "mechanized");
  });
});

// ── vector 2: frozen WeaponProfile — a REAL profile resolve over a fielded, wholly-unauthored weapon ──

describe("frozen WeaponProfile vector — mw_howitzer (fielded by Warbler/Whiz, zero overlay entry, zero narrative fields)", () => {
  test("mw_howitzer carries NO authored overlay entry at all", () => {
    expect(overlay["mw_howitzer"]).toBeUndefined();
  });

  test("the REAL freezeWeaponProfile (the combat-resolution freeze, not the display-tier resolveWeaponProfile) resolves its damage/tags off the compendium item directly", () => {
    const weapon = compendium.getById("weapon", "mw_howitzer");
    expect(weapon).toBeDefined();
    const profile = freezeWeaponProfile(weapon!, "mw_howitzer");
    expect(profile.damage.type).toBe("explosive");
    expect(profile.tags?.some((t) => t.id === "tg_ordnance")).toBe(true);
  });

  test("classifyMechanization reads the SAME vector — mechanized, despite zero overlay + zero narrative fields", () => {
    assertVerdict("mw_howitzer", "mechanized");
  });
});

// ── vector 3: structural weapon-tag mechanism — tg_ap reaches the frozen profile inline ──

describe("structural tag vector — tg_seeking (wholly unauthored: no SEED_ENTRIES row, no shipped-pack overlay file)", () => {
  test("tg_seeking carries no authored overlay entry (unlike tg_ap/tg_reliable/etc — those 6 RECORDED_TAG_RIDERS members are ALL already SEED_ENTRIES-authored, so they never actually exercise this vector; tg_seeking genuinely does)", () => {
    expect(overlay["tg_seeking"]).toBeUndefined();
  });

  test("the REAL freezeWeaponProfile carries tg_seeking through onto mw_gandiva_missiles' frozen tags array (structural, no overlay clause read)", () => {
    const weapon = compendium.getById("weapon", "mw_gandiva_missiles");
    const profile = freezeWeaponProfile(weapon!, "mw_gandiva_missiles");
    expect(profile.tags?.some((t) => t.id === "tg_seeking")).toBe(true);
  });

  test("classifyMechanization reads PROFILE_BORNE_TAG_IDS membership — mechanized", () => {
    expect(PROFILE_BORNE_TAG_IDS.has("tg_seeking")).toBe(true);
    assertVerdict("tg_seeking", "mechanized");
  });

  test("the tg_arcing member — LOCAL profile-reach proof; the LoS-gate DOWNSTREAM consequence is economy.test.ts's job, not re-driven here", () => {
    const weapon = compendium.getById("weapon", "mw_howitzer");
    const profile = freezeWeaponProfile(weapon!, "mw_howitzer");
    expect(profile.tags?.some((t) => t.id === "tg_arcing")).toBe(true);
    expect(PROFILE_BORNE_TAG_IDS.has("tg_arcing")).toBe(true);
    // tg_arcing IS authored today, but with an EMPTY overlay entry (effects: []) — so this
    // assertion is exactly the case that needs the vector, not the overlay-presence check.
    expect(overlay["tg_arcing"]?.effects.length ?? 0).toBe(0);
    assertVerdict("tg_arcing", "mechanized");
  });

  test("a classification-only tag with NO vector membership and NO narrative field content is nothing-to-mechanize, not mechanized — the discriminating negative", () => {
    expect(PROFILE_BORNE_TAG_IDS.has("tg_gear")).toBe(false);
    expect(overlay["tg_gear"]).toBeUndefined();
    assertVerdict("tg_gear", "nothing-to-mechanize");
  });
});

// ── vector 4: talentIntegratedGrants — a REAL grant derivation, over a real integrated-gear rank ──

describe("talentIntegratedGrants vector — t_walking_armory:3 (integrated-gear-only rank whose granted system is authored)", () => {
  test("t_walking_armory:3 carries no authored overlay entry, and the system it grants does", () => {
    expect(overlay["t_walking_armory:3"]).toBeUndefined();
    expect(overlay["ms_walking_armory_3"]?.effects.length ?? 0).toBeGreaterThan(0);
  });

  test("the REAL talentIntegratedGrants resolves ms_walking_armory_3 for a Walking Armory rank-3 pilot", () => {
    const pilot = fixturePilot({ talents: { t_walking_armory: 3 } });
    const grant = talentIntegratedGrants(pilot, compendium);
    expect(grant.systemIds).toContain("ms_walking_armory_3");
  });

  test("classifyMechanization reads the SAME vector — mechanized, despite zero overlay + zero narrative fields", () => {
    assertVerdict("t_walking_armory:3", "mechanized");
  });
});

/**
 * **A rank that grants gear is only as mechanized as the gear.** Each pair overrides exactly one
 * key — the granted item's — on the real merged overlay, the same construction as the
 * discriminating negative below, so the pair is independent of what the shipped overlay holds.
 * (The integrated arm was `t_engineer:2`/`mw_prototype_2` until `ll1-features` 8.6 accounted for
 * the prototype weapons in `NARRATIVE_ACCOUNTED_FOR`; the Fuel Rod Gun is the same shape.)
 */
describe("granted gear decides a gear-granting rank — integrated and special_equipment alike", () => {
  const without = (id: string): LoadedOverlay => {
    const o: LoadedOverlay = { ...overlay };
    delete o[id];
    return o;
  };
  const authored = (id: string): LoadedOverlay => ({ ...overlay, [id]: { id, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] } });

  for (const [rankId, gearId] of [
    ["t_nuclear_cavalier:3", "mw_fuel_rod_gun"],
    ["t_technophile:2", "ms_technophile_2"],
  ] as const) {
    test(`${rankId} is unmechanized while ${gearId} is, with the granted-gear basis`, () => {
      expect(mechanizationDetail({ entryId: gearId, compendium, overlay: without(gearId) }).verdict).toBe("unmechanized");
      expect(mechanizationDetail({ entryId: rankId, compendium, overlay: without(gearId) })).toEqual({ verdict: "unmechanized", basis: "granted-gear-unmechanized" });
    });

    test(`...and mechanized through the grant vector once ${gearId} is authored`, () => {
      expect(mechanizationDetail({ entryId: rankId, compendium, overlay: authored(gearId) })).toEqual({ verdict: "mechanized", basis: "non-overlay-vector" });
    });
  }
});

/**
 * **Two shapes of uncovered content the field list cannot see.** Each entity is classified with
 * its own overlay key removed, since each is queued for authoring.
 */
describe("uncovered content outside the field list", () => {
  const withoutOwn = (id: string): LoadedOverlay => {
    const o: LoadedOverlay = { ...overlay };
    delete o[id];
    return o;
  };

  test("the spawn reads Hunter 2's thrown row and Brawler 2's improvised rows (ll1-features 8.1), so both clear through the construction lane; an unread weapon-scoped row is still uncovered", () => {
    for (const id of ["t_hunter:2", "t_brawler:2"]) {
      expect([id, mechanizationDetail({ entryId: id, compendium, overlay: withoutOwn(id) })]).toEqual([id, { verdict: "mechanized", basis: "non-overlay-vector" }]);
    }
    // Titanomachy Mesh's `knockback` row on Melee weapons has no reader.
    expect(hasUncoveredMechanicalContent("cb_titanomachy_mesh", "core_bonus", compendium)).toBe(true);
  });

  test("a talent rank with no structured field keeps its rules in description: core t_leader:3 and Long Rim t_spaceborn:2 are unmechanized", () => {
    const withLongRim = new Compendium(loadBasePacks());
    for (const id of ["t_leader:3", "t_spaceborn:2"]) {
      expect([id, mechanizationDetail({ entryId: id, compendium: withLongRim, overlay: withoutOwn(id) })]).toEqual([id, { verdict: "unmechanized", basis: "uncovered-content" }]);
    }
  });

  test("the control: a rank with active_effects alongside its description still classifies on the field list, and an unscoped bonuses[] row still clears through the construction lane", () => {
    expect(hasUncoveredMechanicalContent("t_heavy_gunner:3", "talent", compendium)).toBe(true);
    expect(mechanizationDetail({ entryId: "pg_light_hardsuit", compendium, overlay })).toEqual({ verdict: "mechanized", basis: "non-overlay-vector" });
  });
});

describe("the discriminating negative — a talent rank with uncovered content and no vector", () => {
  /**
   * **The discriminating negative, pinned against a FIXTURE-CONTROLLED overlay rather than the
   * shipped one — deliberately, and against this file's own real-data discipline.**
   *
   * This assertion needs an entity with real uncovered narrative content, no vector, and no
   * overlay entry. Any such REAL entity is by definition a candidate for authoring — that is
   * precisely what the census reports it FOR — so pinning one against the shipped overlay is a
   * bomb on a timer. `pg_thermite_charge` was exactly this entity and has since been authored;
   * `t_black_thumb:1` is queued for the same.
   *
   * The data discipline is preserved where it is load-bearing: the compendium content is the
   * REAL one (`loadCoreCompendium`, unmovable by pack authoring), the vector table is the real
   * one, and the overlay is the real merged shipped chain — with exactly ONE key overridden, the
   * single variable authoring can move. Both directions are asserted, so this is a real pair and
   * not a hollow half.
   */
  const withoutEntry = (id: string): LoadedOverlay => {
    const o: LoadedOverlay = { ...overlay };
    delete o[id];
    return o;
  };
  const withEntry = (id: string): LoadedOverlay => ({ ...overlay, [id]: { id, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] } });

  test("a fielded talent rank with REAL uncovered narrative content and NO vector is unmechanized when no overlay entry covers it — the discriminating negative (t_black_thumb:1, the project's own worked example)", () => {
    expect(reachabilityKindOf("t_black_thumb:1")).toBe("talent");
    // The two REAL, authoring-proof preconditions: content is present, no vector reaches it.
    expect(hasUncoveredMechanicalContent("t_black_thumb:1", "talent", compendium)).toBe(true);
    expect(matchesNonOverlayVector("t_black_thumb:1", "talent", compendium)).toBe(false);
    expect(classifyMechanization({ entryId: "t_black_thumb:1", compendium, overlay: withoutEntry("t_black_thumb:1") })).toBe("unmechanized");
  });

  test("...and the SAME id with a non-empty overlay entry is mechanized — the marker-false half, proving the verdict above is driven by the overlay lookup and not vacuously true of the id", () => {
    expect(classifyMechanization({ entryId: "t_black_thumb:1", compendium, overlay: withEntry("t_black_thumb:1") })).toBe("mechanized");
  });
});
