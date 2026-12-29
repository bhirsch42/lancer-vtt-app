/**
 * Shared helpers for this pack's entry tests: `loadEntry` reads one entry from the built
 * sidecar, `combatant`/`arena` build fixture encounters, and `resolvedOrThrow`/`toHitStepOf`
 * wrap the scripted-dice `resolve()` pattern. See `packs/core-rulebook/TESTING.md`.
 *
 * **Import discipline:** this file lives IN the pack, so it follows the pack's own rule — the
 * engine only via package names (`@lancer-vtt/*`), never a relative path reaching outside the
 * pack. Reading the pack's OWN files (the sidecar) by relative path is fine.
 *
 * Lives under `entries/_helpers/` so `tsconfig.json`'s `"include": ["entries"]` covers it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry, Resolved } from "@lancer-vtt/rules";
import { parseOverlayEntry, slugifyEntityId } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";

/**
 * Read + schema-gate one entry from this pack's BUILT sidecar by its entry id (`"t_ace:1"`,
 * `"Power Up"`), resolving the filename the same way the exporter names it
 * (`slugifyEntityId`). The one loader an entry test should use: it reads what the pack
 * ships, and the freshness pin keeps the built sidecar equal to the entry sources.
 */
export function loadEntry(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../sidecar/overlay", `${slugifyEntityId(id)}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`entry ${id} failed the schema gate: ${gated.error}`);
  if (gated.data.id !== id) throw new Error(`sidecar file for "${id}" holds entry "${gated.data.id}"`);
  return gated.data;
}

/**
 * Options a fixture combatant may need — a superset of what the worked entry tests
 * hand-rolled independently (some took only `weapons`, some only `statuses`, some
 * `resources`/`hp`; `t_tactician:1`'s entry test had already converged on an opts-bag
 * shape close to this one). Override only what the clause under test cares about.
 */
export type CombatantFixtureOptions = {
  kind?: Combatant["kind"];
  allegiance?: "pc" | "npc";
  hp?: number;
  maxHp?: number;
  heat?: number;
  maxHeat?: number;
  armor?: number;
  evasion?: number;
  edef?: number;
  speed?: number;
  size?: number;
  save?: number;
  attackBonus?: number;
  weapons?: WeaponProfile[];
  statuses?: Combatant["statuses"];
  resources?: Record<string, number>;
  pilotEffectIds?: string[];
  equippedSystems?: Combatant["base"]["equippedSystems"];
  affordances?: Combatant["base"]["affordances"];
  affordanceState?: Combatant["current"]["affordanceState"];
  pos?: Combatant["pos"];
};

/**
 * A fixture combatant with sane GMS-ish defaults (20 HP, 6 heat cap, 8 EVA/E-DEF, +2
 * attack bonus, a mech) — override only the facets the entry under test actually
 * exercises. `hp` defaults to `maxHp` (a full-health fixture) unless overridden.
 */
export function combatant(id: string, opts: CombatantFixtureOptions = {}): Combatant {
  const maxHp = opts.maxHp ?? 20;
  return {
    id,
    kind: opts.kind ?? (opts.allegiance === "npc" ? "npc" : "mech"),
    name: id,
    base: {
      allegiance: opts.allegiance ?? "pc",
      maxHp,
      maxHeat: opts.maxHeat ?? 6,
      armor: opts.armor ?? 0,
      evasion: opts.evasion ?? 8,
      edef: opts.edef ?? 8,
      speed: opts.speed ?? 4,
      size: opts.size ?? 1,
      attackBonus: opts.attackBonus ?? 2,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
      ...(opts.equippedSystems ? { equippedSystems: opts.equippedSystems } : {}),
      ...(opts.affordances ? { affordances: opts.affordances } : {}),
    },
    current: {
      hp: opts.hp ?? maxHp,
      heat: opts.heat ?? 0,
      ...(opts.resources ? { resources: opts.resources } : {}),
      ...(opts.affordanceState ? { affordanceState: opts.affordanceState } : {}),
    },
    statuses: opts.statuses ?? [],
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

/**
 * A Walking Armory pilot's Ammo Case as spawn freezes it: the talent-integrated system (Limited 6)
 * and its pool record (`freezeLimitedSystemPools`), keyed and pooled on the system id. Spread into
 * {@link combatant}'s options; pass `affordanceState: { [id]: { uses } }` for a spent case.
 */
export function ammoCase(id = "ms_walking_armory_1"): Pick<CombatantFixtureOptions, "equippedSystems" | "affordances"> {
  return {
    equippedSystems: [{ id, instanceId: "talentsystem:0", name: "Ammo Case", tags: [{ id: "tg_limited", val: 6 }] }],
    affordances: [{ key: id, source: { kind: "effect", entityId: id }, limited: { max: 6, pool: id } }],
  };
}

/** An empty square-grid encounter with `cs` added in spawn order — the common fixture arena. */
export function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/**
 * Narrow a `resolve()`/`resolveActivate()`/`resolveLifecycleTrigger()`-shaped return to
 * the resolved case or throw — the "this fixture must actually resolve, not stall on a
 * decision/gate" assertion nearly every entry test repeats verbatim.
 */
export function resolvedOrThrow(r: { kind: string }): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r as Resolved;
}

/** Pull the (sole) `to_hit` step off a resolved result — the common accuracy read. */
export function toHitStepOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step in resolved steps");
  return step;
}
