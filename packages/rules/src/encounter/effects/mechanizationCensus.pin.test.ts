/**
 * **The fielded-inventory census pin.** The anti-cry-wolf guarantee: **every entity the five real
 * pilots field carries an asserted expected verdict, with no exclusions.** Every expectation is
 * HAND-DERIVED from a real-session audit of what the five real pilots actually carry, and
 * cross-checked against
 * `reference/lancer-data`/`@massif/long-rim-data` directly — **never read out of
 * `classifyMechanization` itself.** A pin whose "expected" is computed by the same function
 * under test is a tautology and a false green (a standing workspace lesson) — every entry in
 * {@link FIELDED_INVENTORY} carries a comment naming where its expectation came from.
 *
 * **Why "no exclusions" is the load-bearing word here.** An earlier draft of this file
 * DELIBERATELY excluded `ms_personalizations` and the two Signature pilot weapons because the
 * classifier called them `unmechanized` and the audit called them live. That was the wrong
 * resolution: this pin IS the anti-cry-wolf guarantee, so narrowing it until it passes converts
 * the guarantee into a selection of rows that happen to agree. Measured against the real corpus,
 * the classifier was producing FOUR false "fiction-only" verdicts on real sheets
 * (`ms_personalizations` is on four of the five). The fix was
 * `mechanization.ts`'s {@link NARRATIVE_ACCOUNTED_FOR}, not a shorter pin. If an entity here
 * genuinely cannot be asserted, that is a finding to escalate — never a row to drop.
 *
 * **Data discipline: the REAL `loadCoreCompendium()` + the REAL shipped `packs/core-rulebook/
 * sidecar`, loaded through the production `parseSidecar → mergeOverlays` chain** — the same
 * fixture construction `mechanizationVectors.pin.test.ts` uses (see that file's header for the
 * full rationale). A fixture-built overlay would pass with the shipped pack deleted.
 *
 * **Three committed red witnesses live at this layer:**
 *   1. deleting `"active_effects"` from `MECHANICAL_CONTENT_FIELDS.talent` must move the
 *      talent-rank discriminating count (the last test in this file);
 *   2. removing the `weapon` arm from `matchesNonOverlayVector` must flip every fielded weapon
 *      row below from `mechanized` to a failure — witnessed AT THIS LAYER specifically (not a
 *      unit-tier fixture), because a red at the wrong tier proves nothing about what the real
 *      corpus classifies;
 *   3. removing ONE member from `NARRATIVE_ACCOUNTED_FOR` must redden that entity's row here
 *      and only that one — the guard for the false-positive fix itself.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, loadCorePack, loadPackFromZip, parsePack, type ItemType } from "@lancer-vtt/compendium";
import {
  classifyMechanization,
  mechanizationDetail,
  hasUncoveredMechanicalContent,
  NARRATIVE_ACCOUNTED_FOR,
  type MechanizationVerdict,
} from "./mechanization";
import { reachabilityKindOf } from "./coverage";
import { freezeWeaponProfile } from "../weaponProfile";
import { parseSidecar, loadSidecarChain, MANIFEST_FILE, OVERLAY_DIR, type SidecarFiles } from "./sidecar";
import { SEED_OVERLAY } from "./seed";
import { mergeOverlays, type LoadedOverlay } from "./loader";

function readSidecarFilesFromDisk(root: string): SidecarFiles {
  const files: SidecarFiles = { [MANIFEST_FILE]: readFileSync(join(root, MANIFEST_FILE), "utf8") };
  for (const name of readdirSync(join(root, OVERLAY_DIR))) {
    if (name.endsWith(".json")) files[`${OVERLAY_DIR}/${name}`] = readFileSync(join(root, OVERLAY_DIR, name), "utf8");
  }
  return files;
}

const compendium: Compendium = loadCoreCompendium();

/**
 * The NPC content the `npcf_*` members resolve against: the purchased v3 NPC fixture and the
 * `packs/session-one` content pack (the terraforming rig). `loadCoreCompendium()` carries no NPC
 * features, so an `npcf_*` member's integrity must be read against these.
 */
const REPO = join(import.meta.dir, "../../../../..");
const SESSION_ONE_CONTENT = join(REPO, "packs/session-one/content");
const npcCompendium = new Compendium([
  loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages/compendium/test/fixtures/lancer-npc-data-v3.lcp")))),
  parsePack({
    manifest: JSON.parse(readFileSync(join(SESSION_ONE_CONTENT, "lcp_manifest.json"), "utf8")),
    items: {
      npc_class: JSON.parse(readFileSync(join(SESSION_ONE_CONTENT, "npc_classes.json"), "utf8")),
      npc_feature: JSON.parse(readFileSync(join(SESSION_ONE_CONTENT, "npc_features.json"), "utf8")),
    },
  }),
]);
const compendiumFor = (entryId: string): Compendium => (entryId.startsWith("npcf_") ? npcCompendium : compendium);
const shippedRoot = join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar");
const parsedShipped = parseSidecar(readSidecarFilesFromDisk(shippedRoot));
const overlay: LoadedOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsedShipped]));

/** One asserted row of the fielded inventory: the compendium `ItemType` its id must really resolve against (`"talent"` means a `t_x:N` rank id), the HAND-DERIVED expected verdict, and the provenance of that expectation. */
type FieldedRow = {
  readonly type: ItemType;
  readonly expected: MechanizationVerdict;
  readonly why: string;
  /**
   * Additional verdicts ALSO acceptable for this row — reserved for a **decoupling carve-out**:
   * a row whose correct answer is about to change because ANOTHER, already-integrated-later lane
   * is actively rewriting that entry's content, and the classifier is verified correct on BOTH
   * sides of that change. This is NOT the same shape as excluding a row because the classifier
   * disagrees with the audit (the header's `ms_personalizations` warning) — that hides a real
   * defect behind honest prose; this accepts two independently hand-verified truths instead of
   * hard-pinning to whichever one happens to be true today. The `pg_thermite_charge` row carried
   * the worked, dated example of this shape while `thermite-charge-deploy-path` was unmerged;
   * that carve-out was discharged the moment the merge landed (that row now hard-pins
   * `expected: "mechanized"` alone) and no row currently sets this field — it is kept as live
   * infrastructure for the next such decoupling, not dead weight. Leave unset for every ordinary
   * row — a row with no live-lane rewrite in flight has exactly one correct answer and should
   * keep asserting it alone.
   */
  readonly alsoAccepts?: readonly MechanizationVerdict[];
};

/**
 * **The complete fielded inventory of the five real pilot sheets**, hand-derived from the
 * session-1 capability matrix's own tables (§1 mech weapons, §2 mech systems, §3 rank-1
 * talents, §4 pilot gear) plus every `tg_*` id those items carry, read out of
 * `reference/lancer-data` by hand. Nothing in this table is computed from the classifier.
 *
 * The party, for provenance: Fire Horse / Warbler / Whiz / Blue Fox / Guvna, all level 0, all
 * flying an Everest, all-GMS-LL0 kit except Blue Fox's Long Rim `t_black_thumb:1`. Two further
 * roster rows (`Testing` + a blank scratch pilot) are the developer's own and were carved out
 * of the audit — their two extra weapons are kept below anyway, marked, because they are real
 * compendium content and cost nothing to assert.
 */
const FIELDED_INVENTORY: ReadonlyMap<string, FieldedRow> = new Map<string, FieldedRow>([
  // ── §1: the 14 distinct mech weapons ────────────────────────────────────────────────
  // All 14 carry ZERO effect/actions/deployables/on_attack/on_crit/on_hit content (read field
  // by field out of reference/lancer-data/lib/weapons.json, 2026-08-06) — their entire RAW
  // footprint IS the stat block, which the frozen WeaponProfile resolves unconditionally.
  // Matrix §1: "Every weapon fielded is a GMS LL0 weapon and the freeze is faithful."
  ["mw_shotgun", { type: "weapon", expected: "mechanized", why: "Fire Horse; no tags, no narrative fields — frozen profile" }],
  ["mw_charged_blade", { type: "weapon", expected: "mechanized", why: "Fire Horse; AP" }],
  ["mw_anti_materiel_rifle", { type: "weapon", expected: "mechanized", why: "Fire Horse, Warbler, Blue Fox; Accurate/AP/Loading/Ordnance" }],
  ["mw_thermal_rifle", { type: "weapon", expected: "mechanized", why: "Warbler; AP" }],
  ["mw_thermal_pistol", { type: "weapon", expected: "mechanized", why: "Warbler; Line 5 rides range[], not a tag" }],
  ["mw_nexus_hunter_killer", { type: "weapon", expected: "mechanized", why: "Whiz; Smart" }],
  ["mw_nexus_light", { type: "weapon", expected: "mechanized", why: "Whiz; Smart" }],
  ["mw_howitzer", { type: "weapon", expected: "mechanized", why: "Whiz; Arcing/Inaccurate/Loading/Ordnance, Blast 2" }],
  ["mw_pistol", { type: "weapon", expected: "mechanized", why: "Blue Fox; Reliable 1" }],
  ["mw_tactical_melee_weapon", { type: "weapon", expected: "mechanized", why: "Blue Fox, Guvna; no tags" }],
  ["mw_mortar", { type: "weapon", expected: "mechanized", why: "Guvna; Arcing/Inaccurate, Blast 1" }],
  ["mw_heavy_machine_gun", { type: "weapon", expected: "mechanized", why: "Guvna; Inaccurate" }],
  ["mw_missile_rack", { type: "weapon", expected: "mechanized", why: "the blank scratch pilot — outside the audited five, still real content" }],
  ["mw_assault_rifle", { type: "weapon", expected: "mechanized", why: "Testing — same carve-out" }],

  // ── §2: the 10 distinct mech systems ────────────────────────────────────────────────
  [
    "ms_comp_con_class_assistant_unit",
    {
      type: "system",
      expected: "mechanized",
      why: "Fire Horse, Whiz. EMPTY overlay entry + a non-blank `effect` (grants the AI tag) + a compendium `actions[0]` (Engage COMP/CON) — so the field-presence check alone calls it a gap. It is NOT one: its retired entry file's prose rules it \"NOW MECHANIZED (ai-cascade-subsystem, P1-P4) -- an ENGINE-NATIVE clear\", naming hasActiveCascadeSource/hasCompConSystem/checkEngageCompConLegality/engageCompConSteps as the readers. NARRATIVE_ACCOUNTED_FOR transcribes that ruling — red witness 3's home.",
    },
  ],
  ["ms_eva_module", { type: "system", expected: "mechanized", why: "Fire Horse, Warbler, Blue Fox. Authored with a scene_environment-gated Flying clause and Slowed immunity (the matrix row calling it inert is itself stale — the project tracker's rot-check §2)." }],
  ["ms_type_3_projected_shield", { type: "system", expected: "mechanized", why: "Fire Horse, Blue Fox, Guvna. Matrix §2: **live** — its own bar row plants the `partner` pointer." }],
  [
    "ms_custom_paint_job",
    {
      type: "system",
      expected: "mechanized",
      why: "Fire Horse. Non-empty authored overlay ⇒ mechanized. DISCLOSED SCOPE LINE: the matrix rules it **cli-only** because the `track_damage` event family is inert and no compendium `actions[]` mints a bar row — this classifier answers \"is there anything to author\", not \"can the table trigger it\" (see mechanization.ts's module doc). Its gap is a wiring defect with its own owner, not an authoring gap.",
    },
  ],
  [
    "ms_personalizations",
    {
      type: "system",
      expected: "mechanized",
      why: "Warbler, Whiz, Blue Fox, Guvna — FOUR of the five sheets, which is what made this the project's worst false positive. EMPTY overlay + non-blank `effect`/`active_effects`, but `bonuses: [{id:'hp',val:2}]` folds for real through compute.ts:368 and the residual GM-adjudicated +1 Accuracy was ruled advisory by BOTH the retired entry file's `notes` (\"ENGINE-NATIVE / vacuous overlay footprint, not a gap\") and the matrix (\"live (construction lane) … Its GM-agreed +1 Accuracy is correctly advisory\"). NARRATIVE_ACCOUNTED_FOR transcribes that ruling.",
    },
  ],
  ["ms_rapid_burst_jump_jet_system", { type: "system", expected: "mechanized", why: "Warbler, Blue Fox. Matrix §2: **live (grant half)** — Flying-on-Boost fires for real; the unmodelled RAW half is documented-vacuous on a 2D board." }],
  [
    "ms_stable_structure",
    {
      type: "system",
      expected: "mechanized",
      why: "Warbler, Guvna. Non-empty authored overlay ⇒ mechanized. DISCLOSED SCOPE LINE, same class as ms_custom_paint_job: the matrix rules it **inert** (scopeSaveModifiers strips saveCheckBonus because no shipped content authors force_save.cause). Authored, unreachable — an owned wiring defect, not an authoring gap.",
    },
  ],
  ["ms_type_i_flight_system", { type: "system", expected: "mechanized", why: "Whiz. Matrix §2: **live, election reachable** — a real protocol clause stamping Flying." }],
  [
    "ms_manipulators",
    {
      type: "system",
      expected: "ruled-narrative",
      why: "Whiz. FLIPPED from `unmechanized` 2026-08-13 by Phase 2's pack half, exactly as this row predicted it would: the shipped overlay entry now carries D2's `ruledNarrative` marker transcribing the ruling that was already written in its retired entry file's `notes` (`git show 4a83ea50:packs/core-rulebook/entries/systems/ms_personalizations/candidate.json`) (\"ENGINE-NATIVE / vacuous overlay footprint, not a gap\") and confirmed by the developer 2026-07-29 (tuesday-readiness-audit §6, \"Five items with no RAW combat hook\"). RAW is genuinely non-combat — the prose disclaims a combat benefit outright. Still deliberately NOT a NARRATIVE_ACCOUNTED_FOR member: nothing reaches this text, so there is no reader to cite — it is the ruled-narrative shape, not the accounted shape.",
    },
  ],
  ["ms_expanded_compartment", { type: "system", expected: "mechanized", why: "Guvna. Matrix §2: **live, resolvable** — one-click request_activate halts into a real PromptModal." }],

  // ── §3: the 12 distinct rank-1 talents ──────────────────────────────────────────────
  // Matrix §3: "Every rank-1 talent in the core book is authored"; Black Thumb (Long Rim) was
  // the ONE exception and this project's headline finding — authored 2026-08-08 by
  // `fielded-black-thumb-authoring` (shield half), so all 12 now read `mechanized`.
  ["t_ace:1", { type: "talent", expected: "mechanized", why: "Fire Horse, Whiz, Blue Fox" }],
  ["t_bonded:1", { type: "talent", expected: "mechanized", why: "Fire Horse, Warbler" }],
  ["t_duelist:1", { type: "talent", expected: "mechanized", why: "Fire Horse" }],
  ["t_heavy_gunner:1", { type: "talent", expected: "mechanized", why: "Warbler" }],
  ["t_spotter:1", { type: "talent", expected: "mechanized", why: "Warbler" }],
  ["t_hacker:1", { type: "talent", expected: "mechanized", why: "Whiz" }],
  ["t_centimane:1", { type: "talent", expected: "mechanized", why: "Whiz" }],
  ["t_gunslinger:1", { type: "talent", expected: "mechanized", why: "Blue Fox" }],
  ["t_exemplar:1", { type: "talent", expected: "mechanized", why: "Guvna" }],
  ["t_juggernaut:1", { type: "talent", expected: "mechanized", why: "Guvna" }],
  ["t_executioner:1", { type: "talent", expected: "mechanized", why: "Guvna" }],
  [
    "t_black_thumb:1",
    {
      type: "talent",
      expected: "mechanized",
      why: "Blue Fox — THE FINDING, NOW DISCHARGED. Was `unmechanized` (Long Rim content, real RAW footprint, no overlay entry anywhere) and was this diagnostic's headline. `fielded-black-thumb-authoring` Phases 1-2 authored the SHIELD half (2026-08-08): a `packs/core-rulebook` entry firing on `act_dismount` that plants the `Personal Shield` status on the spawned on-foot pilot, plus the engine fire site that makes a Dismount reach the action-family bus at all. **This flip is a load-bearing structural proof for BOTH projects and neither may soften it into a re-point** (the seam both trackers pin): this row walks the REAL compendium-to-overlay gather path, so a green `mechanized` here is independent evidence — written by a different project, against a different code path — that the entry is genuinely reachable and not merely entry-test-green. Had it NOT flipped, that entry's entry test would have been lying. The COST half (\"DISMOUNT becomes a quick action\") is still unauthored and blocked on `authored-action-overrides`' deferred non-zero-cost dimension; the classifier is entry-level, not clause-level, so this row cannot express that remainder — see the retired entry file's prose (`git show 4a83ea50:packs/core-rulebook/entries/talents/t_black_thumb:1/candidate.json`), which does.",
    },
  ],

  // ── §4: pilot weapons (5) ───────────────────────────────────────────────────────────
  ["pg_medium_a_c", { type: "pilot_gear", expected: "mechanized", why: "matrix §4 \"Pilot weapons — all live\"; type:\"Weapon\" ⇒ freezePilotGearWeapons → freezeWeaponProfile; zero narrative fields" }],
  ["pg_light_a_c", { type: "pilot_gear", expected: "mechanized", why: "same; Sidearm ⇒ Quick Fight" }],
  ["pg_archaic_ranged", { type: "pilot_gear", expected: "mechanized", why: "same; weapon live, and tg_archaic's can't-harm-mechs is engine-native (archaicCantHarm)" }],
  [
    "pg_light_signature",
    {
      type: "pilot_gear",
      expected: "mechanized",
      why: "Its ONLY narrative field is an `effect` restating the variable-damage-type choice, and that choice is structurally reached: normalizeDamageType preserves \"variable\" into the frozen profile and resolve/attackPreRoll.ts raises a real fire-time needs_decision. The matrix rules exactly this: \"pg_light_signature, pg_medium_signature (both `variable` damage ⇒ a real fire-time type prompt)\". NARRATIVE_ACCOUNTED_FOR transcribes it.",
    },
  ],
  ["pg_medium_signature", { type: "pilot_gear", expected: "mechanized", why: "identical to pg_light_signature — byte-identical `effect`, same variable damage type, named in the same matrix ruling" }],

  // ── §4: hardsuits (4) ───────────────────────────────────────────────────────────────
  // Matrix §4: "Hardsuits — stats live and correct" (collectPilotGearBonuses → applyBonus).
  ["pg_light_hardsuit", { type: "pilot_gear", expected: "mechanized", why: "EMPTY overlay + non-empty bonuses + zero narrative fields — the construction-lane vector's clean worked example" }],
  ["pg_assault_hardsuit", { type: "pilot_gear", expected: "mechanized", why: "same shape as pg_light_hardsuit" }],
  ["pg_mobility_hardsuit", { type: "pilot_gear", expected: "mechanized", why: "Fire Horse; non-empty authored overlay (Flying on Boost). Its known SCOPE defect (the clause lands on the mech) is a wiring bug with its own owner, not an authoring gap" }],
  ["pg_stealth_hardsuit", { type: "pilot_gear", expected: "mechanized", why: "non-empty authored overlay TODAY — the matrix's \"Quick→Invisible action is unauthored (effects: [])\" note is stale as of the shipped sidecar (verified 2026-08-06: 1 effect)" }],

  // ── §4: the 12 distinct non-weapon, non-armor pilot gear items ──────────────────────
  ["pg_frag_grenades", { type: "pilot_gear", expected: "mechanized", why: "Warbler, Blue Fox; non-empty authored overlay. Its uncapped-on-the-mech defect is a scope bug with its own owner" }],
  ["pg_patch", { type: "pilot_gear", expected: "mechanized", why: "Fire Horse; non-empty authored overlay" }],
  ["pg_corrective", { type: "pilot_gear", expected: "mechanized", why: "Fire Horse; non-empty authored overlay" }],
  [
    "pg_thermite_charge",
    {
      type: "pilot_gear",
      expected: "mechanized",
      // MECHANIZED: a real `deploy_mine` overlay clause is authored for this entry, so the
      // classifier reports it `mechanized` for real. Warbler, Blue Fox field it.
      //
      // PRECISION, because this is the one row whose original annotation forbade ever marking
      // it `ruled-narrative`: this is `mechanized`, NOT `ruled-narrative`. That prohibition
      // (RAW is a real deployable/mine effect, not fiction to rule away) is still correct and
      // still intact — authoring a real overlay clause is not a narrative ruling. Do not read
      // "unmechanized → mechanized" on this row as evidence the prohibition was ever violated.
      why: "Warbler, Blue Fox; `deploy-mine <actor> --to <cell> --gear pg_thermite_charge` (cli/src/encounter-cli.ts) is a real, tested, economy-gated Quick action, and the overlay now carries a real `deploy_mine` clause for this id — non-empty authored overlay ⇒ mechanized.",
    },
  ],
  [
    "pg_sleeping_bag",
    {
      type: "pilot_gear",
      expected: "ruled-narrative",
      why: "The project tracker's Risk 5, run to its predicted end. It HAS an `effect` string, so it correctly landed `unmechanized` rather than `nothing-to-mechanize`; FLIPPED 2026-08-13 by Phase 2's pack half, which created the marker-only overlay entry transcribing the developer's 2026-07-29 ruling (tuesday-readiness-audit §6 \"Five items with no RAW combat hook\", corroborated by the matrix's \"n/a — downtime/exploration by RAW\"). Note the honest edge the marker's own `reason` discloses: this entry's RAW text DOES name engine-modeled terms (Immunity to burn, Stunned) — the ruling turns on the fact that they apply only while inside the bag, which by the same text leaves you unable to act. Still deliberately NOT a NARRATIVE_ACCOUNTED_FOR member — no engine code reaches this text, so there is no reader to cite; it is the ruled-narrative shape.",
    },
  ],
  ["pg_extra_rations", { type: "pilot_gear", expected: "nothing-to-mechanize", why: "matrix §4 n/a row; zero effect/actions/bonuses (verified against reference/lancer-data/lib/pilot_gear.json)" }],
  ["pg_handheld_printer", { type: "pilot_gear", expected: "nothing-to-mechanize", why: "same" }],
  ["pg_wilderness_survival_kit", { type: "pilot_gear", expected: "nothing-to-mechanize", why: "same" }],
  ["pg_smart_scope", { type: "pilot_gear", expected: "nothing-to-mechanize", why: "matrix §4: \"verified verbatim … zero effect, zero actions[], zero bonuses. Pure fiction; nothing to author.\"" }],
  ["pg_nanite_spray", { type: "pilot_gear", expected: "nothing-to-mechanize", why: "same verbatim matrix row" }],
  ["pg_dataplating", { type: "pilot_gear", expected: "nothing-to-mechanize", why: "same verbatim matrix row" }],
  ["pg_subjectivity_enhancement_suite", { type: "pilot_gear", expected: "nothing-to-mechanize", why: "same verbatim matrix row" }],

  // ── every tg_* id the fielded items above actually carry ────────────────────────────
  // Hand-read out of reference/lancer-data (weapons.json / systems.json / pilot_gear.json),
  // 2026-08-06 — not derived from the classifier. Fielded weapon → tags:
  //   mw_anti_materiel_rifle: accurate, ap, loading, ordnance   mw_assault_rifle: reliable
  //   mw_charged_blade: ap        mw_heavy_machine_gun: inaccurate
  //   mw_howitzer: arcing, inaccurate, loading, ordnance        mw_missile_rack: loading
  //   mw_mortar: arcing, inaccurate    mw_nexus_*: smart        mw_pistol: reliable
  //   mw_thermal_rifle: ap    (shotgun / tactical_melee / thermal_pistol carry NO tags)
  ["tg_accurate", { type: "tag", expected: "mechanized", why: "profile-borne rider, seed-authored. (Its val-less +0 defect is a DATA bug the matrix owns — orthogonal to whether anything is authored.)" }],
  ["tg_ap", { type: "tag", expected: "mechanized", why: "profile-borne rider, seed-authored" }],
  ["tg_loading", { type: "tag", expected: "mechanized", why: "profile-borne rider, pack-authored" }],
  ["tg_ordnance", { type: "tag", expected: "mechanized", why: "profile-borne rider, pack-authored" }],
  ["tg_reliable", { type: "tag", expected: "mechanized", why: "profile-borne rider, seed-authored" }],
  ["tg_inaccurate", { type: "tag", expected: "mechanized", why: "pack-authored (a literal attackerAccuracy: -1)" }],
  ["tg_arcing", { type: "tag", expected: "mechanized", why: "authored but EMPTY (effects: []) — reaches ONLY through the structural tag vector (inline weapon.tags?.some reads in attackRange/economy/resolve). The case that makes PROFILE_BORNE_TAG_IDS load-bearing." }],
  ["tg_smart", { type: "tag", expected: "mechanized", why: "profile-borne rider, pack-authored" }],
  ["tg_heat_self", { type: "tag", expected: "mechanized", why: "ms_type_3_projected_shield carries it; profile-borne rider, pack-authored" }],
  ["tg_limited", { type: "tag", expected: "mechanized", why: "pg_frag_grenades/pg_patch/pg_corrective/pg_thermite_charge carry it; profile-borne rider, seed-authored" }],
  ["tg_archaic", { type: "tag", expected: "nothing-to-mechanize", why: "pg_archaic_ranged carries it; engine-native since ll1-readiness 3.1 (archaicCantHarm reads the frozen tag), so the overlay entry is empty" }],
  // The classification/filter tags. tags.json's schema carries NO effect/active_effects/
  // actions/deployables/counters/bonuses field at all, so MECHANICAL_CONTENT_FIELDS.tag is
  // empty and these correctly land "nothing-to-mechanize": there is provably nothing to
  // AUTHOR for them. Several (tg_ai, tg_no_cascade, tg_indestructible) do carry real
  // engine-native meaning read off the frozen base — but that is a mechanism, not authorable
  // content, so under-reporting here is benign: it can never produce a false "fiction-only".
  ["tg_unique", { type: "tag", expected: "nothing-to-mechanize", why: "carried by 8 of the 10 fielded systems; a build-time uniqueness filter, no RAW mechanical field" }],
  ["tg_ai", { type: "tag", expected: "nothing-to-mechanize", why: "ms_comp_con_class_assistant_unit; engine-native cascade-source marker, no authorable field" }],
  ["tg_no_cascade", { type: "tag", expected: "nothing-to-mechanize", why: "ms_comp_con_class_assistant_unit; engine-native cascade exemption, no authorable field" }],
  ["tg_indestructible", { type: "tag", expected: "nothing-to-mechanize", why: "ms_custom_paint_job; engine-native destroy-eligibility gate, no authorable field" }],
  ["tg_shield", { type: "tag", expected: "nothing-to-mechanize", why: "ms_type_3_projected_shield; classification only" }],
  ["tg_pilot_weapon", { type: "tag", expected: "nothing-to-mechanize", why: "every pilot weapon; classification only" }],
  ["tg_sidearm", { type: "tag", expected: "nothing-to-mechanize", why: "pg_light_a_c, pg_light_signature; classification only (the Quick-Fight affordance reads the frozen profile, not an authored clause)" }],
  ["tg_set_damage_type", { type: "tag", expected: "nothing-to-mechanize", why: "the Signature weapons; a marker beside the real mechanism, which is damage[].type === \"variable\" on the weapon itself — the tag carries no authorable field of its own" }],
  ["tg_personal_armor", { type: "tag", expected: "nothing-to-mechanize", why: "all four hardsuits; classification only (the stats ride bonuses[])" }],
  ["tg_gear", { type: "tag", expected: "nothing-to-mechanize", why: "every pilot gear item; classification only" }],
  ["tg_grenade", { type: "tag", expected: "nothing-to-mechanize", why: "pg_frag_grenades; classification only" }],
]);

/** Assert `classifyMechanization`'s real output against the HAND-DERIVED expectation in {@link FIELDED_INVENTORY} (never the reverse), after proving the id is real compendium content and not a typo. */
function assertFieldedRow(entryId: string, row: FieldedRow): void {
  if (row.type === "talent") {
    const [talentId, rank] = entryId.split(":");
    const talent = compendium.getById("talent", talentId!);
    expect(talent).toBeDefined();
    expect(talent!.ranks.length).toBeGreaterThanOrEqual(Number(rank));
  } else {
    expect(compendium.has(row.type, entryId)).toBe(true);
  }
  const acceptable: readonly MechanizationVerdict[] = row.alsoAccepts ? [row.expected, ...row.alsoAccepts] : [row.expected];
  expect(acceptable).toContain(classifyMechanization({ entryId, compendium, overlay }));
}

describe("the complete fielded inventory of the five real pilot sheets — every entity asserted, no exclusions", () => {
  for (const [entryId, row] of FIELDED_INVENTORY) {
    test(`${entryId} ⇒ "${row.expected}" (${row.why})`, () => assertFieldedRow(entryId, row));
  }
});

// ── THE HEADLINE: the anti-cry-wolf assertion, stated directly ────────────────────────

test('across the UNION of everything the five real pilots field, NOTHING is "unmechanized" any more — every fielded entity is now either reached by a wired vector or carries a human ruling. The project\'s whole reason for existing, asserted as one fact rather than inferred from the per-row tests above', () => {
  // The expected list below is a HAND-WRITTEN LITERAL, never built by calling
  // `classifyMechanization` (or any classifier) to produce it — that would make the expectation
  // computed by the same function under test, a tautology that passes no matter how broken the
  // classifier is (the same defect shape as a pin that drops its own failing rows; see the file
  // header). The classifier is used below ONLY to produce `reported`, the actual.
  const reported = [...FIELDED_INVENTORY.keys()].filter((id) => classifyMechanization({ entryId: id, compendium, overlay }) === "unmechanized").sort();
  expect(reported).toEqual(
    [
      // EMPTY as of 2026-08-13, and every entity that ever appeared here left for a recorded
      // reason rather than by being dropped from the pin:
      //   `t_black_thumb:1`   — the headline gap, a dead talent on a real player's sheet;
      //                         since AUTHORED.
      //   `pg_thermite_charge`— AUTHORED (a real `deploy_mine` clause).
      //   `ms_manipulators`   — RULED, via the `ruledNarrative` marker.
      //   `pg_sleeping_bag`   — RULED, same.
      // Each still has its own FIELDED_INVENTORY row asserting the verdict it left FOR, so this
      // list going empty cannot hide a silent reclassification.
    ].sort(),
  );

  // An empty expectation is only meaningful if the inventory is non-empty and the classifier is
  // still discriminating — otherwise this test would pass just as well against a classifier that
  // returned `mechanized` for everything, or an inventory that had been quietly emptied. Two
  // guards, both read at runtime: the inventory has rows, and the four verdicts partition it into
  // more than one bucket.
  expect(FIELDED_INVENTORY.size).toBeGreaterThan(0);
  const buckets = new Set([...FIELDED_INVENTORY.keys()].map((id) => classifyMechanization({ entryId: id, compendium, overlay })));
  expect(buckets.size).toBeGreaterThan(1);
  // And the two ruled entries left for `ruled-narrative` SPECIFICALLY — not for some other
  // clearing verdict that would also empty this list. Remove either marker from the pack and the
  // id falls back to `unmechanized`, reddening both this line and the empty-list expectation above.
  expect(buckets.has("ruled-narrative")).toBe(true);
  for (const id of ["ms_manipulators", "pg_sleeping_bag"]) {
    expect(classifyMechanization({ entryId: id, compendium, overlay })).toBe("ruled-narrative");
  }
});

test("the fielded inventory really is the whole sheet, not a convenient subset: 14 mech weapons + 10 mech systems + 12 rank-1 talents + 21 pilot gear items + every tag they carry", () => {
  const byType = { weapon: 0, system: 0, talent: 0, pilot_gear: 0, tag: 0 } as Record<string, number>;
  for (const row of FIELDED_INVENTORY.values()) byType[row.type] = (byType[row.type] ?? 0) + 1;
  expect(byType.weapon).toBe(14); // matrix §1's "14 distinct"
  expect(byType.system).toBe(10); // matrix §2's "10 distinct"
  expect(byType.talent).toBe(12); // matrix §3's "12 distinct"
  expect(byType.pilot_gear).toBe(21); // matrix §4's "21 distinct" (5 weapons + 4 hardsuits + 12 gear)
  expect(byType.tag).toBe(22);
});

// ── NARRATIVE_ACCOUNTED_FOR's own integrity — the exception table cannot rot silently ──

describe("NARRATIVE_ACCOUNTED_FOR integrity — the false-positive fix must stay honest", () => {
  test("every member is real compendium content (not a typo'd id that would silently clear nothing)", () => {
    for (const entryId of NARRATIVE_ACCOUNTED_FOR.keys()) {
      expect(reachabilityKindOf(entryId)).toBeDefined();
    }
  });

  test("every member carries BOTH citations, non-blank — the two-citation membership rule, enforced at runtime and not just by the type", () => {
    for (const [entryId, m] of NARRATIVE_ACCOUNTED_FOR) {
      // The id rides in the compared value so a failure names WHICH member is under-cited.
      const cited = { id: entryId, account: m.account.trim().length > 20, reader: m.reader.trim().length > 20, ruling: m.ruling.trim().length > 20 };
      expect(cited).toEqual({ id: entryId, account: true, reader: true, ruling: true });
    }
  });

  test("every member would ACTUALLY be a false positive without the exception — i.e. it still carries narrative content the field check flags. A member that no longer needs the exception goes RED here instead of rotting in place", () => {
    for (const entryId of NARRATIVE_ACCOUNTED_FOR.keys()) {
      const kind = reachabilityKindOf(entryId)!;
      expect([entryId, hasUncoveredMechanicalContent(entryId, kind, compendiumFor(entryId))]).toEqual([entryId, true]);
    }
  });

  test("the table is exactly the thirty-one measured false positives and nothing else — growing it is a deliberate, reviewed act, never a drive-by", () => {
    expect([...NARRATIVE_ACCOUNTED_FOR.keys()].sort()).toEqual(
      [
        // The four found on the five FIELDED sheets (2026-08-06's correction session).
        "ms_comp_con_class_assistant_unit",
        "ms_personalizations",
        "pg_light_signature",
        "pg_medium_signature",
        // The four CONSTRUCTION-LANE core bonuses. Every one read `unmechanized` corpus-wide
        // while the construction lane had already wired it; each was added only after reading
        // its reader code AND its own retired `notes` ruling first-hand, per the two-citation
        // rule the tests above enforce at runtime.
        //
        // These are LL1+ content, so NO fielded sheet shows them and the fielded inventory
        // below cannot catch them. They are nonetheless the live risk for the sheet chip, whose
        // whole audience is a pilot who has levelled up.
        "cb_improved_armament",
        "cb_integrated_weapon",
        "cb_mount_retrofitting",
        "cb_neurolink_targeting",
        // The three fielded NPC features (`npc-trait-sweep`, 2026-09-25) whose whole `effect`
        // the spawn freeze carries out — measured flagged by the NPC inspector's "not automated
        // — GM rules this" marker once `npc_feature` resolved in this classifier. Each ruling is
        // the fielded-roster tracker's own row.
        "npcf_ready_and_waiting_elite",
        "npcf_reinforced_chassis",
        "npcf_reinforced_elite",
        // The 2026-10-10 NPC readiness audit's false markers (`npc-gaps` 1.7): Chaff Launchers
        // (Barrel Roll reads it), the Ram Cannon's either-mode rule, and twelve stat folds.
        "npcf_chaff_launchers_ace",
        "npcf_ram_cannon_cataphract",
        "npcf_reinforced_commander",
        "npcf_reinforced_ultra",
        "npcf_reinforced_veteran",
        "npcf_resilient_ultra",
        "npcf_armored_hull_ship",
        "npcf_bonus_hp_rpv",
        "npcf_veteran_human",
        "npcf_armored_human",
        "npcf_armored_human_enhanced",
        "npcf_armored_squad",
        "npcf_shock_and_awe_ultra",
        "npcf_evasive_ultra",
        // The Grunt template's Traits, read by id in `grunt.ts` (`npc-gaps` 2.3).
        "npcf_chaff_grunt",
        "npcf_weak_grunt",
        // The LL1 mech weapon whose `on_attack` restates the variable-damage prompt
        // (`ll1-features` 2.6 ruling, 2.7).
        "mw_ghoul_nexus",
        // The Engineer's prototype weapons, whose Full Repair settings the roster records and the
        // spawn freezes (`ll1-features` 8.6).
        "mw_prototype_1",
        "mw_prototype_2",
        "mw_prototype_3",
      ].sort(),
    );
  });

  // Membership alone proves nothing about what a SHEET renders — the upstream-gate trap this
  // project's tracker names. The tests above pin that each member is real, cited, and still
  // needed; this one pins the consequence: the exception actually reaches the verdict. Without
  // it, deleting a member reddens only "the table has N entries", which is a bookkeeping red,
  // not a behavioural one.
  //
  // **Authoring-proof by construction, per the file header's decoupling rule.** Each entity is
  // classified against an overlay with its own key deliberately REMOVED, so the assertion reads
  // the table and the compendium and nothing else. Authoring one of these later can only ADD an
  // overlay entry, which this fixture drops — so the assertion cannot be falsified by the
  // ordinary act of authoring, and it is not a frozen census literal.
  test("each construction-lane core bonus is `mechanized` BECAUSE of the table — classified with its own overlay key removed, so the table is provably what does the work", () => {
    const CONSTRUCTION_LANE = ["cb_improved_armament", "cb_integrated_weapon", "cb_mount_retrofitting", "cb_neurolink_targeting"] as const;
    for (const entryId of CONSTRUCTION_LANE) {
      const withoutOwnEntry: LoadedOverlay = Object.fromEntries(Object.entries(overlay).filter(([id]) => id !== entryId)) as LoadedOverlay;
      const detail = mechanizationDetail({ entryId, compendium, overlay: withoutOwnEntry });
      // The id rides in the compared value so a failure names WHICH bonus regressed.
      expect([entryId, detail.verdict, detail.basis]).toEqual([entryId, "mechanized", "accounted-narrative"]);
    }
  });

  test("each NPC member is `mechanized` BECAUSE of the table — the same own-key-removed construction, against the NPC content it lives in", () => {
    for (const entryId of [...NARRATIVE_ACCOUNTED_FOR.keys()].filter((id) => id.startsWith("npcf_"))) {
      const withoutOwnEntry: LoadedOverlay = Object.fromEntries(Object.entries(overlay).filter(([id]) => id !== entryId)) as LoadedOverlay;
      const detail = mechanizationDetail({ entryId, compendium: npcCompendium, overlay: withoutOwnEntry });
      expect([entryId, detail.verdict, detail.basis]).toEqual([entryId, "mechanized", "accounted-narrative"]);
    }
  });

  test("mw_ghoul_nexus is `mechanized` BECAUSE of the table, and its reader holds: the real compendium weapon freezes to the `variable` type the pre-roll prompt reads", () => {
    const withoutOwnEntry: LoadedOverlay = Object.fromEntries(Object.entries(overlay).filter(([id]) => id !== "mw_ghoul_nexus")) as LoadedOverlay;
    expect(mechanizationDetail({ entryId: "mw_ghoul_nexus", compendium, overlay: withoutOwnEntry })).toEqual({ verdict: "mechanized", basis: "accounted-narrative" });
    expect(freezeWeaponProfile(compendium.getById("weapon", "mw_ghoul_nexus")!, "mw_ghoul_nexus").damage.type).toBe("variable");
  });

  test("the Engineer's prototype weapons are `mechanized` BECAUSE of the table, and so is the rank that grants each (`ll1-features` 8.6)", () => {
    for (const entryId of ["mw_prototype_1", "mw_prototype_2", "mw_prototype_3"] as const) {
      const withoutOwnEntry: LoadedOverlay = Object.fromEntries(Object.entries(overlay).filter(([id]) => id !== entryId)) as LoadedOverlay;
      const detail = mechanizationDetail({ entryId, compendium, overlay: withoutOwnEntry });
      expect([entryId, detail.verdict, detail.basis]).toEqual([entryId, "mechanized", "accounted-narrative"]);
    }
    for (const entryId of ["t_engineer:1", "t_engineer:2"] as const) expect([entryId, mechanizationDetail({ entryId, compendium, overlay }).verdict]).toEqual([entryId, "mechanized"]);
  });

  test("the NPC marker's one fielded true positive: the Sniper's Climber has rules text and no engine carrier, so it stays `unmechanized`", () => {
    expect(NARRATIVE_ACCOUNTED_FOR.has("npcf_climber_sniper")).toBe(false);
    expect(mechanizationDetail({ entryId: "npcf_climber_sniper", compendium: npcCompendium, overlay })).toEqual({ verdict: "unmechanized", basis: "uncovered-content" });
  });

  test("the DISCLOSED non-member: pg_heavy_signature is byte-identical in shape to its two Signature siblings but carries no pre-existing human ruling (nobody fields it), so transcription-only leaves it unmechanized and REPORTED — not silently inferred from its siblings", () => {
    expect(NARRATIVE_ACCOUNTED_FOR.has("pg_heavy_signature")).toBe(false);
    expect(compendium.has("pilot_gear", "pg_heavy_signature")).toBe(true);
    expect(classifyMechanization({ entryId: "pg_heavy_signature", compendium, overlay })).toBe("unmechanized");
  });
});

// ── the unclassified bucket — surfaced, never folded into the cleared pile ────────────

describe('the "unclassified" bucket is visible: mechanizationDetail\'s basis separates "we could not classify it" from "provably nothing to author", which share the same verdict', () => {
  test("all 8 core wm_* weapon mods land basis \"unclassified-kind\" — the honest gap residue the project's own corpus table counts, which the bare verdict would silently absorb into nothing-to-mechanize", () => {
    const modIds = loadCorePack().items.mod.map((m) => m.id);
    expect(modIds.length).toBe(8);
    for (const id of modIds) {
      const d = mechanizationDetail({ entryId: id, compendium, overlay });
      expect([id, d.verdict, d.basis]).toEqual([id, "nothing-to-mechanize", "unclassified-kind"]);
    }
  });

  test("the fielded frame is unclassified too, not cleared — mf_standard_pattern_i_everest (every one of the five pilots flies one) is outside reachabilityKindOf's scope entirely", () => {
    const d = mechanizationDetail({ entryId: "mf_standard_pattern_i_everest", compendium, overlay });
    expect(d.verdict).toBe("nothing-to-mechanize");
    expect(d.basis).toBe("unclassified-kind");
  });

  test("the discriminating control: a genuinely-cleared entity reports basis \"no-mechanical-content\", NOT \"unclassified-kind\" — so the two are really distinguished and the bucket is not just every nothing-to-mechanize row relabelled", () => {
    const d = mechanizationDetail({ entryId: "pg_smart_scope", compendium, overlay });
    expect(d.verdict).toBe("nothing-to-mechanize");
    expect(d.basis).toBe("no-mechanical-content");
  });

  test("NO entity in the whole fielded inventory falls into the unclassified bucket — the classifier is complete over the surface that actually matters", () => {
    const unclassified = [...FIELDED_INVENTORY.keys()].filter((id) => mechanizationDetail({ entryId: id, compendium, overlay }).basis === "unclassified-kind");
    expect(unclassified).toEqual([]);
  });

  test("the four verdicts' meanings are undisturbed: every basis maps to exactly the verdict it always produced", () => {
    for (const entryId of FIELDED_INVENTORY.keys()) {
      const d = mechanizationDetail({ entryId, compendium, overlay });
      expect([entryId, d.verdict]).toEqual([entryId, classifyMechanization({ entryId, compendium, overlay })]);
    }
  });
});

// ── the talent-rank field-list discriminating count — red witness 1's home ─────────────

test('26 unauthored CORE talent ranks carry real mechanical content (active_effects/actions/deployables/counters, or a description with nothing else) — the field list DISCRIMINATES (red witness 1: delete "active_effects" from MECHANICAL_CONTENT_FIELDS.talent and this count moves)', () => {
  const corePack = loadCorePack(); // CORE only (not +Long Rim)
  let count = 0;
  const ids: string[] = [];
  for (const t of corePack.items.talent) {
    t.ranks.forEach((_, i) => {
      const id = `${t.id}:${i + 1}`;
      if (overlay[id]) return; // authored — outside this count's scope (it measures the UNauthored residue)
      if (hasUncoveredMechanicalContent(id, "talent", compendium)) {
        count++;
        ids.push(id);
      }
    });
  }
  // t_heavy_gunner:3 ("Bracketing Fire") is the worked example of an entry the wrong field
  // name ("effect", which talent ranks never carry) clears silently.
  expect(ids).toContain("t_heavy_gunner:3");
  // 33 → 28 when content-burn's rank 2s of Ace, Bonded, Drone Commander, Exemplar and Gunslinger
  // landed (authored entries are outside this count). 28 → 30 when a rank with no structured
  // field started counting its `description` (`ll1-features` 2.1): Leader 3 and Grease Monkey 3; 30 → 29 with Duelist rank 2 (`ll1-granted-reactions` 3.2); 29 → 28 with Hacker rank 2 (`ll1-invade-options` 3.4); 28 → 27 with Skirmisher rank 2 (`ll1-features` 6.2); 27 → 26 with Leader rank 2 (`ll1-features` 9.1).
  expect(ids).toContain("t_leader:3");
  expect(ids).toContain("t_grease_monkey:3");
  expect(count).toBe(26);
});
