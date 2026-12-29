/**
 * The **entry-test reachability check** — the runtime sibling of `coverage.ts`'s static
 * {@link reachabilityKindOf}/{@link REACHABLE_TRIGGER_POINTS} check. Where `coverage.ts` asks
 * "does ANY real combatant of this entity KIND have a gather vector at this trigger point" (a
 * static, per-clause question), this module asks the complementary, per-TEST question: "does
 * THIS SPECIFIC fixture combatant actually carry this entry id where it really lives?"
 *
 * **This is the tool-check form of the carrier-reachability convention:** every entry test authoring
 * a NON-talent carrier's clause must spawn the entity WHERE IT REALLY LIVES — a system via
 * `base.equippedSystems`, a weapon/tag via a real attack's `base.weapons`, a talent/core-bonus
 * via `base.pilotEffectIds`, pilot gear via `base.pilotGearEffectIds` (classified here off the
 * `pg_` prefix). NEVER the `pilotEffectIds`-injection shortcut for a system/weapon carrier —
 * that is exactly how `ms_type_i_flight_system` shipped a false clear (an entry test proved the atom
 * interpreted correctly, but the fixture itself lied about where the clause lived, so the "pass"
 * proved nothing about a real spawned mech).
 *
 * `verifyEntryCarrier` answers that question directly: given an entry test's own `state` +
 * `combatantId` + the entry id its clause is authored against, does the fixture combatant
 * ACTUALLY carry that id in the RIGHT capability cluster for its inferred kind? A caller (a
 * review script, a future `lvtt overlay` verb, or a human reviewer) uses this to reject an entry test
 * whose fixture carries a system/weapon id via `pilotEffectIds` instead of
 * `equippedSystems`/`weapons`.
 */
import type { Combatant, EncounterState } from "@lancer-vtt/domain";
import { reachabilityKindOf, type ReachabilityKind } from "./coverage";
import { combatantEffectIds } from "./loader";

/** The outcome of a {@link verifyEntryCarrier} check. */
export type EntryCarrierVerdict =
  | { ok: true; kind: ReachabilityKind | undefined }
  | { ok: false; kind: ReachabilityKind; reason: string };

export type VerifyEntryCarrierArgs = {
  state: EncounterState;
  combatantId: string;
  entryId: string;
};

/** Whether `entryId` appears in `c`'s frozen `equippedSystems` (the real system-carrier field). */
function carriesAsSystem(c: Combatant, entryId: string): boolean {
  return (c.base.equippedSystems ?? []).some((s) => s.id === entryId);
}

/** Whether `entryId` appears as a weapon (or a weapon's tag) among `c`'s frozen `weapons`. */
function carriesAsWeaponOrTag(c: Combatant, entryId: string, kind: "weapon" | "tag"): boolean {
  return (c.base.weapons ?? []).some((w) =>
    kind === "weapon" ? w.id === entryId : (w.tags ?? []).some((t) => t.id === entryId),
  );
}

/**
 * Whether `entryId` appears in `c`'s frozen `pilotEffectIds`/`frameEffectIds`/`pilotGearEffectIds`
 * (the real talent/core-bonus/pilot-gear fields) — a `pilot_gear`-kind entry is verified the
 * same way a `talent`/`core_bonus` one is.
 */
function carriesAsPilotEffect(c: Combatant, entryId: string): boolean {
  return combatantEffectIds(c).includes(entryId);
}

/**
 * Whether `entryId` appears specifically in `c`'s frozen `npcFeatureEffectIds` (Gap A,
 * `npc-features-fielded-roster` Phase 1) — one of the two legitimate carrier fields for an
 * `npc_feature`-kind entry, the sibling of {@link carriesAsSystem} below.
 *
 * `reachabilityKindOf` classifies every `npcf_*` id as kind `"npc_feature"` by PREFIX ALONE — it
 * never looks at the underlying compendium item's `type`. A System-typed NPC feature (Prowl,
 * Point-Defense Shield) legitimately rides `equippedSystems` instead, and a WEAPON-typed one
 * (the Berserker's Chain Axe, the Ronin's Carbon Fiber Sword) legitimately rides `base.weapons`,
 * per Q1's double-gather exclusion (`spawnNpc` routes each merged feature through
 * `isNpcWeaponFeature` FIRST — a Weapon-typed feature freezes via `freezeNpcWeapon` into
 * `base.weapons` with `WeaponProfile.id = feature.id` and never enters `displayFeatures`, so it
 * joins NEITHER `npcFeatureEffectIds` NOR `equippedSystems`; its live gather vector is
 * `loader.ts`'s `gatherHandlers` off `overlay[weapon.id]`). So `verifyEntryCarrier` treats an
 * `npc_feature`-kind id as carried when it appears in EXACTLY ONE of those THREE fields, and
 * fails loudly (naming the double-gather shape) when it appears in more than one. See
 * {@link verifyEntryCarrier}'s `npc_feature` arm.
 */
function carriesAsNpcFeature(c: Combatant, entryId: string): boolean {
  return (c.base.npcFeatureEffectIds ?? []).includes(entryId);
}

/**
 * Verify that `combatantId` in `state` genuinely carries `entryId` in the capability cluster
 * its inferred {@link ReachabilityKind} demands — the carrier-reachability convention as a
 * callable check, not just a documented review rule.
 *
 * An **unclassified** id (`reachabilityKindOf` returns `undefined` — a status/action/
 * frame-effect name) always passes: this check only polices the kinds it can confidently infer,
 * exactly like `coverage.ts`'s static sibling. A combatant that doesn't exist in `state` fails
 * closed (never a crash).
 */
export function verifyEntryCarrier(args: VerifyEntryCarrierArgs): EntryCarrierVerdict {
  const { state, combatantId, entryId } = args;
  const kind = reachabilityKindOf(entryId);
  if (kind === undefined) return { ok: true, kind: undefined };
  const c = state.combatants[combatantId];
  if (!c) return { ok: false, kind, reason: `combatant "${combatantId}" not found in state` };

  // `npc_feature` is its own arm, not folded into the generic `carries` ternary below: unlike
  // every other kind, it has THREE legitimate carrier fields, because `reachabilityKindOf`
  // classifies every `npcf_*` id as `npc_feature` by id prefix alone, with no look at the
  // compendium item's real `type`, and `spawnNpc` freezes each `type` somewhere different:
  //   - Trait / Reaction / Tech  → `base.npcFeatureEffectIds`  (the pilot-vector gather)
  //   - System                   → `base.equippedSystems`      (`gatherSystemHandlers`)
  //   - Weapon                   → `base.weapons`              (`gatherHandlers`, `overlay[weapon.id]`)
  // The third leg was added by `npc-features-fielded-roster` Phase 9, which authored the pack's
  // first Weapon-typed NPC features (`npcf_chain_axe_berserker`, `npcf_carbon_fiber_sword_ronin`):
  // `spawnNpc` routes a merged feature through `isNpcWeaponFeature` FIRST, so a Weapon-typed one
  // freezes via `freezeNpcWeapon` (which preserves `WeaponProfile.id = feature.id`) and is dropped
  // from `displayFeatures` before the `npcFeatureEffectIds` freeze — it is in neither of the other
  // two fields, and this arm used to fail-closed on a CORRECTLY spawned Berserker/Ronin. So
  // "carried correctly" means EXACTLY ONE of the three, and appearing in more than one is itself
  // the failure (the double-gather shape Q1's exclusion exists to prevent), not a pass.
  if (kind === "npc_feature") {
    const fields = [
      ["base.npcFeatureEffectIds", carriesAsNpcFeature(c, entryId)],
      ["base.equippedSystems", carriesAsSystem(c, entryId)],
      ["base.weapons", carriesAsWeaponOrTag(c, entryId, "weapon")],
    ] as const;
    const carriedBy = fields.filter(([, held]) => held).map(([name]) => name);
    if (carriedBy.length > 1) {
      return {
        ok: false,
        kind,
        reason: `entry "${entryId}" (inferred kind "npc_feature") is carried by MORE THAN ONE of ${carriedBy.join(" AND ")} — the double-gather shape Q1's exclusion is meant to prevent (a feature must ride exactly one vector; docs/agents/memories/pack-authoring.md "NPC overlay entries: the carrier type gate")`,
      };
    }
    if (carriedBy.length === 1) return { ok: true, kind };
    return {
      ok: false,
      kind,
      reason: `entry "${entryId}" (inferred kind "npc_feature") is not carried by combatant "${combatantId}" in base.npcFeatureEffectIds, base.equippedSystems or base.weapons — an entry test for an npc_feature carrier must spawn the entity WHERE IT REALLY LIVES (the carrier-reachability convention, decisions/0083)`,
    };
  }

  const carries =
    kind === "system"
      ? carriesAsSystem(c, entryId)
      : kind === "weapon" || kind === "tag"
        ? carriesAsWeaponOrTag(c, entryId, kind)
        : carriesAsPilotEffect(c, entryId); // talent | core_bonus | pilot_gear

  if (carries) return { ok: true, kind };
  const rightField =
    kind === "system"
      ? "base.equippedSystems"
      : kind === "weapon" || kind === "tag"
        ? "base.weapons"
        : kind === "pilot_gear"
          ? "base.pilotGearEffectIds"
          : "base.pilotEffectIds/frameEffectIds";
  // A system/weapon/tag entry sitting in `pilotEffectIds` instead is the NAMED false-clear
  // shape (`ms_type_i_flight_system`'s own shipped mistake) — call it out by name when it's
  // literally what happened, not just "not found."
  const isPilotEffectHack =
    (kind === "system" || kind === "weapon" || kind === "tag") && carriesAsPilotEffect(c, entryId);
  const reason = isPilotEffectHack
    ? `entry "${entryId}" (inferred kind "${kind}") was injected via pilotEffectIds instead of ${rightField} — the exact pilotEffectIds-hack shape that let ms_type_i_flight_system ship a false clear; spawn the entity WHERE IT REALLY LIVES (the carrier-reachability convention, decisions/0083)`
    : `entry "${entryId}" (inferred kind "${kind}") is not carried by combatant "${combatantId}" in ${rightField} — an entry test for a ${kind} carrier must spawn the entity WHERE IT REALLY LIVES (the carrier-reachability convention, decisions/0083)`;
  return { ok: false, kind, reason };
}

