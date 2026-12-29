/**
 * **The unmechanized-content classifier** — the sensor that answers, per compendium entity,
 * whether its RAW mechanical content actually reaches combat. Everything downstream (the CLI
 * census verb, the pilot/mech-sheet chips, the deploy-picker sub-tag) reads
 * {@link classifyMechanization}'s verdict and nothing else.
 *
 * **The measured trap this module exists to avoid:** "has an
 * authored overlay entry" is the WRONG predicate. Checked against the real corpus
 * (`loadBasePacks()` + the shipped `packs/core-rulebook/sidecar`), that naive predicate
 * produces 375 findings — of which ~149 are entities that already work fine through a
 * non-overlay mechanism (a weapon's frozen stat block, an inline engine tag read, the
 * construction-lane bonus fold) and ~4 are integrated-gear-only talent ranks that mechanize
 * through `talentIntegratedGrants`. A diagnostic that reports all 375 trains everyone to
 * ignore it — a cry-wolf number. The four-verdict derivation below is
 * the fix: it asks *does this entity's RAW mechanical content reach combat through ANY wired
 * vector* rather than *does an overlay entry exist*.
 *
 * **The four verdicts:**
 *   - **`mechanized`** — reaches combat: either a NON-EMPTY overlay entry, or a non-overlay
 *     vector ({@link matchesNonOverlayVector}) covers the entity's entire RAW mechanical
 *     footprint. **An empty overlay entry (`effects: []`) is deliberately NOT `mechanized`** —
 *     it reaches nothing, which is the whole point (`ms_bulwark_mods`, a real un-authored gap —
 *     confirmed 2026-08-06 as demand-blocked at the root, its retired entry file (`git show 4a83ea50:packs/core-rulebook/entries/systems/ms_bulwark_mods/candidate.json`) naming the exact
 *     missing engine seam rather than claiming there is nothing to author — is byte-identical in
 *     shape to `ms_manipulators`, a genuine RAW no-op, until the `ruledNarrative` marker tells
 *     them apart).
 *   - **`nothing-to-mechanize`** — RAW confers no mechanical content at all: none of the
 *     per-type {@link MECHANICAL_CONTENT_FIELDS} carries content, AND no vector applies.
 *     Provably nothing to author (`pg_smart_scope`: zero `effect`, zero `actions`, zero
 *     `bonuses`).
 *   - **`ruled-narrative`** — an authored human ruling that RAW confers no combat mechanic here
 *     (`ms_manipulators`'s "too small to have any combat benefit"). Decided by exactly one
 *     thing: the entry carries the `ruledNarrative` marker (`OverlayEntry.ruledNarrative`),
 *     which records the ruling AND cites where the human wrote it. Nothing infers
 *     this verdict — an entity with no marker stays `unmechanized` and is reported, which is
 *     what keeps the marker a transcription of rulings rather than a way to make them.
 *   - **`unmechanized`** — everything else: RAW confers real mechanical content (a
 *     `MECHANICAL_CONTENT_FIELDS` field is non-empty) that no vector and no non-empty overlay
 *     entry covers. **This is the reported gap** — `t_black_thumb:1` is the worked example
 *     (Long Rim, "Flesh to Metal" grants a quick-action dismount + a shield; frozen into
 *     `pilotEffectIds` by `freezePilotEffectIds` regardless of whether an overlay entry
 *     exists).
 *
 * **Verdict computation order — NOT the order the verdict list above reads in, and that
 * divergence is deliberate and measured, not a shortcut.** "mechanized: a non-empty overlay
 * entry, OR a non-overlay vector", read literally and applied entity-wide,
 * that would make EVERY compendium weapon `mechanized` outright (the frozen `WeaponProfile`
 * vector always resolves a weapon's stat block), silently clearing the real gap: **the ~26
 * unfielded LL1+ weapons that carry genuine narrative `effect`/`on_hit`/`on_crit` text the
 * profile does NOT read.** Checked against the real corpus, ALL 14 mech weapons + 5 pilot
 * weapons the five real pilots field carry ZERO narrative-field content (confirmed by
 * `mechanizationVectors.pin.test.ts`'s carrier-kind coverage and the census pin below) — so
 * for them, "the profile vector covers the entity's ENTIRE RAW mechanical footprint" and
 * "the profile vector covers SOME of it" are indistinguishable. They stop being
 * indistinguishable the moment a weapon ALSO carries real narrative text the profile can't
 * reach. So the actual rule this module implements is: **check for un-covered narrative
 * content FIRST; only fall through to the vector check when none exists.** This reproduces
 * every verified case (see the module doc's worked examples below) and is the version that
 * does NOT silently clear the 26-weapon residue. A weapon/tag/talent-rank entity whose
 * narrative fields are ALL empty is `mechanized` via the vector (its whole RAW footprint IS
 * the stat block / structural tag, and that reaches); one that also carries real narrative
 * text is `unmechanized` regardless of the vector, because the vector never reads narrative
 * text — it reads the structural fields the {@link MECHANICAL_CONTENT_FIELDS} lists
 * deliberately exclude (`damage`/`range`/`tags` for a weapon, `bonuses` for the construction
 * lane, handled as its own always-applicable vector below rather than a "content field").
 *
 * **Worked examples, each independently checked against the real corpus (not asserted):**
 *   - `t_engineer:3`/`t_nuclear_cavalier:3`/`t_walking_armory:3` — carry ONLY
 *     `name`/`description`/`integrated`/`exclusive` (zero `active_effects`/`actions`/
 *     `bonuses`/`counters`/`deployables`) → no uncovered content → the `talentIntegratedGrants`
 *     vector fires (non-empty `integrated`) → `mechanized`, because the gear each grants is
 *     itself mechanized. `t_engineer:2` has the same shape, but its `mw_prototype_2` is
 *     `unmechanized`, so the rank is too (basis `granted-gear-unmechanized`); `special_equipment`
 *     (Technophile's NHPs) is judged the same way.
 *   - `pg_light_hardsuit` — ships an EMPTY overlay entry (`effects: []`) but a non-empty
 *     `bonuses` array (`pilot_hp`/`pilot_evasion`/`pilot_edef`/`pilot_speed`, folded at build
 *     time by `collectPilotGearBonuses`/`compute.ts`) and ZERO narrative-field content (no
 *     `effect`/`actions`) → the construction-lane vector fires with nothing left uncovered →
 *     `mechanized`, even though the overlay is empty. This is the case that proves the
 *     empty-overlay rule and the vector check are independent, not layered the way a naive
 *     reading of the verdict list would suggest.
 *   - `ms_manipulators` — ships an EMPTY overlay entry AND a non-empty `effect` string ("too
 *     small to have any combat benefit") → uncovered content exists (the field check doesn't
 *     know the prose is a self-disclaiming no-op), so it would read `unmechanized` on the field
 *     check alone. It ships the `ruledNarrative` marker, which is what makes it
 *     `ruled-narrative` and finally tells it apart from `ms_bulwark_mods` — byte-identical
 *     before the marker existed, and a real un-authored gap.
 *   - `ms_personalizations` / `ms_comp_con_class_assistant_unit` / the pilot Signature weapons —
 *     the four **false positives** the field-presence check produces on the real fielded sheets,
 *     and the reason {@link NARRATIVE_ACCOUNTED_FOR} exists. Each carries a non-blank narrative
 *     field whose content a human has ALREADY traced to wired engine code; the field check
 *     cannot tell a restatement of a reached mechanism from a genuine gap, so without the
 *     exception all four report as `unmechanized` on sheets where the mechanism demonstrably
 *     works. See that table for the per-entity reader + ruling citations.
 *
 * **What this module does NOT answer, stated plainly so no surface over-reads it:
 * `mechanized` means "reaches combat through a named vector or a non-empty authored overlay
 * entry" — NOT "a player can trigger it from the browser."** The workspace's standing
 * "mechanized ≠ reachable" lesson applies here in full: `ms_stable_structure` (authored, but
 * `scopeSaveModifiers` strips its bonus because no shipped content authors `force_save.cause`)
 * and `ms_custom_paint_job` (authored, but the `track_damage` event family is inert and no
 * compendium `actions[]` mints a bar row) both classify `mechanized` while a table cannot
 * actually cause either. That is a deliberate scope line, not a defect: this classifier's job
 * is "is there anything to author", and both of those ARE authored — their gaps are wiring
 * defects with their own owners, not authoring gaps.
 *
 * **The derivation never treats an entry's own `notes`/`prose` as evidence of anything —
 * stated explicitly because the incident that proves why it matters already happened.**
 * `classifyMechanization` keys ONLY on the merged overlay's `effects.length`,
 * {@link reachabilityKindOf}, the raw compendium mechanical fields
 * ({@link MECHANICAL_CONTENT_FIELDS}), {@link matchesNonOverlayVector}, and the
 * {@link NARRATIVE_ACCOUNTED_FOR} id set — it never reads `notes`/`prose` at runtime; those
 * strings appear only as human-facing *provenance* inside {@link NARRATIVE_ACCOUNTED_FOR}, never
 * as a runtime input. An entry claiming, in its own `notes`, that it is "intentionally empty" or
 * "nothing to author" is **not a clearing input** — `pg_thermite_charge` carried exactly such a
 * ruling (an "INTENTIONALLY EMPTY overlay" claim), that ruling rested on a false premise, and the
 * entry was mechanized (a real `deploy_mine` clause, the `thermite-charge` lane) shortly
 * afterward. Had the derivation trusted that prose, it would have been wrong; because it never
 * reads prose at all, `classifyMechanization`'s answer for that entry was correct both before and
 * after the authoring — only this file's own worked-example prose needed to move.
 *
 * A member of {@link NARRATIVE_ACCOUNTED_FOR} makes the same point structurally: its `ruling`
 * field is **human authorization to transcribe, never the evidence itself** — the table
 * TRANSCRIBES a pre-existing human ruling, it never manufactures one from an entry's
 * self-description. The `reader` field — a verified, cited engine code path — is the actual
 * evidence, and the table's own discipline (both fields required by the type) means a member
 * without a traced `reader` must not exist. See {@link AccountedNarrative}'s doc for the full
 * membership rule.
 */

import type { Compendium, ItemType } from "@lancer-vtt/compendium";
import type { LoadedOverlay } from "./loader";
import { reachabilityKindOf, type ReachabilityKind } from "./coverage";
import { RECORDED_TAG_RIDERS } from "./coverage";

// ── the four verdicts ─────────────────────────────────────────────────────────────────

export type MechanizationVerdict = "mechanized" | "nothing-to-mechanize" | "ruled-narrative" | "unmechanized";

// ── the per-type mechanical-content field list (hand-maintained, per kind) ─────────────

/**
 * The RAW fields that carry an entity's own narrative/active-ability content, per
 * {@link ReachabilityKind} — **the measured 2× trap this table exists to close.** Talent
 * ranks put their rules text in `active_effects` (+ `actions`), **never** `effect` — systems /
 * pilot gear / core bonuses use `effect`. Checking ONLY `effect` against the real shipped
 * corpus (`loadCorePack()` + `packs/core-rulebook/sidecar`) finds **0** combat-mechanical
 * unauthored core talent ranks (talent ranks never carry that field name at all — the field
 * check silently clears every one of them); the correct per-type check — `active_effects` ∪
 * `actions` ∪ `deployables` ∪ `counters`, still never `effect` — finds **33**, matching the
 * tracker's own worked example (`t_heavy_gunner:3`, "Bracketing Fire", is one of the 33; it
 * carries `active_effects` and nothing else). See `mechanizationVectors.pin.test.ts`'s red
 * witness 1 for the runtime proof that deleting `active_effects` from this list moves that
 * count.
 *
 * **`description` is deliberately EXCLUDED from every row**, even though a talent rank's
 * prose sometimes restates its `active_effects` content there too — every rank in the corpus
 * carries a non-empty `description` (it's the flavor/summary field), so including it would
 * make the field check universally true and useless as a discriminator (45 of 45 unauthored
 * core+Long-Rim talent ranks would "carry content", the same false-cry-wolf failure mode as
 * the naive overlay-presence predicate this whole module exists to replace).
 *
 * **`bonuses` is deliberately EXCLUDED from every row** — not because it never carries real
 * content, but because a non-empty `bonuses[]` array is ALWAYS read by the construction-lane
 * vector (`collectMechBonuses`/`collectPilotBonuses`/`collectPilotGearBonuses`,
 * `packages/rules/src/compute.ts`) regardless of the overlay, so it belongs in
 * {@link matchesNonOverlayVector} (checked independently), never in the "uncovered content"
 * list — see `ms_personalizations` in the module doc's worked examples for why conflating the
 * two would misclassify a real, live, construction-lane-mechanized system as `unmechanized`.
 *
 * **`weapon`'s list adds `on_attack`/`on_crit`/`on_hit`** (present in `weapons.json` but not
 * in `systems.json`/`core_bonuses.json`/`pilot_gear.json`) — trigger-scoped ability text a
 * weapon can carry beyond its stat block; the frozen `WeaponProfile` vector never reads these.
 * **`tag`'s list is empty** — `tags.json`'s schema (`TagSchema`) carries no `effect`/
 * `active_effects`/`actions`/`deployables`/`counters`/`bonuses` field at all, only `name` /
 * `description` / `filter_ignore` / `hidden`; a tag's real mechanical footprint is either an
 * authored overlay rider or a purely structural, non-overlay mechanism (a `weapon.tags?.some`
 * inline read) — see {@link PROFILE_BORNE_TAG_IDS}.
 *
 * **Disclosed gap, not silently assumed:** `weapon.profiles` (a weapon's alternate-fire-mode
 * array, e.g. ammo-select weapons) can carry its own nested `damage`/`tags`/`effect` content
 * this list does not walk into. No fielded weapon in the census pin's scope uses `profiles`
 * (confirmed against `reference/lancer-data/lib/weapons.json`), so this is untested territory
 * rather than a known-wrong answer — a future widening of the census beyond the five fielded
 * sheets should walk `profiles` too.
 */
const BASE_CONTENT_FIELDS = ["effect", "active_effects", "actions", "deployables", "counters"] as const;

export const MECHANICAL_CONTENT_FIELDS: Record<ReachabilityKind, readonly string[]> = {
  talent: ["active_effects", "actions", "deployables", "counters"],
  system: [...BASE_CONTENT_FIELDS],
  weapon: ["effect", "actions", "deployables", "on_attack", "on_crit", "on_hit"],
  tag: [],
  core_bonus: [...BASE_CONTENT_FIELDS, "mounted_effect"],
  pilot_gear: [...BASE_CONTENT_FIELDS],
  // `npc_feature` (`coverage.ts`'s `reachabilityKindOf` classifies `npcf_*` ids) —
  // `RawNpcFeature` (`weaponProfile.ts`) carries `effect` (display rule text), `actions` (action
  // blocks) and `deployables` (v3's deploy-only Systems: Razor Swarms, Mobile Printer, the Support's
  // drones); it has no `active_effects`/`counters` field. Resolved off the NPC pack through
  // `ITEM_TYPE_OF_KIND.npc_feature` (`npc-trait-sweep`: the NPC inspector's and `encounter add
  // --npc`'s "not automated — GM rules this" marker reads this verdict, so an unauthored Trait like
  // the Sniper's Climber is visible at the table). A deployable is uncovered content until an
  // authored `deploy_object` places it (`npc-gaps` 1.2). A Weapon feature's `on_attack`/`on_hit`/
  // `on_crit` rider is too, whether prose (the Harpoon Cannon's pull) or v3's structured
  // `{ detail, add_status }` (the Nail Gun's Immobilize save): `freezeNpcWeapon` freezes neither
  // (`npc-gaps` 1.7).
  npc_feature: ["effect", "actions", "deployables", "on_attack", "on_hit", "on_crit"],
};

/** The `ItemType` a {@link ReachabilityKind} resolves against in the `Compendium` — every kind except `talent`, which needs the rank-array indirection {@link talentRankSource} performs instead. */
const ITEM_TYPE_OF_KIND: Partial<Record<ReachabilityKind, ItemType>> = {
  system: "system",
  weapon: "weapon",
  tag: "tag",
  core_bonus: "core_bonus",
  pilot_gear: "pilot_gear",
  npc_feature: "npc_feature",
};

/** True if `v` is non-blank content by the same "has real content" test the census/coverage tooling uses: a non-empty array, a non-empty (trimmed) string, or any other defined non-null value. */
function isNonBlank(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "string") return v.trim().length > 0;
  return true;
}

/** Parse a talent-rank entry id (`t_<slug>:<rank>`) into its base talent id + 1-based rank, or `undefined` if `id` isn't shaped like one. Mirrors `coverage.ts`'s `reachabilityKindOf` regex. */
function parseTalentRankId(id: string): { talentId: string; rank: number } | undefined {
  const m = /^(t_[a-z0-9_]+):(\d+)$/.exec(id);
  if (!m) return undefined;
  return { talentId: m[1]!, rank: Number(m[2]) };
}

/** The raw JSON object to read {@link MECHANICAL_CONTENT_FIELDS}/`bonuses`/`integrated` off, for any classified kind. A talent rank is one entry in the base talent's `ranks[]` array (0-indexed by `rank - 1`) — every other kind resolves directly by id. `undefined` when the id doesn't resolve against the loaded compendium at all (an honest no-op, matching the rest of this codebase's unresolved-id convention). */
function rawFieldSource(entryId: string, kind: ReachabilityKind, compendium: Compendium): Record<string, unknown> | undefined {
  if (kind === "talent") {
    const parsed = parseTalentRankId(entryId);
    if (!parsed) return undefined;
    const talent = compendium.getById("talent", parsed.talentId);
    if (!talent) return undefined;
    const rank = talent.ranks[parsed.rank - 1] as Record<string, unknown> | undefined;
    return rank;
  }
  const itemType = ITEM_TYPE_OF_KIND[kind];
  if (!itemType) return undefined;
  return compendium.getById(itemType, entryId) as Record<string, unknown> | undefined;
}

/**
 * Whether `entryId` carries RAW mechanical content ({@link MECHANICAL_CONTENT_FIELDS}) that
 * no vector covers — the "uncovered narrative content" check {@link classifyMechanization}
 * runs BEFORE the vector check (see the module doc's "verdict computation order" section for
 * why). `false` when the id doesn't resolve at
 * all (nothing to report on an entity we can't even find).
 */
export function hasUncoveredMechanicalContent(entryId: string, kind: ReachabilityKind, compendium: Compendium): boolean {
  const source = rawFieldSource(entryId, kind, compendium);
  if (!source) return false;
  if (MECHANICAL_CONTENT_FIELDS[kind].some((field) => isNonBlank(source[field]))) return true;
  if (BONUS_LANE_KINDS.has(kind) && Array.isArray(source.bonuses) && source.bonuses.some(isWeaponScopedBonus)) return true;
  return kind === "talent" && carriesRulesOnlyInDescription(source);
}

/** The kinds whose raw `bonuses[]` the construction lane reads ({@link matchesNonOverlayVector}'s first arm). */
const BONUS_LANE_KINDS: ReadonlySet<ReachabilityKind> = new Set(["talent", "system", "core_bonus", "pilot_gear"]);

/**
 * A `bonuses[]` row scoped to a weapon (`weapon_types`/`weapon_sizes`) that nothing reads is
 * uncovered content, not the construction-lane vector. `spawn/loadoutFreeze.ts` reads three shapes:
 * `thrown` (Hunter 2's Thrown 5 on Auxiliary Melee) and an `"improvised"` row's `damage`/`knockback`
 * (Brawler 2's Sledgehammer), both `resolveTalentWeaponBonuses`, and a `range` row with
 * `range_types` (External Batteries, `resolveScopedRangeBonuses`). Any other scoped row is.
 */
function isWeaponScopedBonus(row: unknown): boolean {
  if (typeof row !== "object" || row === null) return false;
  const r = row as { id?: unknown; weapon_types?: unknown; weapon_sizes?: unknown; range_types?: unknown };
  if (!isNonBlank(r.weapon_types) && !isNonBlank(r.weapon_sizes)) return false;
  const improvised = Array.isArray(r.weapon_types) && r.weapon_types.includes("improvised");
  return !(r.id === "thrown" || (improvised && (r.id === "damage" || r.id === "knockback")) || (r.id === "range" && isNonBlank(r.range_types)));
}

/** Every talent-rank field that carries structure: the content fields, the construction-lane `bonuses`, and the gear grants. */
const TALENT_RANK_STRUCTURED_FIELDS = [...MECHANICAL_CONTENT_FIELDS.talent, "bonuses", "integrated", "special_equipment"] as const;

/**
 * A talent rank with no structured field at all keeps its rules in `description` alone (Long
 * Rim's Sea Legs and Rodeo, core Leader 3). `description` stays out of
 * {@link MECHANICAL_CONTENT_FIELDS} because every rank carries one; it counts only here, when
 * nothing else could.
 */
function carriesRulesOnlyInDescription(rank: Record<string, unknown>): boolean {
  return isNonBlank(rank.description) && !TALENT_RANK_STRUCTURED_FIELDS.some((field) => isNonBlank(rank[field]));
}

/** The gear a talent rank grants: `integrated` (auto-armed at spawn) and `special_equipment` (Technophile's NHPs, manually equipped). */
function grantedGearIds(rank: Record<string, unknown>): string[] {
  return [rank.integrated, rank.special_equipment].flatMap((ids) => (Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []));
}

// ── the non-overlay vector table (code, not data — hand-maintained + pinned) ───────────

/**
 * The `RECORDED_TAG_RIDERS` (`coverage.ts`) camelCase modifier-tag names, mapped to their
 * compendium tag id — **widened from `RECORDED_TAG_RIDERS`, not restated** (imports the
 * array; this is only the id-spelling translation `coverage.ts` doesn't need because it
 * matches on `mod.tag.name`, not a compendium id). `selfHeat` → `tg_heat_self` is the one
 * non-trivial spelling (verified against the real `tags.json` id list).
 */
const RECORDED_TAG_RIDER_IDS: readonly string[] = RECORDED_TAG_RIDERS.map((name) =>
  name === "selfHeat" ? "tg_heat_self" : `tg_${name}`,
);

/**
 * The full set of weapon-tag ids whose mechanism is **structural** — read directly off the
 * weapon's own frozen `tags`/`range` array by engine code, never through an authored overlay
 * clause — the tag-kind half of {@link matchesNonOverlayVector}'s "frozen WeaponProfile"
 * vector row.
 *
 * **Two provenances, disclosed separately (matching `reachableModifierFacets.pin.test.ts`'s
 * own disclosure discipline):**
 *   - {@link RECORDED_TAG_RIDER_IDS} (ap/overkill/reliable/limited/knockback/loading/smart/
 *     selfHeat/ordnance/thrown) — traced from `coverage.ts`'s own doc comment, itself the
 *     product of the early authoring and LL0-primitives phases' author-agent confirmations that these
 *     mechanisms never read the overlay.
 *   - `blast`/`line`/`cone`/`burst`/`seeking`/`threat` — named in `coverage.ts`'s
 *     `REACHABLE_MODIFIER_FACETS` doc comment's "frozen WeaponProfile" row as profile-borne;
 *     traced from that doc, not independently re-driven here.
 *   - **`arcing` — independently traced for THIS project** (`coverage.ts` does not name it):
 *     `packages/domain/src/encounter/attackRange.ts:202-203`,
 *     `packages/rules/src/encounter/economy.ts:1206-1207` + `:2055-2056`, and
 *     `packages/rules/src/encounter/resolve/attack.ts` all read
 *     `weapon.tags?.some((t) => t.id === "tg_arcing")` INLINE, identically to `tg_seeking`'s
 *     LoS/cover exemption — confirmed by grep of every `isArcing`/`tg_arcing` read site
 *     2026-08-06. `tg_arcing` is authored today (`packs/core-rulebook/sidecar/overlay/
 *     tg_arcing.json` is `{"effects": []}` — EMPTY, so the overlay-presence check alone would
 *     NOT mark it mechanized), and it is fielded (Howitzer, Mortar) — this vector member is
 *     exactly what keeps it out of the reported-gap list.
 *
 * A tag NOT in this set (`tg_gear`, `tg_pilot_weapon`, `tg_sidearm`, `tg_personal_armor`,
 * `tg_unique`, …) is a pure classification/filter tag with no RAW mechanical footprint of its
 * own — {@link MECHANICAL_CONTENT_FIELDS}`.tag` being empty means it lands
 * `nothing-to-mechanize` when unauthored, correctly (there is nothing to author).
 */
export const PROFILE_BORNE_TAG_IDS: ReadonlySet<string> = new Set([
  ...RECORDED_TAG_RIDER_IDS,
  "tg_blast",
  "tg_line",
  "tg_cone",
  "tg_burst",
  "tg_seeking",
  "tg_threat",
  "tg_arcing",
]);

/**
 * Whether `entryId`'s RAW mechanical footprint reaches combat through a **non-overlay**
 * vector — made concrete + runtime-pinned (`mechanizationVectors.pin.test.ts`).
 * Four members, each traced to its reader (kept in lock-step with the real wiring, same
 * discipline as `coverage.ts`'s `REACHABLE_MODIFIER_FACETS`/`REACHABLE_TRIGGER_POINTS`):
 *
 *   1. **construction-lane `bonuses[]`** — `talent`/`system`/`core_bonus`/`pilot_gear` kinds
 *      only (`compute.ts`'s `collectPilotBonuses`/`collectMechBonuses`/
 *      `collectPilotGearBonuses` all read a raw `bonuses` array unconditionally, no overlay
 *      involved). A non-empty `bonuses` array on the raw compendium object/rank ⇒ reaches.
 *   2. **frozen `WeaponProfile`** (`packages/rules/src/encounter/weaponProfile.ts`'s
 *      `freezeWeaponProfile`, the COMBAT-RESOLUTION freeze — NOT the display-tier
 *      `weaponProfileResolve.ts`, a different module for the roster/mod-preview UI) —
 *      `weapon` kind: ALWAYS matches (every compendium weapon's damage/range/tag block, plus
 *      structural inline reads off that same frozen tag list — the `tg_seeking`/`tg_arcing`
 *      LoS exemption, the `variable`-damage-type fire-time prompt — resolve unconditionally;
 *      this vector covers exactly that stat-block-and-structural-read footprint, which is why
 *      {@link MECHANICAL_CONTENT_FIELDS}`.weapon` deliberately excludes `damage`/`range`/
 *      `tags` — those are the vector's job, not the "uncovered content" check's). **Also
 *      matches a `pilot_gear`-kind entry whose raw `type === "Weapon"`** (Archaic Melee,
 *      Light/Medium/Heavy A/C, the Signature weapons) — `spawn.ts`'s `freezePilotGearWeapons`
 *      reuses `freezeWeaponProfile` verbatim, so a weapon-typed `pg_*` id gets the identical
 *      vector, gated on the raw `type` field (`reachabilityKindOf` can't distinguish a
 *      weapon-typed `pg_*` id from an armor/gear one by id shape alone).
 *   3. **structural tag mechanism** — `tag` kind: matches iff `entryId` is in
 *      {@link PROFILE_BORNE_TAG_IDS}.
 *   4. **`talentIntegratedGrants`** (`packages/domain/src/talentIntegratedGear.ts`) —
 *      `talent` kind only: a non-empty `integrated` or `special_equipment` array on the rank
 *      (the rank's entire content IS "grants this gear": `integrated` auto-arms at spawn,
 *      `special_equipment` unlocks a manual equip). {@link mechanizationDetail} reports the rank
 *      `unmechanized` first when any granted item is.
 *
 * **Engine-intrinsic `SEED_ENTRIES` are deliberately NOT a member here** — unlike the other
 * three, that vector is subsumed by {@link classifyMechanization}'s own overlay lookup: a
 * `SEED_ENTRIES`-sourced id already resolves through `SEED_OVERLAY`, which is merged into
 * whatever `LoadedOverlay` the caller passes in (`mergeOverlays(SEED_OVERLAY, …)`, the same
 * merge `WorldRooms.boot` performs) — so a non-empty seed entry is already caught by the
 * plain "non-empty overlay entry" check, with no special-case code needed. Listed here as a
 * vector for completeness of the derivation's account; implemented as a no-op.
 */
export function matchesNonOverlayVector(entryId: string, kind: ReachabilityKind, compendium: Compendium): boolean {
  const source = rawFieldSource(entryId, kind, compendium);
  if (!source) return false;
  if ((kind === "talent" || kind === "system" || kind === "core_bonus" || kind === "pilot_gear") && isNonBlank(source.bonuses)) {
    return true;
  }
  if (kind === "weapon") return true;
  // A `pg_*` entry typed `"Weapon"` (Archaic Melee, Light/Medium/Heavy A/C, the Signature
  // weapons) freezes through the SAME `freezeWeaponProfile` mech weapons do
  // (`spawn.ts`'s `freezePilotGearWeapons` — verified 2026-08-06, "reuses freezeWeaponProfile
  // verbatim") — so it carries the identical frozen-profile vector, just gated on the raw
  // `type` field since `reachabilityKindOf` can't distinguish a weapon-typed `pg_*` id from an
  // armor/gear one by id shape alone.
  if (kind === "pilot_gear" && typeof source.type === "string" && source.type.toLowerCase() === "weapon") return true;
  if (kind === "tag") return PROFILE_BORNE_TAG_IDS.has(entryId);
  // Only as far as the granted gear itself reaches: `mechanizationDetail` reports a rank whose
  // gear is unmechanized before this vector can clear it.
  if (kind === "talent" && grantedGearIds(source).length > 0) return true;
  // An NPC feature's `bonuses[]` fold into the frozen stat block at spawn (`applyNpcStatBonuses`,
  // `spawn/npc.ts`); a Weapon-typed feature freezes through `freezeNpcWeapon`, the NPC twin of
  // the frozen-profile vector.
  if (kind === "npc_feature" && (isNonBlank(source.bonuses) || (typeof source.type === "string" && source.type.toLowerCase() === "weapon"))) return true;
  return false;
}

// ── the accounted-narrative exception table (the false-positive fix) ──────────────────

/**
 * One {@link NARRATIVE_ACCOUNTED_FOR} member. **All three fields are required by the type on
 * purpose** — the discipline this table carries is "every member cites BOTH the reader code it
 * was traced to AND the pre-existing human ruling it transcribes", and a required field is a
 * stronger guarantee of that than a comment convention (`PROFILE_BORNE_TAG_IDS` and
 * `coverage.ts`'s `REACHABLE_MODIFIER_FACETS` carry the same discipline in prose only).
 * `mechanizationCensus.pin.test.ts` additionally pins that every member is non-blank and that
 * every member would ACTUALLY be a false positive without the exception (i.e. still carries
 * uncovered narrative content by the field check) — so a member that stops being needed goes
 * red instead of rotting in place.
 */
export type AccountedNarrative = {
  /** What actually accounts for the entity's narrative text — the one-line claim the two citations below back up. */
  readonly account: string;
  /** The wired engine code that reaches the mechanism the narrative text describes. Verified by hand at the time of writing; keep in lock-step with the real wiring. */
  readonly reader: string;
  /** Where the pre-existing human ruling is written down. This table TRANSCRIBES rulings — it never makes one. */
  readonly ruling: string;
};

/**
 * The twelve NPC features whose whole `effect` restates their `bonuses[]`, which `spawnNpc` folds
 * into the frozen stat block (`npc-gaps` 1.7). Each pair is the id and what its text says.
 */
const NPC_STAT_FOLDS: readonly (readonly [string, string])[] = [
  ["npcf_reinforced_commander", "+1 Structure and +1 Stress"],
  ["npcf_reinforced_ultra", "+3 Structure and +3 Stress"],
  ["npcf_reinforced_veteran", "+1 Structure and +1 Stress"],
  ["npcf_resilient_ultra", "+5 HP"],
  ["npcf_armored_hull_ship", "+5 HP"],
  ["npcf_bonus_hp_rpv", "+5 HP (the rest is flavor: it survives a hit that would kill a human pilot)"],
  ["npcf_veteran_human", "+{2/4/6} HP"],
  ["npcf_armored_human", "+1 Armor"],
  ["npcf_armored_human_enhanced", "+2 Armor"],
  ["npcf_armored_squad", "+1 Armor"],
  ["npcf_shock_and_awe_ultra", "two turns a round, a third against five or more hostiles (`activations`, `activations_pct`), and reactions regained each turn, which every NPC gets at each turn start (`activation.ts`)"],
  ["npcf_evasive_ultra", "+4 Evasion to a maximum of 20, and -1 Structure"],
];

function npcStatFold(says: string): AccountedNarrative {
  return {
    account: `Its \`effect\` (${says}) is exactly its \`bonuses\` array, which the NPC spawn folds into the frozen stat block.`,
    reader:
      "`packages/rules/src/encounter/spawn/npc.ts` `applyNpcStatBonuses` maps each bonus id through `BONUS_STAT_MAP` (or the `activations` lists), tier-resolves it, folds it with `applyBonus` and caps a bonused Evasion or E-Defense at 20; `spawnNpc` freezes the result onto `base`. Verified 2026-10-10 by reading those sites; `spawn.test.ts` pins the folds.",
    ruling:
      "`roadmap/npc-readiness.md` (2026-10-10 audit) shared mechanic 4: \"False positives on 13 features that work: Chaff Launchers, and 12 pure stat folds whose `effect` restates their `bonuses`\", and `projects/npc-gaps.md` task 1.7.",
  };
}

/**
 * **Entities whose narrative-field text is already accounted for — the fix for the classifier's
 * measured false positives on the five real fielded pilot sheets.**
 *
 * {@link hasUncoveredMechanicalContent} is a field-PRESENCE check: it sees a non-blank `effect`
 * / `active_effects` / `actions` and reports a gap. It cannot see that the prose *restates a
 * mechanism the engine already reaches by another route*, nor that a human already ruled the
 * remainder deliberately GM-adjudicated. Measured against the real corpus + the real shipped
 * sidecar, that blind spot produced FOUR false "fiction-only" verdicts on entities the five
 * real pilots actually field — `ms_personalizations` alone is on four of the five sheets. A
 * diagnostic that mislabels working gear as fiction-only kills its own credibility, so those
 * are fixed here rather than excluded from the census.
 *
 * **This is NOT the `ruled-narrative` shape and must not be confused with it.**
 * `ruled-narrative` (the authored `OverlayEntry` marker) means *"a human read this RAW
 * text and ruled it non-combat"* — `ms_manipulators`, `pg_sleeping_bag`. These members are the
 * opposite: the mechanism genuinely IS reached by wired engine code, and a human has already
 * traced which code — a widening of the same hand-maintained-vector-table discipline
 * `matchesNonOverlayVector` carries, touching no pack file.
 *
 * **The membership rule, and why it cannot over-clear:**
 *   - A member is added ONLY when BOTH citations exist and were verified by hand — the reader
 *     code was read, and the ruling pre-dates this table. An entity with a reader but no
 *     pre-existing ruling, or a ruling but no traced reader, is NOT added: it stays
 *     `unmechanized` and is REPORTED. That is the same transcription-only line the
 *     `ruledNarrative` marker draws, and it is what keeps this table out of authoring.
 *   - Membership is **per entity id, never per class**. A deliberately-rejected alternative was
 *     the structural rule *"a `pg_*` entry typed `Weapon` whose only narrative field is
 *     `effect`"*: measured against the real data it is exactly co-extensive today (the three
 *     Signature weapons are the ONLY weapon-typed pilot gear carrying an `effect` at all), but
 *     it clears by SHAPE — a future LCP/Long-Rim pilot weapon carrying a genuine unreached
 *     ability in `effect` would be silently cleared by it and would never be reported. An id
 *     list can only ever clear what a human checked.
 *   - **Disclosed non-member, deliberately:** `pg_heavy_signature` carries a byte-identical
 *     `effect` string to its two Signature siblings and the identical `variable` damage type,
 *     so the reader citation would hold verbatim — but no pre-existing human ruling covers it
 *     (nobody fields it, so the session-1 audit never ruled on it). Per the rule above it is
 *     NOT a member and classifies `unmechanized` today. That is the honest answer under
 *     transcription-only, and the correct fix is a one-line ruling by a human, not an inference
 *     from its siblings.
 */
export const NARRATIVE_ACCOUNTED_FOR: ReadonlyMap<string, AccountedNarrative> = new Map<string, AccountedNarrative>([
  [
    "ms_personalizations",
    {
      account:
        "Its `effect` is two clauses: `+2 HP`, which the construction lane folds for real, and a GM-adjudicated `+1 Accuracy` on a skill check, which a human ruled deliberately advisory. Nothing in the text is an unreached ability.",
      reader:
        "`packages/rules/src/compute.ts:368` folds `collectMechBonuses(...)` through `makeBonusApplier` into the computed mech `hp`; `collectMechBonuses`'s equipped-systems arm (`compute.ts:204-208`) reads each loadout system's raw `bonuses` array, and this system ships `bonuses: [{ id: 'hp', val: 2 }]`. Verified 2026-08-06 by reading both sites; end-to-end proof already exists at `packages/rules/src/compute.test.ts` ('HP = base 15 + system hp bonus(2) = 17').",
      ruling:
        "`git show 4a83ea50:packs/core-rulebook/entries/systems/ms_personalizations/candidate.json`'s `notes`, verbatim: \"ENGINE-NATIVE / vacuous overlay footprint, not a gap … The remaining clause (a GM-established narrative mod, with a conditional +1 Accuracy the GM grants only when it 'would help' a pilot/mech skill check) is out-of-scope narrative … effects: [] is the honest, schema-valid representation.\" Corroborated by the session-1 fielded-capability audit's own row for it: \"live (construction lane) — +2 HP folds at build time (packages/rules/src/compute.ts:368); verified in the frozen bases (Armiger maxHp 14 = 10 + 2 hull + 2). Its GM-agreed +1 Accuracy is correctly advisory.\"",
    },
  ],
  [
    "ms_comp_con_class_assistant_unit",
    {
      account:
        "Its `effect` (grants the AI tag) and its `actions[0]` (the Engage COMP/CON protocol) are BOTH engine-native: the tag-pair facts and the Engage command are read directly off the frozen base by the resolvers, with no overlay-DSL footprint possible. The residual prose ('acts independently with its own action set') was ruled honestly advisory.",
      reader:
        "`packages/rules/src/encounter/tables.ts:113` (`hasActiveCascadeSource` — the `tg_ai`+`tg_no_cascade` self-exemption, read live off `base.equippedSystems`); `packages/rules/src/encounter/economy.ts:2578` (`hasCompConSystem`) + `:2593` (`checkEngageCompConLegality`); `packages/rules/src/encounter/mechActions.ts:302` (the wired core `engage_compcon` row) → `packages/rules/src/encounter/engageCompCon.ts:26` (`engageCompConSteps`). Verified 2026-08-06 by reading every one of those sites.",
      ruling:
        "`git show 4a83ea50:packs/core-rulebook/entries/systems/ms_comp_con_class_assistant_unit/candidate.json`'s `prose`, verbatim: \"NOW MECHANIZED (ai-cascade-subsystem, P1-P4) -- an ENGINE-NATIVE clear … No overlay-DSL footprint is needed or possible for the tag-grant/cascade-immunity/Engage-reachability facts -- the mechanism lives one layer down in the resolvers/economy … so `effects: []` is the honest, schema-valid representation.\" The same ruling names its own proofs (`compConDuplicateRowSuppression.test.ts`, `tables.test.ts`, `engageCompCon.test.ts`).",
    },
  ],
  [
    "pg_light_signature",
    {
      account:
        "Its only narrative field is an `effect` string that restates the damage-type choice. The choice is structural: the pilot's pick (`PilotData.gearDamageTypes`, set on the PILOT sheet's EDIT or `lvtt roster gear-damage`) is frozen over Variable at spawn by `freezePilotGearWeapons`, and with no pick the resolver raises a fire-time prompt off the frozen profile's `damage.type`. The prose adds nothing the engine does not already do.",
      reader:
        "`packages/rules/src/encounter/weaponProfile.ts:86` (`normalizeDamageType` preserves the literal `\"variable\"` into the frozen `WeaponProfile`, which a pilot weapon reaches through `spawn.ts`'s `freezePilotGearWeapons` → the same `freezeWeaponProfile` a mech weapon uses) → `packages/rules/src/encounter/resolve/attackPreRoll.ts` (`dtype === \"variable\"` raises a real `needs_decision` 'Choose <weapon>'s damage type' prompt, and records the answer). Verified 2026-08-06 by reading both sites; the resolver split later moved the second site into `resolve/attackPreRoll.ts`.",
      ruling:
        "The session-1 fielded-capability audit's pilot-weapon ruling, verbatim: \"Pilot weapons — all live (frozen WeaponProfiles, correctly scoped to the pilot and into pilotBlock.weapons): pg_medium_a_c, pg_light_a_c (Sidearm ⇒ Quick Fight), pg_light_signature, pg_medium_signature (both `variable` damage ⇒ a real fire-time type prompt) …\" — the ruling names this exact mechanism as the reason the item is live.",
    },
  ],
  [
    "pg_medium_signature",
    {
      account: "Identical to `pg_light_signature`: same `effect` string, same `variable` damage type, the same pilot pick frozen at spawn and fire-time prompt without one.",
      reader: "Identical to `pg_light_signature`: `weaponProfile.ts:86` → `resolve/attackPreRoll.ts`, reached through `spawn.ts`'s `freezePilotGearWeapons`.",
      ruling: "The same session-1 audit sentence, which names `pg_medium_signature` explicitly alongside `pg_light_signature`.",
    },
  ],

  // ── the CONSTRUCTION-LANE core bonuses ───────────────────────────────────────────────
  //
  // All four read `unmechanized` corpus-wide while the construction lane has in fact wired
  // every one of them. They share one shape:
  // a core bonus whose mechanical content is a MOUNT-ARRAY or RANGE-BAND fact, carried in its
  // own `bonuses[]` rows and read structurally by the construction/spawn lane — never through
  // an authored overlay clause, and never through a `ComputedMechStats` field either, which is
  // why `matchesNonOverlayVector`'s construction-lane arm does not catch them: it can only fire
  // when NO mechanical field carries content, and each of these also ships a non-blank `effect`
  // string restating the same fact in prose. That prose is what the field-presence check sees.
  //
  // **Why this matters more than the fielded census suggests.** Core bonuses are LL1+, so none
  // of these appears on a level-0 sheet and none is caught by the census pin. But the sheet
  // chip is precisely a level-up-and-beyond surface: the first time a pilot takes Improved
  // Armament, an unfixed classifier would label a mount that demonstrably works "fiction-only
  // in this client" — the credibility-killing failure mode this table exists to prevent.
  [
    "cb_neurolink_targeting",
    {
      account:
        "Its `effect` restates a permanent +3 to every Range-type band, which the spawn lane folds onto every frozen weapon profile for real. Nothing in the text is an unreached ability. (This project's own tracker already names it a corpus false positive — 'secretly wired via spawn.ts's dedicated resolvePilotRangeBonus' — and warned a builder off using it as a worked gap example; this entry is that warning turned into the fix.)",
      reader:
        "`packages/rules/src/encounter/spawn.ts:71` (`resolvePilotRangeBonus` reads each held core bonus's raw `bonuses` rows for `{ id: 'range' }`), folded onto every frozen profile's Range-type band(s) at `spawn.ts:947` (`rangeBonus:`). Deliberately NOT read through `compute.ts`'s bonus list — `collectPilotBonuses`' own doc (`compute.ts:248-253`) states that the `range` copy landing there is inert and that `spawn.ts` reads the row directly. End-to-end proof already exists at `packages/rules/src/encounter/spawn.test.ts:438`. Verified 2026-08-13 by reading all three sites.",
      ruling:
        "`git show 4a83ea50:packs/core-rulebook/entries/core-bonuses/cb_neurolink_targeting/candidate.json`'s `notes`, verbatim: \"CONSTRUCTION lane, not overlay … `ModifierContribution` (schema.ts) has no range/spatial-magnitude facet at all … WIRED at `core-bonus-construction-wiring` Phase 1 (`decisions/0107` D2, 2026-07-22): `packages/rules/src/encounter/spawn.ts`'s `resolvePilotRangeBonus` reads each held core bonus's raw `bonuses` rows\".",
    },
  ],
  [
    "cb_improved_armament",
    {
      account:
        "Its `effect` restates 'gain a Flex mount if you have fewer than three mounts', and the construction lane composes exactly that mount for real, cap included. The prose adds nothing the mount composer does not already do.",
      reader:
        "`packages/domain/src/composedMounts.ts:145` (`resolveBonusMountGrant` finds the held bonus's structural `{ id: 'add_mount', val: 'flex' }` row and reads its `max` as the `<3` cap — a structural row read, NOT a hardcoded id check) → `:208` (`storageField: 'improvedArmamentMount'`), backed by `LoadoutData.improvedArmamentMount` (`packages/domain/src/types.ts:148`). `compute.ts:248-253` confirms the copy in the bonus list is inert and that `composedMounts` is the real reader. Verified 2026-08-13 by reading those sites.",
      ruling:
        "`git show 4a83ea50:packs/core-rulebook/entries/core-bonuses/cb_improved_armament/candidate.json`'s `notes`, verbatim: \"CONSTRUCTION lane, correctly-empty overlay footprint … `ModifierContribution`/the atom DSL have no facet or op for 'grant an additional mount slot' at all … WIRED at `core-bonus-construction-wiring` Phase 2 (`decisions/0107` D1, 2026-07-22): a pure `composedMounts(loadout, pilot, compendium)` helper … appends a Flex mount to the composed mount array — read structurally off the held core bonus's `add_mount`/`val:\\\"flex\\\"` row (its `max` encodes the `<3` cap)\". Note the earlier half of that same `notes` field predates the wiring and calls it \"NOT a proven-wired gap — it's an open one\"; the `WIRED at` sentence is the LATER ruling by the project that closed it, and the reader citation above is first-hand confirmation the later one is the true one.",
    },
  ],
  [
    "cb_integrated_weapon",
    {
      account:
        "Its `effect` is two clauses — 'gains a new integrated mount with capacity for one Auxiliary weapon' and 'It can't be modified' — and the construction lane implements BOTH for real (the composed mount, and a hard reducer gate on modding it). The one genuinely unreached remainder, the free-fire-1/round action-economy clause, was ruled out of scope by the same project in writing.",
      reader:
        "`packages/domain/src/composedMounts.ts:145` + `:208` (the structural `{ id: 'add_mount', val: 'aux' }` row read, uncapped) backed by `LoadoutData.integratedWeaponMount` (`packages/domain/src/types.ts:142`); the `no_mods` half is enforced as Gate (0) of `attach_mod` in `packages/domain/src/reducer.ts:1701-1704`, read off `composedMountProvenance` for the target mount rather than a hardcoded id, so it is targeted at this mount alone. Verified 2026-08-13 by reading those sites.",
      ruling:
        "`git show 4a83ea50:packs/core-rulebook/entries/core-bonuses/cb_integrated_weapon/candidate.json`'s `notes`, verbatim: \"CONSTRUCTION-lane … WIRED at `core-bonus-construction-wiring` Phase 3 (`decisions/0107` D1, 2026-07-22): the `add_mount`/`val:\\\"aux\\\"` grant now composes an Aux mount with NO cap … `no_mods` is read structurally off the SAME granting bonus's `{id:\\\"no_mods\\\", val:true}` row via `composedMountProvenance` and enforced as a new Gate (0) in `attach_mod`\". The same `notes` field carries the explicit COORDINATION NOTE ruling the free-fire clause out of scope pending an action-economy primitive — an entry-level classifier cannot express that clause-level remainder, and the entry's own `notes` is where it is recorded.",
    },
  ],
  [
    "cb_mount_retrofitting",
    {
      account:
        "Its `effect` is 'Replace one mount with a Main/Aux mount', and the construction lane performs exactly that swap for real — through a dedicated command, a stored retrofit record, and a composed type override.",
      reader:
        "`packages/domain/src/composedMounts.ts:61` (`MOUNT_RETROFITTING_BONUS_ID`) → `:80` (`applyRetrofitInPlace` presents the named native mount as `type: 'Main/Aux'` while the bonus is held) → `:246` (applied inside the composed mount array); the storage mutation and its lossless inverse are the `retrofit_mount` / `un_retrofit_mount` commands in `packages/domain/src/reducer.ts`, backed by `LoadoutData.retrofit`. Verified 2026-08-13 by reading those sites.",
      ruling:
        "`git show 4a83ea50:packs/core-rulebook/entries/core-bonuses/cb_mount_retrofitting/candidate.json`'s `notes`, verbatim: \"CONSTRUCTION-lane fact, zero overlay-DSL footprint … `ModifierContribution` (schema.ts) has no facet for mount composition … WIRED at `core-bonus-construction-wiring` Phase 4 (`decisions/0107` D3, 2026-07-22): a new `retrofit_mount` roster command … Per D3 the type-swap itself is a COMPOSED override, not a stored type mutation … `effects: []` stays correct — construction wiring, not overlay vocabulary.\" Same stale-then-corrected shape as `cb_improved_armament`: the earlier half of that `notes` calls it \"a genuine domain/construction-layer gap\", and the `WIRED at` sentence is the later, true ruling.",
    },
  ],
  // An LL1 mech weapon whose only narrative field restates the variable-damage prompt
  // (`ll1-features` 2.7).
  [
    "mw_ghoul_nexus",
    {
      account:
        "Its only narrative field is `on_attack`, 'Choose this weapon's damage type.', which restates the variable-damage-type choice the resolver already raises off the frozen profile's `damage.type`. The prose adds nothing the engine does not already do.",
      reader:
        "`packages/rules/src/encounter/weaponProfile.ts` `normalizeDamageType` lower-cases lancer-data's `\"Variable\"` to `\"variable\"` in the frozen `WeaponProfile` (`freezeWeaponProfile`) → `packages/rules/src/encounter/resolve/attackPreRoll.ts` (`dtype === \"variable\"` raises a `needs_decision` 'Choose <weapon>'s damage type' prompt and records the answer). Verified 2026-10-01 by reading both sites; `mechanizationCensus.pin.test.ts` freezes the real compendium weapon and asserts the `variable` type.",
      ruling: "`projects/ll1-features.md` task 2.6, the developer's ruling of 2026-10-01, verbatim: \"ghoul nexus is covered\".",
    },
  ],
  // The three fielded NPC template/trait features whose whole `effect` the spawn freeze carries
  // out (`npc-trait-sweep`: without them the NPC inspector's "not automated — GM rules this"
  // marker would sit on every Elite and on the terraforming rig).
  [
    "npcf_reinforced_elite",
    {
      account: "Its `effect` ('+1 Structure and +1 Stress') is exactly its `bonuses` array, which the NPC spawn folds into the frozen structure and stress tracks.",
      reader:
        "`packages/rules/src/encounter/spawn/npc.ts` `applyNpcStatBonuses` maps the `structure`/`stress` bonus ids through `BONUS_STAT_MAP` and folds them with `applyBonus`; `spawnNpc` freezes the result as `base.maxStructure`/`base.maxStress`. Verified 2026-09-25 by reading both sites.",
      ruling:
        "`projects/npc-features-fielded-roster.md`'s fielded inventory row for the Elite template: \"`npcf_reinforced_elite`, `npcf_ready_and_waiting_elite` | Trait (`bonuses[]`) | … | construction lane; **already work** (`npc-multi-activation`)\", and its 2026-09-24 re-inventory: \"The FULL rows are Elite Reinforced/Ready And Waiting …\".",
    },
  ],
  [
    "npcf_ready_and_waiting_elite",
    {
      account: "Its `effect` ('The Elite takes two separate turns each round') is exactly its `activations: +1` bonus, frozen as the extra activation the activation machine reads.",
      reader:
        "`packages/rules/src/encounter/spawn/npc.ts` `applyNpcStatBonuses` collects `activations` into its own list and returns `extraActivations`; `spawnNpc` freezes `base.extraActivations`, which `maxActivations` (`packages/domain/src/encounter/activation.ts`) turns into a second turn per round. Verified 2026-09-25 by reading those sites.",
      ruling: "The same `projects/npc-features-fielded-roster.md` Elite row and re-inventory sentence, which name this id explicitly (\"two turns per round | construction lane; **already work** (`npc-multi-activation`)\").",
    },
  ],
  [
    "npcf_reinforced_chassis",
    {
      account:
        "Its `effect` ('no heat track and does not overheat; it runs until it is broken') is the class's `heatcap: 0`, which the spawn freeze turns into no heat track; the rest is flavor.",
      reader:
        "`packages/rules/src/encounter/spawn/npc.ts` `spawnNpc` freezes `base.maxHeat` only when the bonused heat cap is positive, so the rig has no heat track (`hasHeatTrack`, `packages/domain/src/encounter/model/capabilities.ts`) and `resolveHeatCascade` never rolls the Overheating table for it. Verified 2026-09-25 by reading those sites.",
      ruling:
        "`projects/npc-features-fielded-roster.md`'s fielded inventory row for the rig: \"`npcf_reinforced_chassis`, `npcf_unarmed_plant` | Trait | no | no heat track (class `heatcap: 0`); mounts no weapons | construction lane / narrative; **non-gaps**\", and its re-inventory's FULL list, which names Reinforced Chassis.",
    },
  ],
  // The Ace's Chaff Launchers: Barrel Roll carries both halves (`npc-gaps` 1.7).
  [
    "npcf_chaff_launchers_ace",
    {
      account:
        "Its `effect` ('[rules text omitted]') is two clauses of Barrel Roll's own entry, which reads this feature's presence by id. Its own overlay entry is `effects: []` by design.",
      reader:
        "`packs/core-rulebook/entries/npcs/barrel-roll-ace.ts` (the soft-cover rider and the tech-attack trigger, each gated on the carrier holding `npcf_chaff_launchers_ace`), proved by `barrel-roll-ace.test.ts`'s Chaff arms. Verified 2026-10-10 by reading both.",
      ruling:
        "`roadmap/npc-readiness.md` (2026-10-10 audit) fielded gap 2: \"`npcf_chaff_launchers_ace` — ok, but shows a false 'not automated' marker\", and `projects/npc-gaps.md` task 1.7, \"drop it on the 13 working features (Chaff Launchers + 12 stat folds)\".",
    },
  ],
  // The Grunt template's two Traits (`npc-gaps` 2.3): each folds its numbers at spawn and the rest is read by id.
  [
    "npcf_chaff_grunt",
    {
      account:
        "Its `effect` is two clauses: 1 HP that can't grow, which is its overwrite `bonuses` row folded at spawn, and no damage on a successful save, which the save paths read off the carrier.",
      reader:
        "`packages/rules/src/encounter/spawn/npc.ts` `applyNpcStatBonuses` folds `{ id: 'hp', val: 1, overwrite: true }`; `packages/rules/src/encounter/grunt.ts` `saveNegatesDamage`, read by `effects/interpret.ts` `interpretForceSaveRoll` (a passed save's `on_pass` branch drops `damage`/`extra_damage` against the saver) and `mine.ts` (a passed mine save deals nothing instead of half). Verified 2026-10-10; proved by `packs/core-rulebook/entries/npcs/chaff-grunt.test.ts`.",
      ruling: "`projects/npc-gaps.md` task 2.3, \"Grunt template halves: no damage on a successful save; destroyed by heat from any source other than its own systems\", from the 2026-10-10 audit's shared mechanic 8.",
    },
  ],
  [
    "npcf_weak_grunt",
    {
      account:
        "Its `effect` is two clauses: at most 1 Structure and 1 Stress, which are its overwrite `bonuses` rows folded at spawn, and destruction by heat from any other source, which every place heat is dealt to a target checks.",
      reader:
        "`packages/rules/src/encounter/spawn/npc.ts` `applyNpcStatBonuses` folds the two overwrite rows; `packages/rules/src/encounter/grunt.ts` `foreignHeatDestroy`, called by `resolve/damage.ts` `routeFinalDamage` (attack and GM Heat damage), `effects/interpret.ts`'s `add_heat` (heat carried by another combatant) and the Jockey's Shred (`referee/refereeIdentityAction.ts`). Verified 2026-10-10; proved by `packs/core-rulebook/entries/npcs/weak-grunt.test.ts`.",
      ruling: "`projects/npc-gaps.md` task 2.3, \"Grunt template halves: no damage on a successful save; destroyed by heat from any source other than its own systems\", from the 2026-10-10 audit's shared mechanic 8.",
    },
  ],
  // The Cataphract's Ram Cannon: its `effect` is the either-mode rule the freeze and the attack gate carry (`npc-gaps` 1.7).
  [
    "npcf_ram_cannon_cataphract",
    {
      account:
        "Its `effect` ('This lance can be used as either a ranged or melee weapon, but not both in the same turn') is the frozen `eitherMode` flag plus a per-turn mode latch. Its `attacks` count is a separate field, not narrative.",
      reader:
        "`packages/rules/src/encounter/weaponProfile.ts` `freezeNpcWeapon` sets `eitherMode` off the `Heavy Melee/Heavy Cannon` line; `packages/rules/src/encounter/resolve/weaponMode.ts` resolves each attack's mode, and `packages/rules/src/encounter/economy/attackGates.ts` `checkWeaponMode` refuses melee beyond Threat and the other mode once one was used this turn (`latchedWeaponMode`). Verified 2026-10-10 by reading those sites.",
      ruling:
        "`roadmap/npc-readiness-items.md` (2026-10-10 audit), the Ram Cannon row: \"partial — stat block resolves; ATTACKS [1,2,2] never read\", which names the attack count as its only gap and does not flag the effect.",
    },
  ],
  // The twelve NPC stat folds whose `effect` restates their `bonuses` (`npc-gaps` 1.7).
  ...NPC_STAT_FOLDS.map(([id, account]): [string, AccountedNarrative] => [id, npcStatFold(account)]),
  // The Engineer's prototype weapons (`ll1-features` 8.6): every Full Repair setting the `effect`
  // describes is a roster field the spawn freezes onto the weapon.
  [
    "mw_prototype_1",
    {
      account:
        "Its `effect` describes Full Repair settings: the Limited roll, which the roster records and the spawn freezes, and the weapon and damage type, which the frozen profile covers (a recorded weapon type sets Threat 1 or Range 10, a recorded damage type replaces Variable, and without one the damage type is prompted per attack).",
      reader:
        "`packages/rules/src/encounter/spawn/prototype.ts` `applyPrototypeConfig`, called by `spawnMech` (`spawn/mech.ts`) on the frozen weapons with the mech's `MechData.prototype` (set by the roster command `set_mech_prototype`, CLI `lvtt roster prototype`): `limitedUses` replaces the frozen `limited`; for ranks 2 and 3 Tweaked Optics adds 1 to `WeaponProfile.accuracy` (read by `resolve/toHit.ts`), Tweaked Computer sets `smart`, and Stripped Reactor Shielding adds the weapon type's area `profiles` (all four without a recorded type) with +2 Heat (Self); a recorded `weaponType` sets the type and its reach, a recorded `damageType` replaces Variable, else `resolve/attackPreRoll.ts` prompts for it. Verified 2026-10-04 by reading those sites; proved by `packs/core-rulebook/entries/weapons/prototype-2.test.ts`.",
      ruling: "`projects/ll1-features.md` task 8.6: a driver pick (overnight) of 2026-10-04 that the foreman approved, open for the developer to overturn (owed task 12.7). It follows `projects/pack-entry-rules-fixes.md` D2's recommendation (1), \"honor COMP/CON's maxUseOverride (the player types the roll) and freeze it as limited\".",
    },
  ],
  [
    "mw_prototype_2",
    {
      account:
        "Its `effect` is Prototype Weapon I's settings plus two Revision picks; the roster records the picks and the Limited roll and the spawn freezes them onto the weapon (Optics as +1 Accuracy, Computer as Smart, Shielding as four alternate area profiles at +2 heat).",
      reader:
        "`packages/rules/src/encounter/spawn/prototype.ts` `applyPrototypeConfig`, called by `spawnMech` (`spawn/mech.ts`) on the frozen weapons with the mech's `MechData.prototype` (set by the roster command `set_mech_prototype`, CLI `lvtt roster prototype`): `limitedUses` replaces the frozen `limited`; for ranks 2 and 3 Tweaked Optics adds 1 to `WeaponProfile.accuracy` (read by `resolve/toHit.ts`), Tweaked Computer sets `smart`, and Stripped Reactor Shielding adds the weapon type's area `profiles` (all four without a recorded type) with +2 Heat (Self); a recorded `weaponType` sets the type and its reach, a recorded `damageType` replaces Variable, else `resolve/attackPreRoll.ts` prompts for it. Verified 2026-10-04 by reading those sites; proved by `packs/core-rulebook/entries/weapons/prototype-2.test.ts`.",
      ruling: "`projects/ll1-features.md` task 8.6: a driver pick (overnight) of 2026-10-04 that the foreman approved, open for the developer to overturn (owed task 12.7). It follows `projects/pack-entry-rules-fixes.md` D2's recommendation (1), \"honor COMP/CON's maxUseOverride (the player types the roll) and freeze it as limited\".",
    },
  ],
  [
    "mw_prototype_3",
    {
      account:
        "As `mw_prototype_2`: the Final Draft's damage and Limited dice are the frozen profile's, and the Revision picks and Limited roll are frozen from the roster.",
      reader:
        "`packages/rules/src/encounter/spawn/prototype.ts` `applyPrototypeConfig`, called by `spawnMech` (`spawn/mech.ts`) on the frozen weapons with the mech's `MechData.prototype` (set by the roster command `set_mech_prototype`, CLI `lvtt roster prototype`): `limitedUses` replaces the frozen `limited`; for ranks 2 and 3 Tweaked Optics adds 1 to `WeaponProfile.accuracy` (read by `resolve/toHit.ts`), Tweaked Computer sets `smart`, and Stripped Reactor Shielding adds the weapon type's area `profiles` (all four without a recorded type) with +2 Heat (Self); a recorded `weaponType` sets the type and its reach, a recorded `damageType` replaces Variable, else `resolve/attackPreRoll.ts` prompts for it. Verified 2026-10-04 by reading those sites; proved by `packs/core-rulebook/entries/weapons/prototype-2.test.ts`.",
      ruling: "`projects/ll1-features.md` task 8.6: a driver pick (overnight) of 2026-10-04 that the foreman approved, open for the developer to overturn (owed task 12.7). It follows `projects/pack-entry-rules-fixes.md` D2's recommendation (1), \"honor COMP/CON's maxUseOverride (the player types the roll) and freeze it as limited\".",
    },
  ],
]);

// ── the exported derivation ──────────────────────────────────────────────────────────

/**
 * WHY a {@link MechanizationVerdict} came out the way it did — additive detail beside the
 * verdict, never a change to what the four verdicts MEAN. Its reason for existing is
 * `"unclassified-kind"`: an id `reachabilityKindOf` cannot classify (a `wm_*` weapon mod, a
 * frame id, a frame-trait effect id) lands the verdict `nothing-to-mechanize`, which is a
 * CLEARING verdict — "provably nothing to author" — when the honest statement is "nobody
 * classified this". Left invisible, that silently absorbs the 10 `wm_*` weapon mods the
 * project's own corpus table counts as part of the honest gap residue. A census must be able
 * to count and report that bucket SEPARATELY rather than folding it into the cleared pile,
 * so the basis is exported alongside the verdict rather than hidden inside the derivation.
 */
export type MechanizationBasis =
  /** A non-empty authored overlay entry resolves for this id. */
  | "overlay-entry"
  /** {@link NARRATIVE_ACCOUNTED_FOR} covers this id — the narrative text restates an already-reached mechanism (or a human ruled its remainder advisory). */
  | "accounted-narrative"
  /** The entry carries the authored `ruledNarrative` marker — a human read its RAW text and ruled it non-combat. The ONLY basis that yields `ruled-narrative`. */
  | "ruled-narrative-marker"
  /** A {@link MECHANICAL_CONTENT_FIELDS} field carries content no vector and no overlay entry covers — the reported gap. */
  | "uncovered-content"
  /** A talent rank whose whole content is gear it grants, and that gear is itself `unmechanized` (Engineer 2's Prototype Weapon II). */
  | "granted-gear-unmechanized"
  /** {@link matchesNonOverlayVector} covers this id's whole RAW mechanical footprint. */
  | "non-overlay-vector"
  /** No {@link MECHANICAL_CONTENT_FIELDS} field carries content and no vector applies — provably nothing to author. */
  | "no-mechanical-content"
  /** **`reachabilityKindOf` could not classify this id at all.** The verdict is `nothing-to-mechanize`, but that is a conservative default, NOT a positive finding — count these separately, never as cleared. */
  | "unclassified-kind";

/** {@link mechanizationDetail}'s result: the verdict every downstream surface reads, plus the {@link MechanizationBasis} a census needs to separate "cleared" from "unclassified". */
export type MechanizationDetail = { readonly verdict: MechanizationVerdict; readonly basis: MechanizationBasis };

/**
 * The four-verdict derivation over `(entryId, compendium, overlay)` **plus its
 * {@link MechanizationBasis}** — the module's whole deliverable. {@link classifyMechanization}
 * is the verdict-only face of this function and the one every rendering surface should read;
 * reach for this one when you need to *account* for a corpus (a census, a report), because the
 * basis is what distinguishes a cleared entity from an unclassified one.
 *
 * See the module doc for the full worked-example proof of the computation order and every
 * verdict's meaning.
 */
export function mechanizationDetail(args: { entryId: string; compendium: Compendium; overlay: LoadedOverlay }): MechanizationDetail {
  const { entryId, compendium, overlay } = args;
  const overlayEntry = overlay[entryId];
  if (overlayEntry && overlayEntry.effects.length > 0) return { verdict: "mechanized", basis: "overlay-entry" };

  // The `ruled-narrative` marker. It is checked BEFORE the field-content check
  // below because a ruled entry may still carry real RAW text — that is the normal case, and
  // the marker is precisely the human statement that the text confers no combat mechanic. It is
  // checked before `reachabilityKindOf` too: an explicit human ruling should not be downgraded
  // to `unclassified-kind` just because the id's kind isn't one the classifier models.
  //
  // It is checked AFTER the non-empty-effects check above, and that order is load-bearing: an
  // entry that both carries clauses and claims to be narrative is self-contradictory, and
  // "reaches combat" is the safer of the two readings — a marker must never be able to hide a
  // live clause from a surface.
  if (overlayEntry?.ruledNarrative) return { verdict: "ruled-narrative", basis: "ruled-narrative-marker" };

  const kind = reachabilityKindOf(entryId);
  // NOT a positive "nothing to author" finding — see MechanizationBasis' "unclassified-kind".
  if (kind === undefined) return { verdict: "nothing-to-mechanize", basis: "unclassified-kind" };

  // The accounted-narrative exception runs BEFORE the field-presence check, because the whole
  // point of a member is that its narrative field IS non-blank and the field check is wrong
  // about it. Membership is per-id and hand-cited (see NARRATIVE_ACCOUNTED_FOR's doc for the
  // two-citation rule that keeps it from over-clearing).
  if (NARRATIVE_ACCOUNTED_FOR.has(entryId)) return { verdict: "mechanized", basis: "accounted-narrative" };

  if (hasUncoveredMechanicalContent(entryId, kind, compendium)) return { verdict: "unmechanized", basis: "uncovered-content" };
  const rank = kind === "talent" ? rawFieldSource(entryId, kind, compendium) : undefined;
  if (rank && grantedGearIds(rank).some((id) => mechanizationDetail({ entryId: id, compendium, overlay }).verdict === "unmechanized")) {
    return { verdict: "unmechanized", basis: "granted-gear-unmechanized" };
  }
  if (matchesNonOverlayVector(entryId, kind, compendium)) return { verdict: "mechanized", basis: "non-overlay-vector" };
  return { verdict: "nothing-to-mechanize", basis: "no-mechanical-content" };
}

/** The four-verdict derivation — the face every rendering surface reads. {@link mechanizationDetail} is the same computation with its {@link MechanizationBasis} attached, for callers that must account for a whole corpus. */
export function classifyMechanization(args: { entryId: string; compendium: Compendium; overlay: LoadedOverlay }): MechanizationVerdict {
  return mechanizationDetail(args).verdict;
}

/** The marker copy for an NPC feature {@link isGmRuledNpcFeature} flags — the inspector chip's tip and `encounter add --npc`'s advisory. */
export const NPC_FEATURE_GM_RULED = "not automated — GM rules this";

/**
 * Is this NPC feature one the engine does not carry out, so the GM rules it at the table (the
 * Sniper's Climber: "can climb … any surface", and the engine has no climbing)? The classifier's
 * `unmechanized` verdict for the feature's compendium id — rules text with no authored overlay
 * entry, no `ruledNarrative` marker and no stat-bonus/weapon-profile vector. Data-driven: a
 * feature stops being flagged the moment an overlay entry for it ships. Callers pass only
 * non-weapon features (a weapon's prose riders are the weapon profile's business).
 */
export function isGmRuledNpcFeature(args: { featureId: string; compendium: Compendium; overlay: LoadedOverlay }): boolean {
  return classifyMechanization({ entryId: args.featureId, compendium: args.compendium, overlay: args.overlay }) === "unmechanized";
}
