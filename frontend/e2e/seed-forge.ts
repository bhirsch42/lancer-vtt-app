/**
 * Seed fixture for the FORGE flows (`forge-card`, `forge-terminal`, `forge-build`).
 *
 * Three pilots owned by the player slot, built through the REAL `applyRoster` reducer so they are
 * structurally identical to app-created builds:
 *   - **Recon** — a fresh, frameless pilot with only a single rank-I talent (the incomplete
 *     build): every budget section is open, so `buildSignals` yields several `todo`s — including
 *     the LL0 starting-shape ones. The card badges its count.
 *   - **Vanguard** — a fully-built level-0 pilot (HASE / skills / talents / pilot-gear all at
 *     budget *and in the RAW LL0 starting shape* — four distinct rank-I triggers, three distinct
 *     rank-I talents — plus a frame, a weapon in every mount, AND system points spent to budget):
 *     `buildSignals` yields `[]`, so FORGE shows nothing.
 *   - **Kestrel** — Vanguard's build one HASE point short: exactly one item left, so finishing it
 *     in the browser is one click (the completion flows).
 *
 * `reconSignalCount` is the live `buildSignals` count for Recon, exported so the test asserts the
 * badge tracks the model rather than a hardcoded string. The mounted weapons cost no SP, so
 * Vanguard must also spend its system-point budget on GMS systems (fit-aware fill to spMax) —
 * otherwise the unspent-SP Loadout signal keeps the "complete" exemplar from ever reading DONE.
 */
import { RosterHistory, emptyRoster, computeSpMax, computeSpUsed, type RosterState } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { buildSignals, type BuildSection } from "../src/lib/editor/buildAdvisor";
import { PLAYER_SLOT } from "./harness";

export const RECON_ID = "seed-pilot-recon";
export const VANGUARD_ID = "seed-pilot-vanguard";
export const KESTREL_ID = "seed-pilot-kestrel";

export type ForgeSeed = {
  state: RosterState;
  /** Total `buildSignals` for Recon — one per task line in the terminal (Recon's callsign is set). */
  reconSignalCount: number;
  /** Distinct outstanding sections for Recon, in checklist order — one VIRGIL quip line each. */
  reconSections: BuildSection[];
};

export function seedForgeRoster(): ForgeSeed {
  const compendium = loadCoreCompendium();
  const history = new RosterHistory(emptyRoster(), compendium);
  const actorId = PLAYER_SLOT;
  const apply = (cmd: Parameters<RosterHistory["applyCommand"]>[0]) => {
    const r = history.applyCommand(cmd, actorId);
    if (!r.ok) throw new Error(`seed apply failed: ${cmd.type}: ${r.error}`);
  };

  /** The complete LL0 build; `agi: 0` leaves one mech-skill point unspent. */
  function buildComplete({ pilotId, callsign, idPrefix, agi = 1 }: { pilotId: string; callsign: string; idPrefix: string; agi?: 0 | 1 }): void {
    const VM = `${idPrefix}-mech`;
    const VL = `${idPrefix}-loadout`;
    apply({ type: "create_pilot", actorId, pilotId, callsign, name: "Built One", owner: actorId });
    apply({ type: "create_mech", actorId, pilotId, mechId: VM, loadoutId: VL, name: "Mech 1" });
    // A complete build at LL0 is the RAW *starting shape*, not just budgets at cap: 2 HASE points,
    // and the ranks spread across four distinct skill triggers + three distinct talents at rank I —
    // the reducer rejects a concentrated rank at LL0, and `buildSignals` flags a short distinct-key
    // count even when Σ is at cap.
    // HASE — 2 points (the level-0 budget, RAW p.19)
    apply({ type: "set_mech_skill", actorId, pilotId, skill: "hull", value: 1 });
    if (agi === 1) apply({ type: "set_mech_skill", actorId, pilotId, skill: "agi", value: 1 });
    // Skill triggers — 4 distinct, rank I each
    for (const skillId of ["sk_assault", "sk_charm", "sk_apply_fists_to_faces", "sk_act_unseen_or_unheard"]) {
      apply({ type: "set_skill_trigger", actorId, pilotId, skillId, rank: 1 });
    }
    // Talents — 3 distinct, rank I each
    for (const talentId of ["t_ace", "t_brawler", "t_centimane"]) {
      apply({ type: "set_talent_rank", actorId, pilotId, talentId, rank: 1 });
    }
    // Pilot gear — 2 weapon / 1 armor / 3 gear (the per-category limits)
    for (const gearId of ["pg_archaic_melee", "pg_archaic_ranged", "pg_light_hardsuit", "pg_corrective", "pg_frag_grenades", "pg_patch"]) {
      apply({ type: "add_pilot_gear", actorId, pilotId, gearId });
    }
    // Frame (Everest: Main / Flex / Heavy) + a weapon in every mount (no empty-mount signal)
    apply({ type: "select_frame", actorId, pilotId, mechId: VM, frameId: "mf_standard_pattern_i_everest" });
    apply({ type: "equip_weapon", actorId, pilotId, mechId: VM, loadoutId: VL, mountIdx: 0, slotIdx: 0, weaponId: "mw_assault_rifle" });
    apply({ type: "equip_weapon", actorId, pilotId, mechId: VM, loadoutId: VL, mountIdx: 1, slotIdx: 0, weaponId: "mw_assault_rifle" });
    apply({ type: "equip_weapon", actorId, pilotId, mechId: VM, loadoutId: VL, mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" });
    // Spend SP to budget (spMax = Everest 6 + grit 0 + floor(sys/2) 0 = 6) so no unspent-SP signal.
    // Walk systems largest-SP-first, equipping any GMS one that fits the remaining budget (a
    // license-/AI-locked pick just no-ops via the non-throwing applyCommand, and we try the next).
    const vMech = () => history.state.pilots[pilotId]!.mechs[0]!;
    const vPilot = () => history.state.pilots[pilotId]!;
    const spSystems = compendium
      .list("system")
      .map((s) => ({ id: s.id, sp: (s as { sp?: number }).sp ?? 0 }))
      .filter((s) => s.sp > 0)
      .sort((a, b) => b.sp - a.sp);
    for (const sys of spSystems) {
      const remaining = computeSpMax(vMech(), vPilot(), compendium) - computeSpUsed(vMech(), vPilot(), compendium);
      if (remaining <= 0) break;
      if (sys.sp <= remaining) {
        history.applyCommand({ type: "equip_system", actorId, pilotId, mechId: VM, loadoutId: VL, systemId: sys.id }, actorId);
      }
    }
    if (computeSpUsed(vMech(), vPilot(), compendium) !== computeSpMax(vMech(), vPilot(), compendium)) {
      throw new Error(`seed: ${callsign} SP not fully spent — the complete exemplar would badge a stray unspent-SP todo`);
    }
  }

  // ── Recon — incomplete, frameless ────────────────────────────────────────────────
  apply({ type: "create_pilot", actorId, pilotId: RECON_ID, callsign: "Recon", name: "Ada Vasquez", owner: actorId });
  apply({ type: "create_mech", actorId, pilotId: RECON_ID, mechId: "recon-mech", loadoutId: "recon-loadout", name: "Mech 1" });
  // One rank-I talent: a build that has *started* its talents but holds 1 of the 3 distinct picks
  // LL0 asks for, so FORGE renders the shape task line beside the ordinary "unspent talent ranks"
  // one. Every section stays open, so Recon is still the maximally-incomplete exemplar.
  apply({ type: "set_talent_rank", actorId, pilotId: RECON_ID, talentId: "t_ace", rank: 1 });

  // ── Vanguard — fully built at level 0; Kestrel — the same, one HASE point short ─────
  buildComplete({ pilotId: VANGUARD_ID, callsign: "Vanguard", idPrefix: "vanguard" });
  buildComplete({ pilotId: KESTREL_ID, callsign: "Kestrel", idPrefix: "kestrel", agi: 0 });

  const reconSignals = buildSignals({
    pilot: history.state.pilots[RECON_ID]!,
    computed: undefined,
    compendium,
  });
  const reconSections = [...new Set(reconSignals.map((s) => s.section))];

  return { state: history.state, reconSignalCount: reconSignals.length, reconSections };
}
