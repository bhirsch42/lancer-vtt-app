/**
 * **`controlScoreDelta`** — the pure rules computation for Control's (Core p.268) per-round
 * score delta. RAW: at the end of EACH round, a side gains **+1 per Control Zone it controls**
 * (only that side's characters present — {@link controlOf}), plus **+1 bonus if it controls
 * ALL FOUR CZs** simultaneously (generalized here to "all of the sitrep's `kind: "control"`
 * zones," since `seedSitrep` always authors exactly four but a hand-authored sitrep isn't
 * structurally forced to).
 *
 * **This function does NOT mutate anything and is not itself wired to `end_round`** — the
 * domain reducer is rules-free, so this delta is computed HERE (in `@lancer-vtt/rules`) by
 * whoever *issues* `end_round` (the CLI's `end-round` verb reads the pre-end-of-round
 * `EncounterState` and embeds the result on the command), and the reducer applies the
 * embedded numbers verbatim — never calling this function or `controlOf` itself.
 *
 * Only meaningful for `sitrep.type === "control"` — returns `{pc:0, npc:0}` for every other
 * type (incl. unset `sitrep`), so a caller can call this unconditionally ahead of every
 * `end_round` without branching on the sitrep type itself.
 */
import type { EncounterState, Side } from "@lancer-vtt/domain";
import { controlOf } from "./zones";

/**
 * The per-side score delta for the round about to close, computed over the CURRENT
 * (pre-end-of-round) `EncounterState` — i.e. call this before issuing `end_round`, not
 * after. Pure; zero for a non-Control sitrep (incl. unset).
 */
export function controlScoreDelta(state: EncounterState): Record<Side, number> {
  const delta: Record<Side, number> = { pc: 0, npc: 0 };
  const { sitrep } = state;
  if (!sitrep || sitrep.type !== "control") return delta;

  const czs = sitrep.zones.filter((z) => z.kind === "control");
  if (czs.length === 0) return delta;

  const controlledBy: Partial<Record<Side, number>> = {};
  for (const zone of czs) {
    const side = controlOf(state, zone);
    if (side === "contested" || side === null) continue;
    delta[side] += 1;
    controlledBy[side] = (controlledBy[side] ?? 0) + 1;
  }
  for (const side of ["pc", "npc"] as const) {
    if (controlledBy[side] === czs.length) delta[side] += 1;
  }
  return delta;
}
