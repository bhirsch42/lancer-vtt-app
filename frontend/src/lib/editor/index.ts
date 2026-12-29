/**
 * The **editor kit** — the non-visual core of pilot/mech editing: the reducer-mirroring
 * **affordances** (`coreBonusAffordance`/`pilotGearAffordance`/`loadoutPickLock`), the shared
 * **query glue** (`compendiumQuery`), the `CompendiumExplorer` picker, the level-up diff
 * (`decoration`), and one visual seam, `ThemeScope`. There is no second editing vocabulary —
 * `RosterCommand` → `applyRoster` is the only mutation path; budgets/SP are read from the same
 * helpers the reducer uses, never re-derived. The live editing UI is the unit sheet's EDIT mode
 * (`routes/home/MechSheetEdit.tsx`, `PilotSheetEdit.tsx`, `decisions/0206`), which composes these.
 */
export { coreBonusAffordance, type CoreBonusRow, type CoreBonusStatus } from "./coreBonusAffordance";
export {
  pilotGearAffordance,
  pilotGearCategoryLabel,
  type PilotGearRow,
  type PilotGearStatus,
  type PilotGearCategoryTally,
} from "./pilotGearAffordance";
export { CompendiumExplorer, type ExplorerEntry } from "./CompendiumExplorer";
export { loadoutPickLock, type LoadoutCandidate } from "./loadoutPickLock";
export { uuid } from "./ids";
export type { LeafDecoration } from "./types";

// The one surviving editor-UI primitive — `ThemeScope`, the manufacturer re-skin seam:
// wrap a subtree, set `--editor-accent`, the descendants recolour with no fork.
export { ThemeScope } from "./ui";
export { decorationFor, snapshotBaseline, type FieldDiff } from "./decoration";

// Thin pure query helpers — the slug/sort/unowned glue every picker and build view shares.
export { licenseSlug, sortByName, filterUnowned } from "./compendiumQuery";
