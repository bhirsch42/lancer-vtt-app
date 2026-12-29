/**
 * **Captured resolution records shared by the narrator's golden tests and the glance tests**
 * (`comms-attack-reaction-cards` 2.1). Every fixture here was copied verbatim out of a real
 * `feed.jsonl` (see each one's own note, and `narrate.golden.test.ts`'s section headers for the
 * capture method); they moved here unchanged from that file so a second test file can read the
 * same records instead of a hand-written copy. FIXTURE REALISM (`projects/resolution-narration.md`)
 * is the reason they are shared rather than re-typed.
 */
import type { ResolutionAbout, ResolvedStep } from "@lancer-vtt/domain";

/** Verbatim off `feed.jsonl`: a real tier-1 `npcc_bombard` firing its Bombard Cannon (innate
 *  Difficulty −1, attack bonus +2, a FLAT 5 explosive — `dice: []`, no `sides`) at a cell holding
 *  one Everest, d20 14 with a
 *  scripted Difficulty d6 of 3. Two facts a hand-written fixture would likely have missed:
 *  `about` carries NO `weapon` key at all (the hostile-NPC weapon redaction at
 *  `EncounterRoom.broadcastResolution` strips it — `decisions/0081`), and the innate accuracy
 *  rides BOTH `statusAccuracy.weapon` and `accuracyContributions`. */
export const REAL_BOMBARD_STEPS: ResolvedStep[] = [
  {
    op: "to_hit",
    attacker: "bomb",
    target: "t1",
    d20: 14,
    accuracy: -3,
    statusAccuracy: { intent: 0, attacker: 0, target: 0, weapon: -1 },
    accuracyContributions: [{ name: "npcf_bombard_cannon_bombard", carrier: "bomb", side: "attacker", value: -1 }],
    bonus: 2,
    total: 13,
    vs: "evasion",
    defense: 8,
    result: "hit",
  },
  { op: "damage", dtype: "explosive", dice: [], bonus: 5, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "t1", source: { kind: "weapon", name: "Bombard Cannon", id: "npcf_bombard_cannon_bombard" } },
  { op: "hp_delta", target: "t1", delta: -5 },
  { op: "resource_delta", target: "bomb", key: "attack_ordinal_this_turn", delta: 1 },
];

export const REAL_BOMBARD_ABOUT: ResolutionAbout = { actor: "bomb", action: "skirmish" };

/** Verbatim off `feed.jsonl`: a real Everest swinging a real `mw_variable_sword` (Accurate, and
 *  nothing else that would push the resolution out of `NARRATED_OPS`) through the real merged
 *  overlay, d20 14 with a scripted Accuracy d6 of 3. `about.weapon` IS present here — a PC's own
 *  weapon is never redacted — which is what makes the pair discriminating. */
export const REAL_ACCURATE_STEPS: ResolvedStep[] = [
  {
    op: "to_hit",
    attacker: "snip",
    target: "t1",
    d20: 14,
    accuracy: 3,
    statusAccuracy: { intent: 0, attacker: 1, target: 0 },
    accuracyContributions: [{ name: "tg_accurate", carrier: "snip", side: "attacker", value: 1 }],
    bonus: 0,
    total: 17,
    vs: "evasion",
    defense: 8,
    result: "hit",
  },
  { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "t1", source: { kind: "weapon", name: "Variable Sword", id: "mw_variable_sword" } },
  { op: "hp_delta", target: "t1", delta: -3 },
  { op: "resource_delta", target: "snip", key: "attack_ordinal_this_turn", delta: 1 },
];

export const REAL_ACCURATE_ABOUT: ResolutionAbout = { actor: "snip", action: "skirmish", weapon: { name: "Variable Sword", id: "mw_variable_sword" }, targets: ["t1"] };

/** Verbatim from `feed.jsonl`: `lvtt encounter attack atk --cell 5,5 --weapon mw_mortar`, three characters in the Blast 1 disk. */
export const REAL_MORTAR_BLAST_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "t1", d20: 20, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 23, vs: "evasion", defense: 8, result: "crit" },
  { op: "damage", dtype: "explosive", dice: [6], sides: 6, bonus: 1, preMitigation: 7, ap: false, armor: 0, resisted: false, final: 7, crit: true, target: "t1", source: { kind: "weapon", name: "Mortar", id: "mw_mortar" } },
  { op: "hp_delta", target: "t1", delta: -7 },
  { op: "to_hit", attacker: "atk", target: "t2", d20: 12, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 15, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "explosive", dice: [4], sides: 6, bonus: 1, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "t2", source: { kind: "weapon", name: "Mortar", id: "mw_mortar" } },
  { op: "hp_delta", target: "t2", delta: -5 },
  { op: "to_hit", attacker: "atk", target: "t3", d20: 3, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 6, vs: "evasion", defense: 8, result: "miss" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/**
 * Verbatim from `feed.jsonl` (`resolution-step-beats` 2.3): the same Mortar Blast as
 * {@link REAL_MORTAR_BLAST_STEPS}, driven the same way, but with Target 2 set to 3 HP first
 * (`lvtt encounter set-hp --combatant t2 --hp 3`). Its 5 damage overflows: the structure cascade
 * (Glancing Blow, Impaired, the reset to full, the 2 left over) lands INSIDE the fan-out, right after
 * t2's `hp_delta` and before t3's `to_hit`, because each caught target is its own single-target
 * sub-resolution concatenated in id order (`resolve/attack.ts`).
 */
export const REAL_MORTAR_STRUCTURE_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "t1", d20: 20, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 23, vs: "evasion", defense: 8, result: "crit" },
  { op: "damage", dtype: "explosive", dice: [6], sides: 6, bonus: 1, preMitigation: 7, ap: false, armor: 0, resisted: false, final: 7, crit: true, target: "t1", source: { kind: "weapon", name: "Mortar", id: "mw_mortar" } },
  { op: "hp_delta", target: "t1", delta: -7 },
  { op: "to_hit", attacker: "atk", target: "t2", d20: 12, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 15, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "explosive", dice: [4], sides: 6, bonus: 1, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "t2", source: { kind: "weapon", name: "Mortar", id: "mw_mortar" } },
  { op: "hp_delta", target: "t2", delta: -3 },
  { op: "structure_delta", target: "t2", delta: -1 },
  { op: "table_check", kind: "structure_damage", target: "t2", dice: [5], lowest: 5, ones: 0, track: 3, row: "Glancing Blow" },
  { op: "status_add", target: "t2", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 },
  { op: "hp_delta", target: "t2", delta: 13 },
  { op: "hp_delta", target: "t2", delta: -2 },
  { op: "to_hit", attacker: "atk", target: "t3", d20: 3, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 6, vs: "evasion", defense: 8, result: "miss" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** Verbatim from the same capture's `resolution.about` — note the ABSENT `targets` key. */
export const REAL_MORTAR_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Mortar", id: "mw_mortar", area: { kind: "blast", size: 1 } } };

/** Verbatim: shot 1 of 3, `lvtt encounter barrage atk2 --weapon 1:0 --target t1` (the opener — charges the Full action). */
export const REAL_BARRAGE_OPENER_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk2", target: "t1", d20: 15, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 18, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [5], sides: 6, bonus: 0, preMitigation: 5, ap: false, armor: 1, resisted: false, final: 4, crit: false, target: "t1", source: { kind: "weapon", name: "Assault Rifle", id: "mw_assault_rifle" } },
  { op: "hp_delta", target: "t1", delta: -4 },
  { op: "resource_delta", target: "atk2", key: "attack_ordinal_this_turn", delta: 1 },
];

/** Verbatim from the same entry — note `action: "barrage"` is present only on the OPENER (a continuation is free, so `actionId` is null and the key is omitted). */
export const REAL_BARRAGE_OPENER_ABOUT: ResolutionAbout = { actor: "atk2", action: "barrage", weapon: { name: "Assault Rifle", id: "mw_assault_rifle" }, targets: ["t1"], barrage: true };

/** Verbatim: shot 3 of 3, `lvtt encounter barrage atk2 --weapon 0:1 --target t3` — the Auxiliary RIDER on the already-fired Aux/Aux mount. */
export const REAL_BARRAGE_RIDER_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk2", target: "t3", d20: 15, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 3, total: 18, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [3], sides: 3, bonus: 0, preMitigation: 3, ap: false, armor: 1, resisted: false, final: 2, crit: false, target: "t3", source: { kind: "weapon", name: "Pistol", id: "mw_pistol" } },
  { op: "hp_delta", target: "t3", delta: -2 },
  { op: "resource_delta", target: "atk2", key: "attack_ordinal_this_turn", delta: 1 },
];

/** Verbatim from the same entry — `noBonus: true` beside `barrage: true`. Before 2.2 the wire carried NEITHER (the bash original of `cli/proofs/skirmish-aux-rider.test.ts` recorded `noBonus` as "not CLI-observable"). */
export const REAL_BARRAGE_RIDER_ABOUT: ResolutionAbout = { actor: "atk2", weapon: { name: "Pistol", id: "mw_pistol" }, targets: ["t3"], barrage: true, noBonus: true };

/** REAL: a level-3 pilot's INVADE vs an Everest's E-DEFENSE 8 — FRAGMENT SIGNAL lands 2 Heat + Impaired + Slowed. */
export const REAL_INVADE_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 10, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 2, total: 12, vs: "edef", defense: 8, result: "hit" },
  { op: "heat_delta", target: "def", delta: 2 },
  { op: "status_add", target: "def", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "atk", cause: "tech" },
  { op: "status_add", target: "def", status: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "atk", cause: "tech" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** REAL, post-fix: a tech attack's `about` carries NO `weapon` key — `action` is the Quick Tech slot, not the option. */
export const REAL_INVADE_ABOUT: ResolutionAbout = { actor: "atk", action: "quick_tech", targets: ["def"] };

/** REAL: a `tg_heat_self` Vulture DMR shot — heat on the WIELDER, no damage step of its own. */
export const REAL_SELF_HEAT_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 14, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [3], sides: 6, bonus: 1, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "def", source: { kind: "weapon", name: "Vulture DMR", id: "mw_vulture_dmr" } },
  { op: "hp_delta", target: "def", delta: -4 },
  { op: "heat_delta", target: "atk", delta: 1 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

export const REAL_VULTURE_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Vulture DMR", id: "mw_vulture_dmr" }, targets: ["def"] };

/** REAL: an Everest at 1 HP takes a 4-damage unarmed hit → 0 HP → 1 structure → Glancing Blow (survives, HP resets to full, takes the excess). */
export const REAL_STRUCTURING_HIT_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 15, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 1, total: 16, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "def", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } },
  { op: "hp_delta", target: "def", delta: -1 },
  { op: "structure_delta", target: "def", delta: -1 },
  { op: "table_check", kind: "structure_damage", target: "def", dice: [6], lowest: 6, ones: 0, track: 3, row: "Glancing Blow" },
  { op: "status_add", target: "def", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 },
  { op: "hp_delta", target: "def", delta: 11 },
  { op: "hp_delta", target: "def", delta: -3 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

export const REAL_UNARMED_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Unarmed strike", id: "__fallback__" }, targets: ["def"] };

/** REAL: the same Everest at 2 structure — System Trauma finds no valid mount or system, escalates to a Direct Hit, the HULL check fails, the mech is destroyed. */
export const REAL_DESTRUCTION_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 15, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 1, total: 16, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "def", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } },
  { op: "hp_delta", target: "def", delta: -1 },
  { op: "structure_delta", target: "def", delta: -1 },
  { op: "table_check", kind: "structure_damage", target: "def", dice: [3, 5], lowest: 3, ones: 0, track: 2, row: "System Trauma" },
  { op: "save", actor: "def", against: "hull", d20: 4, accuracy: 0, bonus: 0, total: 4, dc: 11, result: "fail" },
  { op: "destroy", target: "def", destroyed: true },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

// ── The structure / stress cascade (`resolution-narration` 3.2 + 3.3b; capture method in `narrate.golden.test.ts`'s section header). Shared with the map's beat compiler (`resolution-step-beats`). ──

/** REAL: System Trauma destroys a frozen system on a mech carrying a `tg_ai` NHP, and the AI cascade check comes up a natural 1. */
export const REAL_SYSTEM_TRAUMA_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 15, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 1, total: 16, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "def", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } },
  { op: "hp_delta", target: "def", delta: -1 },
  { op: "structure_delta", target: "def", delta: -1 },
  { op: "table_check", kind: "structure_damage", target: "def", dice: [3], lowest: 3, ones: 0, track: 3, row: "System Trauma" },
  { op: "destroy_item", target: "def", key: "system:0", destroyed: true },
  { op: "ai_cascade_check", target: "def", d20: 1, cascaded: true },
  { op: "status_add", target: "def", status: "Cascading", expiry: { kind: "until_removed" } },
  { op: "hp_delta", target: "def", delta: 11 },
  { op: "hp_delta", target: "def", delta: -3 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** REAL: a Vulture DMR (`tg_accurate` + `tg_overkill` + `tg_heat_self` 1) fired at the heat cap — the STRESS cascade lands on the WIELDER, not on the target it shot. */
export const REAL_OVERHEAT_CASCADE_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 15, accuracy: 3, statusAccuracy: { intent: 0, attacker: 1, target: 0 }, accuracyContributions: [{ name: "tg_accurate", carrier: "atk", side: "attacker", value: 1 }], bonus: 1, total: 19, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 1, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "def", source: { kind: "weapon", name: "Vulture DMR", id: "mw_vulture_dmr" } },
  { op: "hp_delta", target: "def", delta: -5 },
  { op: "stress_delta", target: "atk", delta: -1 },
  { op: "table_check", kind: "overheating", target: "atk", dice: [6], lowest: 6, ones: 0, track: 3, row: "Emergency Shunt" },
  { op: "status_add", target: "atk", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 },
  { op: "heat_delta", target: "atk", delta: -6 },
  { op: "heat_delta", target: "atk", delta: 1 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** The three Custom Paint Job branches share everything up to the structure point; only the tail differs. */
const CPJ_HEAD: ResolvedStep[] = [
  { op: "to_hit", attacker: "A", target: "B", d20: 8, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 0, total: 8, vs: "evasion", defense: 1, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "B", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } },
  { op: "hp_delta", target: "B", delta: -3 },
  { op: "structure_delta", target: "B", delta: -1 },
];
const CPJ_ORDINAL: ResolvedStep = { op: "resource_delta", target: "A", key: "attack_ordinal_this_turn", delta: 1 };

/** REAL (broadcast): the charge is spent, the d6 comes up a 6, the hit is ignored and the mech is back to 1 HP with its structure point returned. */
export const REAL_CPJ_SUCCESS_STEPS: ResolvedStep[] = [
  ...CPJ_HEAD,
  { op: "affordance_use_set", target: "B", key: "ms_custom_paint_job:0", uses: 1 },
  { op: "intercept", target: "B", source: { name: "Custom Paint Job", id: "ms_custom_paint_job" }, sides: 6, threshold: 6, roll: 6, ignored: true },
  { op: "hp_delta", target: "B", delta: 1 },
  { op: "structure_delta", target: "B", delta: 1 },
  CPJ_ORDINAL,
];

/** REAL (broadcast): the charge is spent on the ROLL, the d6 comes up a 3, and the cascade runs on into the Structure Damage table. */
export const REAL_CPJ_FAILED_STEPS: ResolvedStep[] = [
  ...CPJ_HEAD,
  { op: "affordance_use_set", target: "B", key: "ms_custom_paint_job:0", uses: 1 },
  { op: "intercept", target: "B", source: { name: "Custom Paint Job", id: "ms_custom_paint_job" }, sides: 6, threshold: 6, roll: 3, ignored: false },
  { op: "table_check", kind: "structure_damage", target: "B", dice: [5], lowest: 5, ones: 0, track: 2, row: "Glancing Blow" },
  { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 },
  { op: "hp_delta", target: "B", delta: 3 },
  { op: "hp_delta", target: "B", delta: -1 },
  CPJ_ORDINAL,
];

/** REAL (broadcast): the offer was RAISED and answered "save" — `declined: true`, no `roll`, and no charge step at all. */
export const REAL_CPJ_DECLINED_STEPS: ResolvedStep[] = [
  ...CPJ_HEAD,
  { op: "intercept", target: "B", source: { name: "Custom Paint Job", id: "ms_custom_paint_job" }, sides: 6, threshold: 6, ignored: false, declined: true },
  { op: "table_check", kind: "structure_damage", target: "B", dice: [3], lowest: 3, ones: 0, track: 2, row: "System Trauma" },
  { op: "destroy_item", target: "B", key: "system:1", destroyed: true },
  { op: "hp_delta", target: "B", delta: 3 },
  { op: "hp_delta", target: "B", delta: -1 },
  CPJ_ORDINAL,
];

/** REAL, captured 2026-09-17 off `cli/proofs/burn-readout.test.ts`'s Napalm Bomb cast: a burn-typed NPC weapon attack — the `burn_set` MARK beside the damage it dealt. */
export const REAL_BURN_ATTACK_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "pyro", target: "tgt", d20: 15, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 2, total: 17, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "burn", dice: [], bonus: 4, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "tgt", source: { kind: "weapon", name: "Napalm Bomb", id: "npcf_napalm_bomb_pyro" } },
  { op: "hp_delta", target: "tgt", delta: -4 },
  { op: "burn_set", target: "tgt", burn: 4, prev: 0 },
  { op: "damage", dtype: "heat", dice: [], bonus: 4, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "tgt", source: { kind: "weapon", name: "Napalm Bomb", id: "npcf_napalm_bomb_pyro" } },
  { op: "heat_delta", target: "tgt", delta: 4 },
  { op: "resource_set", target: "pyro", key: "loaded:npc:4", val: 0, prev: 0, prevAbsent: true },
  { op: "resource_delta", target: "pyro", key: "attack_ordinal_this_turn", delta: 1 },
];

// ── Saves (`resolution-narration` 3.1; capture method in `narrate.golden.test.ts`'s SAVES header). Shared with the map's beat compiler (`resolution-step-beats` Phase 2). ──

/**
 * A2 — the talent rider of `narrate.golden.test.ts`'s `REAL_TALENT_SAVE_FAIL_STEPS` a turn later, with the defender now Impaired. Two independent provenance
 * lists in ONE capture: the attack axis carries the core bonus's conditional +1
 * (`cb_predators_instinct`), the save axis carries Impaired's `saveCheckBonus: -1`. The save
 * PASSES, so nothing lands and the SAVE row is the only witness that it was rolled.
 */
export const REAL_TALENT_SAVE_PASS_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 1, accuracy: 2, statusAccuracy: { intent: 0, attacker: 1, target: 0 }, accuracyContributions: [{ name: "cb_predators_instinct", carrier: "atk", side: "attacker", value: 1 }], bonus: 6, total: 9, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "kinetic", dice: [4], sides: 6, bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false, target: "def", source: { kind: "weapon", name: "Unarmed strike", id: "__fallback__" } },
  { op: "hp_delta", target: "def", delta: -4 },
  { op: "save", actor: "def", against: "hull", d20: 20, accuracy: -1, accuracyContributions: [{ name: "Impaired", carrier: "def", value: -1 }], bonus: 0, total: 19, dc: 16, result: "pass" },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];

/** A REAL `mw_concussion_missiles` shot, equipped from the compendium — the `tg_knockback` `forced_move` is the step that keeps it declining. */
export const REAL_CONCUSSION_ABOUT: ResolutionAbout = { actor: "atk", action: "skirmish", weapon: { name: "Concussion Missiles", id: "mw_concussion_missiles" }, targets: ["def"] };
export const REAL_CONCUSSION_STEPS: ResolvedStep[] = [
  { op: "to_hit", attacker: "atk", target: "def", d20: 10, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0 }, bonus: 6, total: 16, vs: "evasion", defense: 8, result: "hit" },
  { op: "damage", dtype: "explosive", dice: [2], sides: 3, bonus: 0, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "def", source: { kind: "weapon", name: "Concussion Missiles", id: "mw_concussion_missiles" } },
  { op: "hp_delta", target: "def", delta: -2 },
  { op: "save", actor: "def", against: "hull", d20: 1, accuracy: 0, bonus: 0, total: 1, dc: 16, result: "fail" },
  { op: "status_add", target: "def", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "atk" },
  { op: "forced_move", target: "def", from: { grid: "square", x: 3, y: 0 }, to: { grid: "square", x: 5, y: 0 }, distance: 2 },
  { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
];
