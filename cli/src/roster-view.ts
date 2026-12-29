/**
 * Read-only views over the local roster — pure formatting of raw state and the
 * *computed* stat block. The computed stats are derived on demand via
 * `@lancer-vtt/rules`' `compute(pilot, compendium)` — stats are a pure
 * client-side derivation, never stored/synced/undone — so printing the stat
 * block after a build is the "live, correct computed mech stats" payoff at the
 * CLI: every command re-derives the numbers from raw data + the compendium.
 *
 * Everything here is a pure function of (state, compendium) → strings/JSON; the
 * driver (`index.ts`) does the I/O.
 */
import type { Compendium } from "@lancer-vtt/compendium";
import {
  composedMounts,
  haseBudget,
  loadoutViolations,
  slotSizesForMount,
  type LoadoutViolation,
  type PilotData,
  type RosterState,
} from "@lancer-vtt/domain";
import {
  compute,
  mechanizationDetail,
  resolveWeaponProfile,
  type ComputedMech,
  type ComputedPilotStats,
  type LoadedOverlay,
  type ResolvedWeaponProfile,
} from "@lancer-vtt/rules";
import { resolveByRef } from "./argHelpers";

/**
 * Whether a compendium entity (a talent rank, an equipped system, a pilot gear item) is a
 * reported `unmechanized` gap per {@link mechanizationDetail} — `true` = flag it,
 * `false` = it's fine (mechanized / provably nothing to author / a ruled narrative
 * no-op), `null` = **not evaluated at all**, because `pilotView` was called with no `overlay`
 * (`roster show`'s `--pack` was omitted). `null` is deliberately distinct from `false`: without
 * a real sidecar overlay loaded, the only honest overlay to classify against is the intrinsics-
 * only `SEED_OVERLAY`, which would misreport almost the WHOLE corpus as fiction-only (the exact
 * cry-wolf failure mode `mechanization.ts`'s module doc exists to avoid) — so `pilotView` simply
 * doesn't compute a verdict at all when no overlay is supplied, and `renderPilotView` renders no
 * marker line for `null`, never a false "fiction-only".
 */
export type FictionOnlyMark = boolean | null;

/** Find a pilot by id, or by a case-insensitive callsign/name substring (first match). */
export function findPilot(state: RosterState, ref: string): PilotData | undefined {
  const res = resolveByRef(ref, {
    byId: (id) => state.pilots[id],
    candidates: () => Object.values(state.pilots),
    fields: (p) => [p.callsign, p.name],
    idOf: (p) => p.id,
  });
  return res && "match" in res ? res.match : undefined;
}

/** A one-line summary of a pilot for `lvtt roster ls`. */
export function pilotSummary(p: PilotData): string {
  const used = p.mechSkills.hull + p.mechSkills.agi + p.mechSkills.sys + p.mechSkills.eng;
  const budget = haseBudget(p); // never hand-roll `N + level` — the reducer's cap is the source
  return (
    `${p.id}  "${p.callsign}" (${p.name})  L${p.level}  ` +
    `HASE ${p.mechSkills.hull}/${p.mechSkills.agi}/${p.mechSkills.sys}/${p.mechSkills.eng} ` +
    `[${used}/${budget}]  mechs:${p.mechs.length}`
  );
}

/**
 * The full computed snapshot of a pilot: raw identity + HASE allocation + every
 * mech's computed stat block (frame resolved, HASE/grit folded in, bonuses
 * applied). Returned as a structured object so the human and `--json` formatters
 * share one source of truth.
 */
export type PilotView = {
  id: string;
  callsign: string;
  name: string;
  /** The portrait URL (`PilotData.image`), or null when unset. */
  image: string | null;
  level: number;
  grit: number;
  mechSkills: PilotData["mechSkills"];
  haseUsed: number;
  haseBudget: number;
  mechs: MechView[];
  /** On-foot combat stats (Core p. 28/48) — the pure `computePilotStats` derivation. */
  combat: ComputedPilotStats;
  /** The pilot's carried on-foot HP (`PilotData.currentHp`), clamped to `combat.hp`; full when none is carried. */
  currentHp: number;
  /**
   * Every talent RANK the pilot holds (one row per rank 1..N, not one row per talent).
   * `fictionOnly` is {@link FictionOnlyMark}'s `null` unless `pilotView` was given an `overlay`.
   */
  talents: TalentRankView[];
  /** The pilot's personal gear (on-foot loadout) — same marker discipline as {@link talents}. */
  gear: GearItemView[];
}

export type TalentRankView = {
  talentId: string;
  rank: number;
  name: string | null;
  fictionOnly: FictionOnlyMark;
}

export type GearItemView = {
  id: string;
  name: string | null;
  fictionOnly: FictionOnlyMark;
}

export type MechView = {
  id: string;
  name: string;
  frameId: string | null;
  frameName: string | null;
  /** The portrait URL (`MechData.image`), or null when unset (the board falls back to chassis art). */
  image: string | null;
  /** Computed stats, or null when no frame is picked yet (compute omits it). */
  stats: ComputedMech["stats"] | null;
  mounts: MountView[];
  /** Equipped systems on the active loadout (resolved id → name), each with its fiction-only mark. */
  systems: { id: string; name: string | null; fictionOnly: FictionOnlyMark }[];
  /**
   * All loadout invariant violations on this mech's active loadout
   * (`loadoutViolations`) — empty when
   * legal. **Presentation only**: never gates anything here — a context-changing
   * command (a core-bonus untake, an un-retrofit) can leave this non-empty without
   * any command having been rejected (allow-and-flag).
   */
  violations: LoadoutViolation[];
}

export type SlotView = {
  index: number;
  size: string;
  weaponId: string | null;
  weaponName: string | null;
  /** Attached weapon-mod id, or null when unmodded. */
  modId: string | null;
  /** Attached mod's name (display), or null. */
  modName: string | null;
  /**
   * The composed post-mod weapon profile (damage/range/tags, mod contributions
   * concatenated in) — the `resolveWeaponProfile` display read. Null when
   * the slot holds no weapon.
   */
  profile: ResolvedWeaponProfile | null;
}

export type MountView = {
  index: number;
  type: string;
  slots: SlotView[];
}

/**
 * Build the full computed pilot view. `overlay` is **optional and opt-in**:
 * pass a real, loaded `LoadedOverlay` (`roster show
 * --pack <sidecar>`'s caller builds `SEED_OVERLAY ∪` that sidecar, same convention `lvtt overlay
 * gaps`/`validate` use) to populate every talent-rank/system/gear row's {@link FictionOnlyMark}.
 * Omitted, every mark is `null` and no row is ever flagged — the CLI never defaults to the
 * intrinsics-only `SEED_OVERLAY`, which would misreport nearly the whole corpus as fiction-only
 * (see {@link FictionOnlyMark}'s doc).
 */
export function pilotView(pilot: PilotData, compendium: Compendium, overlay?: LoadedOverlay): PilotView {
  const { pilot: computed, mechs: computedMechs } = compute(pilot, compendium);
  const byId = new Map(computedMechs.map((m) => [m.id, m]));

  const fictionOnlyOf = (entryId: string): FictionOnlyMark => {
    if (!overlay) return null;
    return mechanizationDetail({ entryId, compendium, overlay }).verdict === "unmechanized";
  };

  const mechs: MechView[] = pilot.mechs.map((m) => {
    const frame = m.frameId ? compendium.getById("frame", m.frameId) : undefined;
    const loadout = m.loadouts[m.activeLoadoutIndex];
    // Route through `composedMounts`, not `loadout.mounts`
    // directly: bonus mounts (Improved Armament's Flex, Integrated Weapon's Aux)
    // otherwise never render here, and a
    // stored mount minted before a slot-count table correction (e.g. a 1-slot
    // Flex) only reaches its full slot count through the composed array.
    const composed = loadout ? composedMounts(loadout, pilot, compendium) : [];
    const mounts: MountView[] =
      composed.map((mount, mi) => {
        const sizes = slotSizesForMount(mount.type) ?? [];
        return {
          index: mi,
          type: mount.type,
          slots: mount.slots.map((s, si): SlotView => {
            const weapon = s.weaponId ? compendium.getById("weapon", s.weaponId) : undefined;
            const modId = s.modId ?? null;
            const mod = modId ? compendium.getById("mod", modId) : undefined;
            // The post-mod display profile — composed once here, off the
            // shared `@lancer-vtt/rules` helper, so the CLI shows the modified
            // damage/range/tags the same way the UI will.
            const profile = s.weaponId
              ? resolveWeaponProfile(s.weaponId, modId, compendium)
              : null;
            return {
              index: si,
              size: sizes[si] ?? "?",
              weaponId: s.weaponId,
              weaponName: weapon ? (weapon as { name?: string }).name ?? null : null,
              modId,
              modName: mod ? (mod as { name?: string }).name ?? null : null,
              profile,
            };
          }),
        };
      });
    const systems = (loadout?.systems ?? []).map((id) => {
      const sys = compendium.getById("system", id);
      return { id, name: sys ? (sys as { name?: string }).name ?? null : null, fictionOnly: fictionOnlyOf(id) };
    });
    return {
      id: m.id,
      name: m.name,
      frameId: m.frameId,
      frameName: frame ? (frame as { name?: string }).name ?? null : null,
      image: m.image || null,
      stats: byId.get(m.id)?.stats ?? null,
      mounts,
      systems,
      violations: loadoutViolations(m, pilot, compendium),
    };
  });

  // Talent RANKS the pilot holds — one row per rank 1..N (`pilot.talents[talentId]` is the
  // HIGHEST held rank, and the classifier operates at rank granularity: `t_black_thumb:1`'s
  // verdict can differ from `t_black_thumb:2`'s), not one row per talent.
  const talents: TalentRankView[] = Object.entries(pilot.talents).flatMap(([talentId, heldRank]) => {
    const talent = compendium.getById("talent", talentId);
    const rows: TalentRankView[] = [];
    for (let rank = 1; rank <= heldRank; rank++) {
      rows.push({
        talentId,
        rank,
        name: talent ? (talent as { name?: string }).name ?? null : null,
        fictionOnly: fictionOnlyOf(`${talentId}:${rank}`),
      });
    }
    return rows;
  });

  const gear: GearItemView[] = pilot.gear.map((id) => {
    const g = compendium.getById("pilot_gear", id);
    return { id, name: g ? (g as { name?: string }).name ?? null : null, fictionOnly: fictionOnlyOf(id) };
  });

  const used = pilot.mechSkills.hull + pilot.mechSkills.agi + pilot.mechSkills.sys + pilot.mechSkills.eng;
  return {
    id: computed.id,
    callsign: computed.callsign,
    name: computed.name,
    image: pilot.image || null,
    level: computed.level,
    grit: computed.grit,
    mechSkills: pilot.mechSkills,
    haseUsed: used,
    haseBudget: haseBudget(pilot),
    mechs,
    combat: computed.combat,
    currentHp: Math.max(0, Math.min(pilot.currentHp ?? computed.combat.hp, computed.combat.hp)),
    talents,
    gear,
  };
}

/** The literal marker text a `fictionOnly: true` row carries — one spelling, shared by every call site. */
const FICTION_ONLY_MARKER = "⚠ fiction-only in this client";

/** `""` for `false`/`null` (no marker), the shared marker text for `true`. */
function fictionOnlySuffix(mark: FictionOnlyMark): string {
  return mark ? `  ${FICTION_ONLY_MARKER}` : "";
}

/** Render a {@link PilotView} as a human-readable block (the "stat block" payoff). */
export function renderPilotView(v: PilotView): string {
  const lines: string[] = [];
  lines.push(`PILOT  "${v.callsign}" — ${v.name}   [${v.id}]`);
  lines.push(`  portrait: ${v.image ?? "(none)"}`);
  lines.push(
    `  level ${v.level}   grit ${v.grit}   ` +
      `HASE H${v.mechSkills.hull} A${v.mechSkills.agi} S${v.mechSkills.sys} E${v.mechSkills.eng} ` +
      `(${v.haseUsed}/${v.haseBudget})`,
  );
  // The on-foot combat block (Core p. 28/48) — a pure `computePilotStats`
  // derivation, same "always recompute, never store" payoff as the mech block
  // below. Pilot personal armor (5 hardsuits) is the only source that moves
  // these off their bases today.
  const c = v.combat;
  lines.push(
    `  ON FOOT  HP ${v.currentHp}/${c.hp}   ARMOR ${c.armor}   EVASION ${c.evasion}   E-DEF ${c.edef}   ` +
      `SPEED ${c.speed}   SIZE ${c.size}`,
  );
  lines.push(
    `           SAVE ${c.save}   SENSORS ${c.sensorRange}   ATTACK +${c.attackBonus}   TECH +${c.techAttack}`,
  );
  // Talents + gear — printed even with no overlay loaded (fictionOnlySuffix renders nothing
  // for `null`), so `roster show` without `--pack` carries no marker column at all.
  if (v.talents.length > 0) {
    lines.push("");
    lines.push("  TALENTS");
    for (const t of v.talents) {
      const label = t.name ? `${t.name} ${t.rank}` : `${t.talentId}:${t.rank}`;
      lines.push(`    ${label}${fictionOnlySuffix(t.fictionOnly)}`);
    }
  }
  if (v.gear.length > 0) {
    lines.push("");
    lines.push("  GEAR");
    for (const g of v.gear) {
      lines.push(`    ${g.name ?? g.id}${fictionOnlySuffix(g.fictionOnly)}`);
    }
  }
  for (const m of v.mechs) {
    lines.push("");
    lines.push(`  MECH  ${m.name}   [${m.id}]`);
    lines.push(`    frame: ${m.frameName ?? "(none — pick a frame)"}`);
    lines.push(`    portrait: ${m.image ?? "(none — chassis art)"}`);
    if (m.stats) {
      const s = m.stats;
      lines.push(
        `    HP ${s.hp}   EVASION ${s.evasion}   E-DEF ${s.edef}   SPEED ${s.speed}   SIZE ${s.size}`,
      );
      lines.push(
        `    HEATCAP ${s.heatcap}   REPCAP ${s.repcap}   SAVE ${s.save}   SENSORS ${s.sensorRange}   TECH ${s.techAttack}`,
      );
      lines.push(`    SP ${s.spUsed}/${s.spMax}   LIMITED +${s.limitedBonus}`);
    }
    for (const mount of m.mounts) {
      for (const slot of mount.slots) {
        const what = slot.weaponName ?? slot.weaponId ?? "(empty)";
        lines.push(`    mount ${mount.index} ${mount.type} / slot ${slot.index} (${slot.size}): ${what}`);
        if (slot.modId) {
          lines.push(`      mod: ${slot.modName ?? slot.modId}`);
        }
        // The composed post-mod profile — only printed when there's a
        // weapon (and worth showing: a mod-bearing slot reads the modified stats).
        if (slot.profile && (slot.profile.damage.length || slot.profile.range.length || slot.profile.tags.length)) {
          const p = slot.profile;
          const dmg = p.damage.map((d) => `${d.val ?? "?"} ${d.type ?? ""}`.trim()).join(", ");
          const rng = p.range.map((r) => `${r.type ?? ""} ${r.val ?? "?"}`.trim()).join(", ");
          const tags = p.tags.map((t) => (t.val !== undefined ? `${t.id} ${t.val}` : t.id)).join(", ");
          const parts: string[] = [];
          if (dmg) parts.push(`dmg ${dmg}`);
          if (rng) parts.push(`range ${rng}`);
          if (tags) parts.push(`tags ${tags}`);
          if (parts.length) lines.push(`      profile: ${parts.join("  |  ")}`);
        }
      }
    }
    for (const sys of m.systems) {
      lines.push(`    system: ${sys.name ?? sys.id}${fictionOnlySuffix(sys.fictionOnly)}`);
    }
    // Allow-and-flag: a context-changing command (a core-bonus untake, an un-retrofit) can leave the
    // mount block above legal-looking but the composed loadout invalid — never a
    // rejected command, always surfaced here.
    for (const v of m.violations) {
      lines.push(`    ⚠ INVALID (${v.kind}): ${v.message}`);
    }
  }
  return lines.join("\n");
}
