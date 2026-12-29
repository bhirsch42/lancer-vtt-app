/**
 * Flow — **LL0 deployables are reachable AND fireable in the browser.**
 *
 * The load-bearing setup: the deployables' authored overlay bodies (Jericho deploy, Smoke/HEX
 * `for_each origin:site`, turret) live only in the pack sidecar
 * (`packs/core-rulebook/sidecar/overlay/*.json`). The browser derives a granted row's `resolvable`
 * from ITS OWN overlay (`CombatWindows.tsx`), so without the sidecar loaded client-side it falls
 * back to the bare `SEED_OVERLAY` (no deployables) and every deploy/throw row renders as the
 * advisory "GM adjudicates" static row, never a fire button. `useCompendium`/`CompendiumProvider`
 * fetch every world sidecar over `GET /api/world/sidecars` and merge it through the SAME
 * `parseSidecar`/`loadSidecarChain`/`mergeOverlays` pipeline the server runs at boot; this flow
 * seeds the REAL `packs/core-rulebook` sidecar into its world (via `bootStack`'s `sidecars` fixture,
 * backed by `mountWorldSidecars` — the same route production serves) so server AND browser both
 * learn the real bodies. It then proves the whole vertical:
 *
 *   - **Jericho flagship** — the deploy row surfaces live on the caster's command menu (Use
 *     Equipment; not greyed, as the advisory "GM adjudicates" row is) → click it to ARM the directed
 *     multi-pick placement → a legal-cell wash paints and targeting mode's panel counts down
 *     2 → 1 → gone as you click each section's cell in turn → two adjacent hard-cover
 *     sections deploy and render on the board at exactly the cells clicked → one of them sits on
 *     the line between an attacker and a distant mark and BLOCKS line of sight → attack that
 *     section through the normal Skirmish attack path until destroyed → it stops blocking line of
 *     sight (LoS restored live). The Skirmish is the attacker's command menu's (Attack → Skirmish →
 *     the weapon arms it; a click on the section fires). A deployed Jericho section is an LoS/occupancy *block*, not a
 *     to-hit *cover degree*: the engine's center-to-center visibility model renders a solid Size-1
 *     object as a full block, never a non-blocking intermediate cell
 *     (`packages/rules/src/encounter/deployedCoverFlagship.test.ts`). So this flow asserts the LoS
 *     block/restore, never a `cover: "soft"/"hard"` to-hit term for the wall.
 *   - **Smoke throw-to-cell** — the Smoke Grenade row classifies `targeting: "cell"` and arms the
 *     `activate_cell` aim mode; clicking a bare board cell fires `fireGranted`'s cell branch →
 *     `onCommitCell` → `buildActivateIntent({ site })`, laying the Blast blanket as a live,
 *     standing `AreaEffect` record on `state.areaEffects` — the in-blast target has soft cover
 *     because it occupies the cloud's cells, a live positional query, never a stamped status.
 *   - **Turret Drones deploy gate** — a real Everest carrying `ms_turret_drones` (GMS, `tg_limited`
 *     val 3) has its deploy row render live on the command menu off the minted composite action
 *     `ms_turret_drones:0`, and arming it drives the SAME generic 1-pick `activate_sites` gesture
 *     the HEX/Smoke Mine legs above prove structurally (this leg does not re-derive the legal-cell
 *     wash). A click lands a real turret on the board at server-authoritative state, its token
 *     mounting on the PIXI canvas. The extra witness this leg carries: the engine's own
 *     `affordanceState["ms_turret_drones"].uses` ledger (the pooled Limited-charge cap) reads 1 consumed
 *     afterward — a row that renders fireable but silently no-ops, gated on a resource key nothing
 *     ever writes, is exactly what this catches.
 *
 * Every row here is driven from the unit's docked token command menu (`token-command-menu`
 * Phase 4 retired the mech sheet's action grid, `pilot-command-menu` Phase 3 the pilot's); the
 * pilot's Thermite Charge sits under its menu's Gear group. Each caster is pre-ACTIVATED in the seed (`activate_unit`) so a live budget is not the
 * blocker, and the active unit's menu shows unasked (turn line YOUR TURN); a caster ends its turn
 * from the menu's END TURN. The Jericho attacker's turn starts from its Skirmish mid-flow (the
 * caster ends its own turn first — both
 * sit on the `pc` side, so the turn hands off cleanly with no NPC side to contend with). Jericho's
 * attack is driven with scripted dice (`diceFor`), never a real-dice hit/miss assertion: a single
 * guaranteed Heavy-melee one-shot kill, with the attacker pre-positioned adjacent to where the
 * deploy deterministically lands. Skirmish is a once-per-turn RAW action in this engine
 * (`canUseAction`'s default allowance), so the flow never attempts a second shot.
 *
 * WIDE (2400px) viewport: the command menu docks at the canvas's top-left (and the pilot leg's sheet
 * opens there), and this flow clicks canvas cells and tokens, so the centred board has to clear it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  hasStatus,
  squareCell,
  worldFor,
  type AreaEffect,
  type Cell,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { checkSearchLoS, randomDiceSource, scriptedDiceSource, spawnMine, spawnObject } from "@lancer-vtt/rules";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor as waitForHarness, readCoreRulebookSidecar } from "./harness";
import { deployMech, deployPilot } from "../src/lib/encounter/deploy";
import type { Locator, Page } from "playwright-core";
import { clickMenuRow, endTurn, firePanel, gotoStage, loginAsGm, menuAction, menuCard, openCommandMenu, openUnitSheet, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const JERICHO_ENC = "deployables-jericho";
const SMOKE_ENC = "deployables-smoke";
const SMOKE_DEPLETED_ENC = "deployables-smoke-depleted";
const SMOKE_ALLY_ENC = "deployables-smoke-ally";
const SMOKE_PREVIEW_ENC = "deployables-smoke-preview";
const JERICHO_SHOT = `${shotDir()}/deployables-jericho-deployed.png`;
const SMOKE_SHOT = `${shotDir()}/deployables-smoke-armed.png`;
const SMOKE_PREVIEW_SHOT = `${shotDir()}/deployables-smoke-preview-hover.png`;

// The boundary-exact preview-parity fixture geometry. The throw SITE sits 4 spaces from the caster (within Range 5); the three placed combatants sit at
// Chebyshev distances 2 (the Blast 2 boundary, included), 3 (just past it, excluded), and 1 (deep
// inside, but walled off from the site by a `blocksSight` EDGE — the LoS-parity case, item 4 below).
const SMOKE_PREVIEW_SITE = { x: 7, y: 3 };
const SMOKE_PREVIEW_INSIDE_EDGE = { x: 9, y: 3 };
const SMOKE_PREVIEW_OUTSIDE = { x: 10, y: 3 };
const SMOKE_PREVIEW_SHELTERED = { x: 7, y: 2 };

const EVEREST = "mf_standard_pattern_i_everest";
const JERICHO_SYS = "ms_pattern_a_jericho_deployable_cover";
const SMOKE_SYS = "ms_pattern_a_smoke_charges";
/** The composite granted-action id `freezeActionIds` mints for Smoke Charges' one throw action (`<itemId>:<actionIndex>`, index 0 — `smoke-charges-limited.test.ts`'s same id). */
const SMOKE_ACTION_ID = `${SMOKE_SYS}:0`;
/**
 * The `current.affordanceState` slot Smoke Charges' scene charges actually drain. **Not
 * {@link SMOKE_ACTION_ID}**: the Limited pool is sourced from the ITEM-level `tg_limited` tag, so
 * `freezeActionCaps` stamps `pool: itemId` on it and both the spend (`spend_action_use`) and the
 * bar's `usedUp` read key on `limited.pool ?? affordance.key` — the bare item id
 * ([[charge pool]], `decisions/0123`; `decisions/0176` moved the substrate off the deleted
 * `scene_use:` `current.resources` prefix onto `affordanceState`).
 */
const SMOKE_LEDGER_KEY = SMOKE_SYS;
const MELEE_WEAPON = "mw_heavy_melee_weapon";

const JERICHO_CASTER = "Jericho Bearer";
const JERICHO_ATTACKER = "Breach Gunner";
const JERICHO_MARK = "Distant Mark";
const SMOKE_CASTER = "Smoke Bearer";
const SMOKE_TARGET_NAME = "Covered Target";
const SMOKE_ALLY_NAME = "Standing Ally";

// The HEX Explosive Mine's browser proof. Two SEPARATE
// encounters (mirroring Smoke's own encounter-per-concern split above): one for the deploy
// gesture (arm → mine-adjacency wash → click → spawn), one isolated for the negative "grenade
// deploys no mine" proof, so neither flow's board state can bleed into the other's assertions.
const HEX_ENC = "deployables-hex-mine";
const HEX_GRENADE_ENC = "deployables-hex-grenade-no-mine";
const HEX_MINE_SHOT = `${shotDir()}/deployables-hex-mine-deployed.png`;
const HEX_SYS = "ms_pattern_b_hex_charges";
const HEX_CASTER = "HEX Bearer";
const HEX_BYSTANDER_NAME = "Blast Bystander";

// The Smoke Mine's browser proof (the e2e half; the CLI half,
// `cli/proofs/smoke-mine.test.ts`, already owns the ally-vs-enemy trigger discrimination, the area's
// `source`, and dispersal timing end-to-end over a real server — this flow does NOT re-prove those).
const SMOKE_MINE_ENC = "deployables-smoke-mine";
const SMOKE_MINE_SHOT = `${shotDir()}/deployables-smoke-mine-deployed.png`;

// The pilot-gear Thermite Charge browser leg: unlike every mine above (a SYSTEM-granted row on an
// NPC/mech caster), this one is a PILOT-GEAR granted row on a real on-foot pilot
// (`deployPilot`/`spawnPilot` — the gear vector lives on pilots, so a mech carries no gear rows of
// its own). It covers both the deploy gesture (structurally identical to the HEX/Smoke legs above)
// AND the DETONATE control on the mine's own inspector (`MineDetonateControl`, `CombatWindows.tsx`).
// `saveAxis: "engineering"` is authored on this mine (unlike the AP-flat HEX/Smoke Charges), so
// detonation draws ONE d20 per CHARACTER inside its `burstRadius: 1` — see the `diceFor` comment
// below for why that is TWO draws here, not one (this fixture's Burst-1 mine catches its own
// deployer, a real, table-visible consequence of mine blasts having no same-side exemption).
const THERMITE_ENC = "deployables-thermite-detonate";
const THERMITE_SHOT = `${shotDir()}/deployables-thermite-detonated.png`;
const THERMITE_ID = "pg_thermite_charge";
const THERMITE_PILOT_NAME = "Warbler";
const THERMITE_TARGET_NAME = "Blast Target";
const THERMITE_PILOT_POS = { x: 4, y: 4 };
const THERMITE_MINE_CELL = { x: 5, y: 4 }; // adjacent to the pilot (range 1) — the cell this leg clicks
const THERMITE_TARGET_POS = { x: 6, y: 4 }; // Chebyshev distance 1 from THERMITE_MINE_CELL — inside the mine's burstRadius 1

// The Turret Drones browser leg. A SEPARATE
// encounter (mirroring the rest of this file's one-encounter-per-concern split) with a single
// pre-ACTIVATED carrier and nothing else on the board, so the 1-pick placement's legal-cell
// wash is every one of the caster's 8 ring neighbours by construction — this leg deliberately
// does not re-derive that wash (already independently proven by the HEX/Smoke Mine legs above).
const TURRET_ENC = "deployables-turret-drones";
const TURRET_SHOT = `${shotDir()}/deployables-turret-deployed.png`;
const TURRET_SYS = "ms_turret_drones";
const TURRET_CASTER = "Turret Bearer";
const TURRET_CASTER_POS = { x: 5, y: 5 };

// The Hive Drone browser leg (`ll1-drones` 2.1/2.3): a drone deploys anywhere free within the
// carrier's Sensors and line of sight, not just adjacent. The carrier sits at (3,5) with a
// sight-blocking wall at x=1 (rows 4..6), so (0,5) is in range but out of sight, (13,5) is the
// Sensors-10 edge, and (14,5) is one past it.
const HIVE_ENC = "deployables-hive-drone";
const HIVE_SHOT = `${shotDir()}/deployables-hive-deployed.png`;
const HIVE_SYS = "ms_hive_drone";
const HIVE_CASTER = "Hive Bearer";
const HIVE_CASTER_POS = { x: 3, y: 5 };

const CELL = 40;

type Mount = { type: string; slots: { weaponId: string }[] };

/** A level-2 Everest pilot; `systems`/`mounts` freeze the deploy-granting system / weapon onto the mech base (`spawnMech`). */
function everestPilot(args: { id: string; mechName: string; systems: string[]; mounts?: Mount[] }): PilotData {
  const { id, mechName, systems, mounts = [] } = args;
  return {
    id,
    callsign: id.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts, systems }] }],
    owner: "gm",
  };
}

/** Deploy one Everest at `pos`, force it onto that cell (setup placement), optionally ACTIVATE it (live Quick budget). */
function deployAt(
  s: EncounterState,
  compendium: ReturnType<typeof loadCoreCompendium>,
  args: { id: string; name: string; pos: { x: number; y: number }; systems?: string[]; mounts?: Mount[]; activate?: boolean },
): EncounterState {
  const d = deployMech({
    actorId: "gm",
    pilot: everestPilot({ id: args.id, mechName: args.name, systems: args.systems ?? [], mounts: args.mounts }),
    mechIdx: 0,
    compendium,
    combatantId: args.id,
  });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: args.id, to: { grid: "square", x: args.pos.x, y: args.pos.y } })).state;
  if (args.activate) next = unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: args.id })).state;
  return next;
}

/**
 * A 14×10 square encounter with a pre-ACTIVATED Jericho-bearer at (5,5), an un-activated
 * Heavy-melee attacker at (7,5) — pre-positioned ADJACENT to where this flow will CLICK the
 * deploy (the SAME geometry `deployedCoverFlagship.test.ts`'s hermetic engine proof establishes:
 * caster(5,5) → sections picked at (6,5)/(6,6); (7,5) is distance 2 from the caster, so it never
 * enters the legal-cell wash (`legalDirectedDeployCells` only offers cells adjacent to the
 * caster), but IS adjacent to (6,5) for a Threat-1 melee hit the instant the section exists) —
 * and an un-activated bare "mark" at (3,5), a fixed, never-moved LoS observer. The section at
 * (6,5) sits on the y=5 row between the attacker and the mark and is the one that blocks/unblocks
 * line of sight.
 */
function jerichoEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(JERICHO_ENC, "Jericho Deploy", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: JERICHO_CASTER, pos: { x: 5, y: 5 }, systems: [JERICHO_SYS], activate: true });
  s = deployAt(s, compendium, { id: "attacker", name: JERICHO_ATTACKER, pos: { x: 7, y: 5 }, mounts: [{ type: "Heavy", slots: [{ weaponId: MELEE_WEAPON }] }] });
  s = deployAt(s, compendium, { id: "mark", name: JERICHO_MARK, pos: { x: 3, y: 5 } });
  return s;
}

// ── Hand-derived directed-deploy legal-cell sets ─────────────────────────────────────────────
//
// RAW (`ms_pattern_a_jericho_deployable_cover`): "Deploy two sections of Size 1 hard cover in
// free spaces adjacent to you and to each other." Written fresh from that rule here in the TEST
// — NOT by calling `legalDirectedDeployCells`/`world.neighbors`/any rules-package helper.
// Comparing this to the board's `getDirectedDeployWashKeys()` read is therefore a genuine
// independent check, not the tautological-proof trap (a value test whose expected side is the
// same shortcut it's testing is a false green — the same discipline {@link expectedBlastDiskKeys}
// above follows for the Blast disk).
//
// `2d-square` is 8-way Chebyshev (`packages/space/src/square.ts` — "a diagonal step and an
// orthogonal step both cost 1"), so "adjacent" is any of the 8 `dx`/`dy` combinations in
// `{-1,0,1}` excluding `(0,0)` — a plain nested loop, no production geometry helper.
const JERICHO_CASTER_POS = { x: 5, y: 5 };
// The only occupied cells in `jerichoEncounter()` — none of them sit in the caster's ring (all
// distance 2 from the caster), so they never actually exclude a candidate here; kept explicit
// rather than assumed, since "free" is one of RAW's three named constraints.
const JERICHO_OCCUPIED = new Set(["7,5", "3,5", "5,5"]);

/** The 8 Chebyshev neighbours of `c` — a plain nested `dx`/`dy` loop, not `world.neighbors`. */
function ring8(c: { x: number; y: number }): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      out.push({ x: c.x + dx, y: c.y + dy });
    }
  }
  return out;
}

const cellKey = (c: { x: number; y: number }): string => `${c.x},${c.y}`;
const isJerichoFree = (c: { x: number; y: number }): boolean => !JERICHO_OCCUPIED.has(cellKey(c));

/**
 * Legal **pick-1** cells: adjacent to the caster, free, AND — the lookahead — leaving at
 * least one legal pick-2 (a cell adjacent to BOTH the caster and this candidate). Skipping the
 * lookahead half would silently pass against a wash that strands the player in a dead end; RAW's
 * own two-part constraint ("adjacent to you and to each other") is what makes a pick-1 candidate
 * without ANY valid pick-2 a cell the player could never legally complete the deploy from.
 */
function expectedJerichoPick1(): string[] {
  const casterRing = ring8(JERICHO_CASTER_POS).filter(isJerichoFree);
  const ringKeys = new Set(casterRing.map(cellKey));
  return casterRing
    .filter((c1) => ring8(c1).some((c2) => ringKeys.has(cellKey(c2)) && cellKey(c2) !== cellKey(c1) && isJerichoFree(c2)))
    .map(cellKey)
    .sort();
}

/**
 * Legal **pick-2** cells once `first` has landed: adjacent to BOTH the caster and `first`, free,
 * excluding `first` itself. No lookahead — this is the last pick.
 */
function expectedJerichoPick2(first: { x: number; y: number }): string[] {
  const casterRing = ring8(JERICHO_CASTER_POS).filter(isJerichoFree);
  const ringKeys = new Set(casterRing.map(cellKey));
  return ring8(first)
    .filter((c) => ringKeys.has(cellKey(c)) && cellKey(c) !== cellKey(first) && isJerichoFree(c))
    .map(cellKey)
    .sort();
}

// ── HEX Explosive Mine fixtures ───────────────────────────────────────────────────────────────

const HEX_CASTER_POS = { x: 5, y: 5 };
const HEX_SEED_MINE_POS = { x: 7, y: 5 };
// The only occupied cells in `hexMineEncounter()` — the caster's own cell (never a ring
// candidate anyway, `ring8` excludes the center) and the seed mine's cell (excluded by BOTH the
// generic free-cell rule AND, redundantly, the mine-adjacency wall — kept explicit rather than
// assumed, same discipline `JERICHO_OCCUPIED` follows above).
const HEX_OCCUPIED = new Set(["7,5", "5,5"]);
const isHexFree = (c: { x: number; y: number }): boolean => !HEX_OCCUPIED.has(cellKey(c));

/**
 * Hand-derived legal cells for the HEX mine's 1-pick placement: adjacent to the caster (`ring8`,
 * the SAME generic directed-deploy ring Jericho's wash uses), free, AND — the mine-only addition
 * Jericho's wash has no reason to implement — NOT within Chebyshev distance 1 of the seed mine at (7,5)
 * (RAW MINE tag, Core p.106: "not adjacent to any other mines"). Written fresh from RAW + this
 * fixture's own geometry here in the TEST — NOT by calling `legalDirectedDeployCells`/
 * `checkMineAdjacency`/`ring8` filtered through any rules-package helper — the same non-tautology
 * discipline {@link expectedJerichoPick1} above documents. Of the caster's 8-cell ring, exactly 3
 * ((6,4)/(6,5)/(6,6)) sit within distance 1 of the seed mine and are excluded; the other 5 survive.
 */
function expectedHexMineWash(): string[] {
  return ring8(HEX_CASTER_POS)
    .filter(isHexFree)
    .filter((c) => Math.max(Math.abs(c.x - HEX_SEED_MINE_POS.x), Math.abs(c.y - HEX_SEED_MINE_POS.y)) > 1)
    .map(cellKey)
    .sort();
}

/**
 * Seed an EXISTING mine directly onto the board via `spawnMine` — the SAME production adapter
 * `deploy_mine`'s own handler calls — rather than driving it through a real activation. This is
 * a GM-authored "mine already on the table" fixture, not the mine this flow's own deploy gesture
 * places; `add_combatant` (not `request_activate`) is the setup-time placement primitive every other
 * fixture in this file uses (`deployAt`'s own `place_token`, `smokePreviewEncounter`'s `set_edge`).
 */
function seedMine(state: EncounterState, args: { id: string; pos: { x: number; y: number } }): EncounterState {
  const built = unwrap(
    spawnMine({ combatantId: args.id, name: "Seed Mine", burstRadius: 1, damage: 3, damageType: "explosive" }),
  );
  return unwrap(
    applyEncounter(state, {
      type: "add_combatant",
      actorId: "gm",
      combatant: { ...built, pos: squareCell(args.pos.x, args.pos.y) },
    }),
  ).state;
}

/**
 * A 14×10 square encounter with a pre-ACTIVATED HEX-bearer at (5,5) and an already-deployed "seed"
 * mine at (7,5) — Chebyshev distance 2 from the caster, so never itself a ring candidate, but close
 * enough that its mine-adjacency wall excludes 3 of the caster's 8 ring cells that would
 * otherwise be free-and-adjacent (see {@link expectedHexMineWash}). This is the fixture the wash
 * assertion needs: a wash provably
 * NARROWER than Jericho's plain adjacent-and-free ring for the identical caster position, purely
 * because of the seed mine's presence — the one thing Jericho's own wash has no reason to check.
 */
function hexMineEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(HEX_ENC, "HEX Mine Deploy", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: HEX_CASTER, pos: HEX_CASTER_POS, systems: [HEX_SYS], activate: true });
  s = seedMine(s, { id: "seedMine", pos: HEX_SEED_MINE_POS });
  return s;
}

/**
 * A SEPARATE 14×10 square encounter — a pre-ACTIVATED HEX-bearer at (3,3) and a bystander at (5,3),
 * well within the grenade's Range 5 / Blast 1 — isolated from {@link hexMineEncounter} so firing the
 * grenade row here can never be confused with the mine-deploy flow's own board state. The bystander
 * is a real pilot/mech (not a hand-built `Combatant`), so its engine-computed save bonus isn't
 * something this fixture can pin directly; `beforeAll`'s `diceFor` scripts this encounter's dice so
 * the for_each's `force_save` lands deterministically (both branches deal damage — full on fail,
 * half on pass — so either is fine; scripting just removes the small chance a low-rolled half rounds
 * to a delta the positive witness below couldn't distinguish from "nothing happened").
 */
function hexGrenadeEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(HEX_GRENADE_ENC, "HEX Grenade — No Mine", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: HEX_CASTER, pos: { x: 3, y: 3 }, systems: [HEX_SYS], activate: true });
  s = deployAt(s, compendium, { id: "bystander", name: HEX_BYSTANDER_NAME, pos: { x: 5, y: 3 } });
  return s;
}

// ── Smoke Mine fixture (the e2e half) ─────────────────────────────────────────────────────────

const SMOKE_MINE_CASTER_POS = { x: 5, y: 5 };
/** Where this flow CLICKS to deploy — one of the caster's 8 ring cells (1-pick placement). */
const SMOKE_MINE_DEPLOY_CELL = { x: 6, y: 5 };
/** The ally's start/destination — far enough from the deploy cell to start NOT adjacent (Chebyshev
 * distance 3 from {@link SMOKE_MINE_DEPLOY_CELL}) and well within an Everest's speed-4 move budget of
 * a cell that IS newly adjacent to it (distance 2 to {@link SMOKE_MINE_DEPLOY_CELL}, so this is a
 * genuine adjacency TRANSITION, not an already-adjacent no-op). */
const SMOKE_MINE_ALLY_START = { x: 9, y: 5 };
const SMOKE_MINE_ALLY_DEST = { x: 7, y: 5 };
const SMOKE_MINE_ALLY_NAME = "Smoke Ally";
// The only occupied cell that could ever matter to the caster's ring — the ally starts at Chebyshev
// distance 4, well outside it, so this is here for the same explicit-not-assumed discipline
// `JERICHO_OCCUPIED`/`HEX_OCCUPIED` document, not because it changes the answer.
const SMOKE_MINE_OCCUPIED = new Set(["5,5"]);
const isSmokeMineFree = (c: { x: number; y: number }): boolean => !SMOKE_MINE_OCCUPIED.has(cellKey(c));

/**
 * Hand-derived legal cells for the Smoke Mine's 1-pick placement: adjacent to the caster (`ring8`,
 * the SAME generic directed-deploy ring Jericho's/HEX's wash use) and free. NO seed mine sits in this
 * fixture — the mine-adjacency wall is already proven generically by {@link expectedHexMineWash}
 * (the SAME engine mechanism, not content-specific to which system authored the `deploy_mine` clause),
 * so re-seeding one here would re-prove a generic mechanism rather than anything about the Smoke
 * Mine's OWN content. Written fresh from RAW + this fixture's own
 * geometry here in the TEST — not by calling any rules-package helper (the same non-tautology
 * discipline {@link expectedJerichoPick1}/{@link expectedHexMineWash} document).
 */
function expectedSmokeMineWash(): string[] {
  return ring8(SMOKE_MINE_CASTER_POS)
    .filter(isSmokeMineFree)
    .map(cellKey)
    .sort();
}

/**
 * A 14×10 square encounter with a pre-ACTIVATED Smoke-bearer at (5,5) and an UN-activated ally at
 * (9,5) — the ONLY other combatant, and deliberately pc-side with no hostile anywhere on the board.
 * That absence is load-bearing: the Smoke Mine's own CLI proof (`cli/proofs/smoke-mine.test.ts`) hit a
 * real trap where BOTH the enemy's and the ally's detonating moves landed inside an opposing side's
 * Overwatch threat range and silently parked behind an unanswered `move_checkpoint:overwatch:*`
 * decision. This fixture sidesteps that trap BY CONSTRUCTION — with
 * no hostile combatant at all, no Overwatch offer can ever be raised — rather than by answering a
 * prompt, since the browser tier's job here is the deploy gesture + area render, not re-proving the
 * ally-vs-enemy trigger discrimination `smoke-mine.test.ts` already owns end-to-end over a real server.
 */
function smokeMineEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(SMOKE_MINE_ENC, "Smoke Mine Deploy", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: SMOKE_CASTER, pos: SMOKE_MINE_CASTER_POS, systems: [SMOKE_SYS], activate: true });
  s = deployAt(s, compendium, { id: "ally", name: SMOKE_MINE_ALLY_NAME, pos: SMOKE_MINE_ALLY_START });
  return s;
}

/** A 14×10 square encounter with a pre-ACTIVATED Smoke-bearer at (3,3) and a plain target at (7,3). */
function smokeEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(SMOKE_ENC, "Smoke Throw", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: SMOKE_CASTER, pos: { x: 3, y: 3 }, systems: [SMOKE_SYS], activate: true });
  s = deployAt(s, compendium, { id: "target", name: SMOKE_TARGET_NAME, pos: { x: 7, y: 3 } });
  return s;
}

/**
 * The SAME layout as {@link smokeEncounter}, but the caster's `current.resources` is seeded with
 * all 3 of Smoke Charges' `Limited 3` scene-use charges already spent — proving the bar's `usedUp`
 * affordance reflects the SCENE wall, not only the per-turn one. The caster's `activate: true`
 * freezes a brand-new, per-turn `actionUses` ledger for this seed (empty — it's a fresh turn), so
 * `usedUp` reading `false` here would be the affordance gap: the server would hard-reject a 4th throw (`checkActionAvailable`'s `"scene"`
 * grain, `economy.ts`), and the bar must show that BEFORE the click, not after a rejected round-trip.
 * Seeded directly on `current.affordanceState` at the POOLED ledger key ({@link SMOKE_LEDGER_KEY},
 * the bare item id — see its doc) rather than driving 3 real throws — a real drain needs a fresh
 * target per throw across 3 separate turns (`add_status` idempotency / the once-per-turn wall, both
 * already proven at the CLI tier by `smoke-charges-limited.test.ts`); this flow's job is only the browser
 * render, so it starts from the already-exhausted state.
 */
function smokeDepletedEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(SMOKE_DEPLETED_ENC, "Smoke Depleted", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: SMOKE_CASTER, pos: { x: 3, y: 3 }, systems: [SMOKE_SYS], activate: true });
  s = deployAt(s, compendium, { id: "target", name: SMOKE_TARGET_NAME, pos: { x: 7, y: 3 } });
  const caster = s.combatants["caster"];
  if (!caster) throw new Error("smokeDepletedEncounter: caster missing after deployAt");
  return {
    ...s,
    combatants: {
      ...s.combatants,
      caster: {
        ...caster,
        current: {
          ...caster.current,
          affordanceState: { ...caster.current.affordanceState, [SMOKE_LEDGER_KEY]: { uses: 3 } },
        },
      },
    },
  };
}

/**
 * A 14×10 square encounter with a pre-ACTIVATED Smoke-bearer at (3,3) and an ALLY standing at (5,3)
 * — well within the throw's Range 5 (Chebyshev distance 2) — with NO other combatant near enough for
 * a bare-cell click to catch it (`smokeEncounter()`'s (7,3) target is 4 away from any cell adjacent
 * to (5,3), outside the Blast's r=2 disk). Isolated from `smokeEncounter()` so the ONLY way this
 * flow's ally can gain soft cover is the site landing on ITS OWN cell — a bare-cell click elsewhere
 * could not incidentally catch it the way `smokeEncounter()`'s target/site pair does. This is the
 * dedicated regression fixture for the rule that clicking a cell a unit occupies must commit the
 * throw there, not silently select the unit.
 */
function smokeAllyEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(SMOKE_ALLY_ENC, "Smoke Throw — Ally Cell", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: SMOKE_CASTER, pos: { x: 3, y: 3 }, systems: [SMOKE_SYS], activate: true });
  s = deployAt(s, compendium, { id: "ally", name: SMOKE_ALLY_NAME, pos: { x: 5, y: 3 } });
  return s;
}

/**
 * A 16×8 square encounter with a pre-ACTIVATED Smoke-bearer at (3,3) and three combatants placed
 * around the fixed throw SITE `SMOKE_PREVIEW_SITE` (7,3) — 4 spaces from the caster, within the
 * throw's Range 5:
 *   - `insideEdge` at `SMOKE_PREVIEW_INSIDE_EDGE` (9,3) — Chebyshev distance **2** from the site,
 *     exactly the Blast 2 boundary (RAW "Blast N" = radius N spaces, inclusive).
 *   - `outsideJust` at `SMOKE_PREVIEW_OUTSIDE` (10,3) — distance **3**, one cell past the boundary.
 *   - `sheltered` at `SMOKE_PREVIEW_SHELTERED` (7,2) — distance 1 (deep inside the blast), but a
 *     `blocksSight` EDGE wall sits directly between it and the site. This is the dedicated fixture
 *     for the LoS-parity case: the site-based `for_each` Smoke/HEX resolve through applies NO LoS filter
 *     (`resolveActivate`'s own "Range and LoS are not gated here" comment,
 *     `packages/rules/src/encounter/resolve/activate.ts`), so `sheltered` must still sit inside the cloud — the
 *     preview's LoS-exclusion markers (`attackLosExcluded`) must NOT claim it's spared.
 * A dedicated fixture (not reused from `smokeEncounter`/`smokeAllyEncounter`) so the boundary math is
 * exact and uncontaminated by another test's site/target geometry.
 */
function smokePreviewEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(SMOKE_PREVIEW_ENC, "Smoke Throw — Preview Parity", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 8 })).state;
  s = deployAt(s, compendium, { id: "caster", name: SMOKE_CASTER, pos: { x: 3, y: 3 }, systems: [SMOKE_SYS], activate: true });
  s = deployAt(s, compendium, { id: "insideEdge", name: "Inside Edge", pos: SMOKE_PREVIEW_INSIDE_EDGE });
  s = deployAt(s, compendium, { id: "outsideJust", name: "Outside Just", pos: SMOKE_PREVIEW_OUTSIDE });
  s = deployAt(s, compendium, { id: "sheltered", name: "Sheltered Ally", pos: SMOKE_PREVIEW_SHELTERED });
  s = unwrap(
    applyEncounter(s, {
      type: "set_edge",
      actorId: "gm",
      a: squareCell(SMOKE_PREVIEW_SITE.x, SMOKE_PREVIEW_SITE.y),
      b: squareCell(SMOKE_PREVIEW_SHELTERED.x, SMOKE_PREVIEW_SHELTERED.y),
      edge: { blocksSight: true },
    }),
  ).state;
  return s;
}

/**
 * A 14×10 square encounter with a SINGLE pre-ACTIVATED Everest carrying `ms_turret_drones` at
 * (5,5). No other combatant, so every one of the caster's 8 ring neighbours is a legal 1-pick
 * placement cell by construction — the mine-adjacency wall and the multi-pick lookahead have
 * nothing to narrow it, and that generic mechanism is already independently proven by
 * {@link hexMineEncounter}/{@link smokeMineEncounter} above.
 */
function turretEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(TURRET_ENC, "Turret Drones Deploy", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  s = deployAt(s, compendium, { id: "caster", name: TURRET_CASTER, pos: TURRET_CASTER_POS, systems: [TURRET_SYS], activate: true });
  return s;
}

/** A 20×12 square encounter: a pre-ACTIVATED Everest carrying `ms_hive_drone` at (3,5) and a sight-blocking wall at x=1, rows 4..6. */
function hiveEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(HIVE_ENC, "Hive Drone Deploy", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 12 })).state;
  s = deployAt(s, compendium, { id: "caster", name: HIVE_CASTER, pos: HIVE_CASTER_POS, systems: [HIVE_SYS], activate: true });
  for (const y of [4, 5, 6]) {
    const wall = unwrap(spawnObject({ combatantId: `wall${y}`, name: "Wall", size: 1, objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" } }));
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...wall, pos: squareCell(1, y) } })).state;
  }
  return s;
}

/**
 * A real, level-2, on-foot PILOT carrying `pg_thermite_charge` — `spawnMech` freezes NO
 * pilot-gear row onto a mech's own bar (`pilotGearVectorMove.test.ts`), so this is a SEPARATE
 * combatant, never a mech's own action bar, the same shape `ace-flight-reachability.e2e.ts`'s
 * `grenadierPilot` and `bondmate-designation-hud.e2e.ts` use for `pg_frag_grenades`.
 * Level 2 ⇒ grit `ceil(2/2)=1` ⇒ `saveTarget: 10 + 1 = 11` (RAW p.74), which is the value the
 * authored clause's `saveDc` (`ctx.defaultSaveDc`) reads.
 */
function thermitePilot(id: string): PilotData {
  return {
    id,
    callsign: THERMITE_PILOT_NAME,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [THERMITE_ID],
    printedMechs: {},
    mechs: [],
    owner: "gm",
  };
}

/** Deploy the real Thermite pilot (`spawnPilot` via the frontend's own `deployPilot`), force it onto `pos`, and ACTIVATE it (live Quick budget — needed twice this turn: once to deploy, once to detonate). */
function deployThermitePilot(s: EncounterState, compendium: ReturnType<typeof loadCoreCompendium>, args: { id: string; pos: { x: number; y: number } }): EncounterState {
  const { id, pos } = args;
  const d = deployPilot({ actorId: "gm", pilot: thermitePilot(id), compendium, combatantId: id });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: id, to: { grid: "square", x: pos.x, y: pos.y } })).state;
  next = unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: id })).state;
  return next;
}

/** A hand-built, un-activated bystander mech — the burst target. No gear/weapons of its own; it exists only to take (and show) the detonation's damage. */
function thermiteTarget(id: string, pos: { x: number; y: number }): Combatant {
  return {
    id,
    kind: "mech",
    name: THERMITE_TARGET_NAME,
    pos: squareCell(pos.x, pos.y),
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, weapons: [], allegiance: "npc" },
    current: { hp: 10 },
    statuses: [],
  };
}

/**
 * A 12×10 square encounter: a pre-ACTIVATED Warbler (real on-foot pilot, `pg_thermite_charge`)
 * at (4,4), and an un-activated bystander mech at (6,4) — Chebyshev distance 1 from the mine's
 * intended deploy cell (5,4, adjacent to Warbler), inside its authored `burstRadius: 1`. No other
 * combatant occupies the board, so (5,4) is legal by construction (the same "no other mine to
 * exclude" convention {@link turretEncounter} documents) — this leg deliberately does not
 * re-derive the wash (already independently proven by the HEX/Smoke Mine/Turret legs above).
 */
function thermiteEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(THERMITE_ENC, "Thermite Detonate", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 10 })).state;
  s = deployThermitePilot(s, compendium, { id: "warbler", pos: THERMITE_PILOT_POS });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: thermiteTarget("target", THERMITE_TARGET_POS) })).state;
  return s;
}

/** Poll a synchronous predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

const objectCount = (stack: Stack, enc: string): number =>
  Object.values(stack.world.resolveEncounter(enc).state.combatants).filter((c) => c.kind === "object").length;

/** Every live `AreaEffect` in `enc`'s state — the positive witness that a throw actually minted a standing area record, never a status. */
const areaEffectsOf = (stack: Stack, enc: string): AreaEffect[] => Object.values(stack.world.resolveEncounter(enc).state.areaEffects ?? {});

/** Count of `Combatant`s carrying a `mineProfile` — a live mine on the board. Module-scoped (mirrors `objectCount`/`areaEffectsOf` above) so both the HEX and Smoke Mine flows can share it. */
const mineCount = (stack: Stack, enc: string): number =>
  Object.values(stack.world.resolveEncounter(enc).state.combatants).filter((c) => c.mineProfile !== undefined).length;

/** True when `cell` sits inside `area`'s disk template — the SAME `world.disk(origin, size)` geometry `areaContributions.ts` queries — so this checks the real production materialization, not a re-derived shortcut. */
function cellInArea(state: EncounterState, area: AreaEffect, cell: Cell): boolean {
  return worldFor(state).disk(area.origin, area.size).contains(cell);
}

/**
 * Hand-derived Blast-N template keys (Chebyshev, RAW's "an area with a radius of N spaces") around a
 * center cell — written fresh from the RAW definition here in the TEST, NOT by calling into the
 * production `chebyshevDisk`/`world.disk`/`attackAffectedKeys` the board's live preview is built
 * from. Comparing this to the board's `getAttackAffectedKeys()` read is therefore a genuine
 * independent check, not the tautological-proof trap (a value test whose expected side is the same
 * shortcut formula it's testing is a false green).
 */
function expectedBlastDiskKeys(center: { x: number; y: number }, radius: number): string[] {
  const keys: string[] = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) keys.push(`${center.x + dx},${center.y + dy}`);
  }
  return keys.sort();
}

describe.skipIf(chrome === null)("LL0 deployables reach + fire in the browser (ll0-deployables-wire-up Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [JERICHO_ENC]: { snapshot: { state: jerichoEncounter() } },
        [SMOKE_ENC]: { snapshot: { state: smokeEncounter() } },
        [SMOKE_DEPLETED_ENC]: { snapshot: { state: smokeDepletedEncounter() } },
        [SMOKE_ALLY_ENC]: { snapshot: { state: smokeAllyEncounter() } },
        [SMOKE_PREVIEW_ENC]: { snapshot: { state: smokePreviewEncounter() } },
        [HEX_ENC]: { snapshot: { state: hexMineEncounter() } },
        [HEX_GRENADE_ENC]: { snapshot: { state: hexGrenadeEncounter() } },
        [SMOKE_MINE_ENC]: { snapshot: { state: smokeMineEncounter() } },
        [TURRET_ENC]: { snapshot: { state: turretEncounter() } },
        [HIVE_ENC]: { snapshot: { state: hiveEncounter() } },
        [THERMITE_ENC]: { snapshot: { state: thermiteEncounter() } },
      },
      // The real core-rulebook sidecar — both the server (placement legality) and the browser
      // (row resolvability) need to see the authored Jericho/Smoke bodies for this flow to prove
      // anything real; the harness serves it over the SAME `mountWorldSidecars` route production
      // uses (`GET /api/world/sidecars`), so the client-side merge is the genuine code path.
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture. It is staged because the harness mirrors production, which
      // carries this pack — NOT because omitting it would blank the sidecar. Since
      // `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is skipped BY ITSELF
      // and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting the fixture would
      // now cost only those entries, not the whole pack. Keep staging it: these flows assert on
      // content that needs it (main-e2e-standing-reds-2026-09 item 8; harness.ts's npcPack doc).
      packs: [npcPack()],
      // Scripted dice for the Jericho attack only — a single guaranteed one-shot kill: d20 15 vs a
      // section's Evasion 5 (hit, not a crit), then 2d6 damage rolled max (6, 6) + the weapon's
      // flat +1 = 13 against a 10-HP, 0-armor section. ONE shot on purpose — Skirmish is a
      // once-per-turn RAW action (`canUseAction`'s default allowance), so a
      // second Skirmish this same turn would never even reach the click. The Smoke encounter never
      // rolls dice (its `for_each` clause is a flat `add_status`, no save), so it rides the default
      // random source. HEX's grenade-fires-no-mine fixture (`HEX_GRENADE_ENC`) scripts its own
      // for_each roll (save d20, then damage d6) so the bystander's HP drop — the witness that
      // makes the negative mine assertion non-hollow — lands deterministically; the HEX mine-deploy
      // fixture (`HEX_ENC`) never rolls dice at deploy time (the mine's 2d6 rolls at
      // DETONATION, not deploy), so it rides the default random source too.
      diceFor: (encId) =>
        encId === JERICHO_ENC
          ? scriptedDiceSource([15, 6, 6])
          : encId === HEX_GRENADE_ENC
            ? scriptedDiceSource([15, 6])
            : // THERMITE_ENC: deploy draws ZERO dice (thermite's `damage: 3` is flat, not a rolled
              // spec, so the rolled-damage path never runs). Detonation draws TWO d20s, NOT one —
              // script only one and it dies on `scriptedDiceSource: exhausted after 1 draw(s)`.
              // `resolveMineDetonation`
              // (`packages/rules/src/encounter/mine.ts`) draws one d20 per `isCharacter` inside the
              // mine's `burstRadius: 1`, iterating `Object.keys(state.combatants).sort()` — and THIS
              // fixture's Burst-1 mine, deployed adjacent to Warbler (deploy placement REQUIRES
              // adjacency to the deployer), always catches Warbler too, not just `target`. That's
              // structural, not a fixture bug: a Burst-1 mine can never be placed out of its own
              // deployer's blast (mine blasts have no same-side exemption — see this mine's own doc) — a player who detonates one adjacent to themselves really does eat the
              // blast at the table, and a fixture that silently absorbed that with a spare die would
              // be a worse proof than one that asserts it. Draw order is the sorted-id iteration
              // (`"target" < "warbler"` lexically), so `[target's d20, warbler's d20]`:
              //   - `target` (die `1`, save bonus 0): total 1 vs DC 11 — FAILS — full, un-halved 3
              //     Energy AP damage, 10 → 7.
              //   - `warbler` (die `10`, save bonus 1 — `saveBonusFor`'s `base.saveBonus` (grit,
              //     `spawnDismountedPilot`'s `:3970` carve-out), NOT `base.save`/`saveTarget` (11,
              //     the DC warbler's OWN mine imposes on others — `save-bonus-vs-save-target`,
              //     `decisions/0163`, made `base.save` the target field and split the roll bonus
              //     into `base.saveBonus`): total 11 vs DC 11 — PASSES (>= is the pass rule, see
              //     `resolveMineDetonation`) — half, rounded up, 2 Energy AP damage, 7 → 5. A
              //     `1` here (this leg's value before main-e2e-standing-reds-2026-09 item 4) reads
              //     as a total of 2 and FAILS, landing warbler at 4, not 5 — measured on this tree
              //     2026-09-03. The two rolls are deliberately NOT identical (unlike a pre-0163
              //     "same bad roll, different fate" story): target has no saveBonus at all, so
              //     nothing short of a house rule saves it; warbler's own +1 grit is what turns a
              //     10 into a pass while leaving a 1 a fail, same as it would for any on-foot pilot.
              // Headlessly pre-flighted end to end (deploy geometry → detonate → apply) through the
              // real `resolveMineDetonation`/`applyEncounter` before this leg was corrected (a
              // throwaway `*.probe.ts`, deleted per this repo's convention) — confirming both the
              // draw count/order AND the exact `hp_delta` outcome above, not just that it doesn't throw.
              // **The lesson, recorded so it isn't re-learned the hard way**: the PRIOR pre-flight for
              // this leg only drove the DEPLOY step (which draws zero dice for a flat-`damage` mine
              // like Thermite Charge), never the DETONATION step where the real draws happen — so it
              // could not have caught this. A pre-flight has to drive every dice-drawing step the flow
              // will actually reach, not just the first one that happens to be dice-free.
              encId === THERMITE_ENC
              ? scriptedDiceSource([1, 10])
              : randomDiceSource(),
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive to a combat surface, centre the view, and return page/wrap/px for token-position math. */
  async function openBoard(enc: string, boardTitle: string) {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, enc);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    const ext = gridExtent(stack.world.resolveEncounter(enc).state);
    const pxFor = (wrap: { x: number; y: number; width: number; height: number }) => {
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      return (a: { x: number; y: number }) => ({ x: wrap.x + view.x + a.x * CELL + CELL / 2, y: wrap.y + view.y + a.y * CELL + CELL / 2 });
    };
    // The board centres once, on its first sized layout: poll until the live camera puts a cell
    // where the centred-view formula says, rather than sleeping for the centring to land.
    const centred: { px?: ReturnType<typeof pxFor> } = {};
    await waitForHarness(
      async () => {
        const wrap = await page.locator(".combat-stage-wrap").boundingBox();
        const canvas = await page.locator(".combat-stage-wrap canvas").first().boundingBox();
        const live = await page.evaluate(() => window.__combatBoardDebug?.getCellScreenPos("0,0") ?? null);
        if (!wrap || !canvas || !live) return false;
        const want = pxFor(wrap)({ x: 0, y: 0 });
        if (Math.abs(canvas.x + live.x - want.x) > 1 || Math.abs(canvas.y + live.y - want.y) > 1) return false;
        centred.px = pxFor(wrap);
        return true;
      },
      `${enc}'s board is centred where the view formula puts it`,
      { timeoutMs: 8000 },
    );
    if (!centred.px) throw new Error(`${enc}: no centred view`);
    return { page, px: centred.px };
  }

  /**
   * A pre-ACTIVATED caster's command menu on its Use Equipment card, where every system-granted row
   * (the deploys, throws and mines) lives. The active unit's menu shows unasked, and its turn line
   * reads YOUR TURN: the seed's pre-activation, which the sheet's END TURN used to witness.
   */
  async function openEquipment(page: Page, unitId: string): Promise<Locator> {
    const menu = await menuAction(page, unitId, ["Use Equipment"]);
    const card = menuCard(menu, "equipment");
    await card.waitFor({ timeout: 8000 });
    expect((await menu.locator(".tcm-turn-line").innerText()).trim()).toBe("YOUR TURN");
    return card;
  }

  /** The row on a menu card whose label reads exactly `label`. */
  function labelledRow(card: Locator, label: string): Locator {
    return card.locator(".tcm-row").filter({ has: card.page().locator(".tcm-label", { hasText: new RegExp(`^\\s*${label}\\s*$`) }) });
  }

  /**
   * The row is there and live: not greyed (`aria-disabled`). The advisory "GM adjudicates" row a
   * granted action without an engine body renders is greyed, so a live row is a real fire button.
   */
  async function expectLiveRow(row: Locator): Promise<void> {
    await row.waitFor({ timeout: 8000 });
    expect(await row.getAttribute("aria-disabled")).toBeNull();
  }

  /** Targeting mode's directed-deploy panel ("› click a target cell on the board — N of M sections left"). */
  function sitesPanelOf(page: Page): Locator {
    return page.locator(".tcm-tgt-slot .skirmish-hud-target");
  }

  /** End `unitId`'s turn from its menu's END TURN (under the card stack) and wait for the server to record it. */
  async function endTurnFromMenu(page: Page, args: { unitId: string; enc: string }): Promise<void> {
    await endTurn(await openCommandMenu(page, args.unitId));
    await waitForHarness(
      () => stack.world.resolveEncounter(args.enc).state.activation.activated.includes(args.unitId),
      `${args.unitId}'s end_turn from the menu lands server-side`,
      { timeoutMs: 5000 },
    );
  }

  test("Jericho: arm the directed-deploy pick gesture → wash matches RAW → click two legal cells → sections deploy exactly there → block LoS → destroyed → LoS restored", async () => {
    const { page, px } = await openBoard(JERICHO_ENC, "Jericho Deploy");

    /** The board's live directed-deploy wash, `"x,y"`-sorted — meaningful only while `activate_sites` is armed. */
    const readWash = async (): Promise<string[]> =>
      (await page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort();
    /** Poll (settle race — the wash is a React `useMemo` synced to a ref by a `useEffect`, one tick behind the click) until the live wash equals `expected` exactly. */
    const waitForWash = async (expected: string[], label: string): Promise<void> => {
      await waitForHarness(async () => JSON.stringify(await readWash()) === JSON.stringify(expected), label, { timeoutMs: 5000 });
    };

    // ── Deploy: the caster's menu row is live (not the greyed advisory "GM adjudicates" row) ──
    const casterCard = await openEquipment(page, "caster");
    const deployRow = labelledRow(casterCard, "Jericho Deployable Cover");
    await expectLiveRow(deployRow);

    expect(objectCount(stack, JERICHO_ENC)).toBe(0);

    // ── Arm the directed multi-pick placement — this only sets the `activate_sites` aim;
    // nothing reaches the server until BOTH picks land (one atomic resolution). ──
    await clickMenuRow(deployRow);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const sitesPanel = sitesPanelOf(page);
    const sitesText = async (): Promise<string> => sitesPanel.innerText({ timeout: 1000 }).catch(() => "");
    await waitForHarness(async () => (await sitesText()).includes("2 of 2 sections left"), "directed-deploy panel reads 2 of 2 sections left on arm", { timeoutMs: 5000 });

    // ── Assertion 1: the wash EQUALS an independently hand-derived legal set (lookahead
    // included) — read via the debug hook, never re-derived with the function under test. ──
    const expectedPick1 = expectedJerichoPick1();
    await waitForWash(expectedPick1, "legal-cell wash equals the hand-derived pick-1 set on arm");

    // ── Assertion 4 (first instance): a click on an ILLEGAL cell — (8,5), distance 3 from the
    // caster, outside the ring entirely — leaves state unchanged AND does not consume a pick.
    // Bracketed by a POSITIVE that follows: the very next (legal) click decrements the count to
    // EXACTLY "1 of 2", not "0 of 2" — what an over-eager consume bug would produce. A bare "no
    // section spawned" check alone would miss that half of the regression.
    const illegalCell1 = { x: 8, y: 5 };
    const illegalPx1 = px(illegalCell1);
    await page.mouse.click(illegalPx1.x, illegalPx1.y);
    expect(objectCount(stack, JERICHO_ENC)).toBe(0);

    // ── Pick 1: click (6,5) — one of the two flagship-geometry cells. ──
    const pick1Cell = { x: 6, y: 5 };
    const pick1Px = px(pick1Cell);
    await page.mouse.click(pick1Px.x, pick1Px.y);
    await waitForHarness(
      async () => (await sitesText()).includes("1 of 2 sections left"),
      "panel counts down to 1 of 2 after pick 1 — proves the illegal click before it did NOT consume a pick",
      { timeoutMs: 5000 },
    );
    expect(objectCount(stack, JERICHO_ENC)).toBe(0); // nothing is sent until BOTH picks land

    // ── Assertion 2: the wash RECOMPUTES after pick 1 — shrinks to the intersection with section
    // A's neighbours, not merely "still non-empty" (a wash that never recomputed would also read
    // non-empty here — exactly the trap the hand-derived expected set exists to avoid). ──
    const expectedPick2 = expectedJerichoPick2(pick1Cell);
    expect(expectedPick2.length).toBeLessThan(expectedPick1.length); // sanity: this IS a genuine shrink
    await waitForWash(expectedPick2, "legal-cell wash shrinks to the intersection with pick 1's neighbours");

    // ── Assertion 4 (second instance): (4,4) was a LEGAL pick-1 candidate but is NOT adjacent to
    // the just-picked (6,5), so it's illegal now — proves illegality is recomputed per pick, not
    // just checked once at arm time. Same bracket: unchanged state, and the panel still reads pick
    // 2 of 2 (not pick 3 — i.e. the click didn't get silently absorbed as a pick). ──
    const illegalCell2 = { x: 4, y: 4 };
    const illegalPx2 = px(illegalCell2);
    await page.mouse.click(illegalPx2.x, illegalPx2.y);
    expect(objectCount(stack, JERICHO_ENC)).toBe(0);
    expect(await sitesText()).toContain("1 of 2 sections left");

    // ── Pick 2: click (6,6), completing the draft — fires exactly ONE `request_activate` carrying
    // BOTH cells — one atomic resolution. ──
    const pick2Cell = { x: 6, y: 6 };
    const pick2Px = px(pick2Cell);
    await page.mouse.click(pick2Px.x, pick2Px.y);

    // ── Assertion 3 (2 → 1 → gone): the panel disarms once the draft completes (targeting mode ends). ──
    await sitesPanel.waitFor({ state: "detached", timeout: 5000 });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });

    // ── Assertion 5: FINAL STATE (not clicks) — two sections at EXACTLY the two clicked cells,
    // never the illegal ones. ──
    await waitForHarness(async () => objectCount(stack, JERICHO_ENC) === 2, "two Jericho sections spawn after the completing pick", { timeoutMs: 8000 });
    const sections = () => Object.values(stack.world.resolveEncounter(JERICHO_ENC).state.combatants).filter((c) => c.kind === "object");
    expect(sections()).toHaveLength(2);
    const sectionKeys = sections()
      .map((s) => (s.pos && "x" in s.pos ? cellKey(s.pos) : "?"))
      .sort();
    expect(sectionKeys).toEqual([cellKey(pick1Cell), cellKey(pick2Cell)].sort());
    for (const s of sections()) expect(s.base.objectProfile?.blocksSight).toBe(true);

    // ── Assertion 5b: the section TOKEN LABEL is the short deployable name. ──
    // `pixiCombatBoard.ts` draws each token's label from `Combatant.name`, and `spawnObjectGroup`
    // composes that as `${atom.name} (i/N)` off the SHIPPED sidecar's `deploy_object.name` — so a
    // long name renders wider than the hex and mushes into its neighbours at token scale. This pins
    // the short name at the only place it's observable end-to-end: the server's authoritative
    // combatants after a REAL deploy through the pack sidecar. Note the deliberate asymmetry — the
    // caster's menu row above still locates by "Jericho Deployable Cover", because that row
    // reads the COMPENDIUM's `deployables[0].name` (third-party `@massif/lancer-data`), a different
    // field the sidecar rename doesn't touch. Both locators must keep passing together.
    expect(
      sections()
        .map((s) => s.name)
        .sort(),
    ).toEqual(["Cover (1/2)", "Cover (2/2)"]);

    await page.screenshot({ path: JERICHO_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[deployables] Jericho deployed sections board screenshot → ${JERICHO_SHOT}`);

    // ── Assertion 6: the flagship chain still holds on the pick path ──
    // The section sitting on the attacker/mark sightline (row y=5) is the one this flow attacks.
    const s0 = sections().find((s) => s.pos && "y" in s.pos && s.pos.y === 5);
    if (!s0 || !s0.pos || !("x" in s0.pos)) throw new Error("no deployed section landed on the attacker/mark sightline (y=5)");
    const s0Id = s0.id;

    // ── Before the attack: the section BLOCKS line of sight between the attacker and the mark ──
    expect(checkSearchLoS(stack.world.resolveEncounter(JERICHO_ENC).state, "attacker", "mark").ok).toBe(false);

    // ── End the caster's turn, then attack with the attacker (same `pc` side, so the turn hands off
    // cleanly — no NPC side exists in this encounter to contend the turn order). There is no ACTIVATE
    // TURN (`token-command-menu` 2c): the Skirmish shot below starts the attacker's turn. ──
    await endTurnFromMenu(page, { unitId: "caster", enc: JERICHO_ENC });

    // The attacker has not started its turn: its menu (opened by clicking its token) reads READY.
    const attackerMenu = await openCommandMenu(page, "attacker");
    expect((await attackerMenu.locator(".tcm-turn-line").innerText()).trim()).toBe("READY");

    // ONE Skirmish shot, ONE hit, ONE kill — Skirmish is a once-per-turn RAW action in this engine
    // (`canUseAction`'s default allowance), so the attacker is pre-positioned
    // adjacent (Heavy melee, Threat 1) and the scripted damage (2d6+1 rolled max) one-shots the
    // section's 10 HP / 0 armor — no second Skirmish is even attempted.
    const s0Px = px(s0.pos);
    // Attack → Skirmish → the weapon arms it at once (targeting mode, the weapon selected).
    await menuAction(page, "attacker", ["Attack", "Skirmish", "Heavy Melee Weapon"]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    await firePanel(page).locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 5000 });
    await page.mouse.click(s0Px.x, s0Px.y);

    await waitForHarness(
      async () => hasStatus(stack.world.resolveEncounter(JERICHO_ENC).state.combatants[s0Id]!.statuses, "Destroyed"),
      "attacked section gains the Destroyed status",
      { timeoutMs: 10000 },
    );
    expect(stack.world.resolveEncounter(JERICHO_ENC).state.combatants[s0Id]!.current.hp).toBe(0);

    // ── After destruction: line of sight is restored LIVE — the very next query reaches the mark ──
    expect(checkSearchLoS(stack.world.resolveEncounter(JERICHO_ENC).state, "attacker", "mark").ok).toBe(true);

    await page.close();
  }, 60000);

  test("Smoke: arming the throw row and clicking a bare cell lays the blanket → a live AreaEffect covers the in-blast target (no status stamped, D4)", async () => {
    const { page, px } = await openBoard(SMOKE_ENC, "Smoke Throw");
    const card = await openEquipment(page, "caster"); // pre-ACTIVATED in the seed
    const row = labelledRow(card, "Smoke Grenade");
    await expectLiveRow(row);

    expect(areaEffectsOf(stack, SMOKE_ENC)).toHaveLength(0); // no cloud exists before the throw

    // Arm the row (a "cell" targeting row — this only sets the board-wide `activate_cell` aim, it
    // does NOT itself send a command yet) then click a bare board cell inside the blast that also
    // catches the target at (7,3).
    await clickMenuRow(row);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const site = px({ x: 6, y: 3 });
    await page.mouse.click(site.x, site.y);

    // Positive witness: the click actually minted a live, standing AreaEffect record.
    await waitFor(() => areaEffectsOf(stack, SMOKE_ENC).length === 1);
    const state = stack.world.resolveEncounter(SMOKE_ENC).state;
    const area = areaEffectsOf(stack, SMOKE_ENC)[0]!;
    expect(area.origin).toEqual(squareCell(6, 3));
    expect(area.shape).toBe("disk");
    expect(area.size).toBe(2);
    expect(area.grants).toBe("soft_cover");
    expect(cellInArea(state, area, squareCell(7, 3))).toBe(true); // the target's own cell sits inside the cloud

    // The retired mechanism's signature must NOT reappear — asserted only NOW that the area above
    // has already proven the throw actually landed, so this absence isn't measuring nothing.
    expect(hasStatus(state.combatants.target!.statuses, "Soft Cover")).toBe(false);

    // Row separation (rot-check 5), the negative direction, windowed on the SAME positive echo above
    // (the AreaEffect that just landed IS this activation's resolution — `deployable-mine-affordances`
    // 2.4 added a SECOND `kind:"action"` clause to this entry for the Smoke Mine; firing the grenade
    // row (`:0`) must never leak the mine clause (`:1`) alongside it).
    expect(mineCount(stack, SMOKE_ENC)).toBe(0);

    await page.screenshot({ path: SMOKE_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[deployables] Smoke area-effect-armed board screenshot → ${SMOKE_SHOT}`);

    await page.close();
  }, 45000);

  test("Smoke: a scene-depleted (Limited 3, all spent) row reads greyed/blocked on a FRESH turn (granted-action-usage-limits Phase 3)", async () => {
    // The seed's caster is pre-ACTIVATED (a brand-new, empty per-turn ledger) with all 3 of Smoke
    // Charges' `Limited 3` scene charges already spent (`smokeDepletedEncounter`). A `usedUp` that
    // read ONLY the per-turn ledger — empty on a fresh turn — would render this row as a live take
    // button even though the server hard-rejects the 4th throw. The bar must reflect the scene wall,
    // not just the per-turn one.
    const { page, px } = await openBoard(SMOKE_DEPLETED_ENC, "Smoke Depleted");
    const card = await openEquipment(page, "caster"); // pre-ACTIVATED, fresh turn

    const row = labelledRow(card, "Smoke Grenade");
    await row.waitFor({ timeout: 8000 });

    // Greyed = `aria-disabled` AND the `is-used` class: `usedUp: true` (the scene cap) greys the
    // menu row as used (`commandMenu.ts`'s `usedThisTurn: v.usedUp`). The advisory "GM adjudicates"
    // row is greyed WITHOUT `is-used`, so `is-used` is what says this is still a resolvable row whose
    // charges ran out, not an advisory one.
    expect(await row.getAttribute("aria-disabled")).toBe("true");
    expect(await row.getAttribute("class")).toContain("is-used");

    // Non-vacuity: clicking the (non-interactive) row does nothing — no aim mode arms, no command
    // fires, no AreaEffect is ever minted. (A bare "no Soft Cover status" read would be a hollow
    // negative, since smoke never stamps one at all — it would pass unconditionally whether
    // the row fired or not. The meaningful check is that nothing landed in `state.areaEffects`,
    // the actual mechanism the row would drive if it did fire.)
    await clickMenuRow(row, { force: true });
    await page.waitForTimeout(300);
    expect(await targetingBanner(page).count()).toBe(0); // no aim armed
    expect(areaEffectsOf(stack, SMOKE_DEPLETED_ENC)).toHaveLength(0);

    await page.close();
  });

  test("Smoke: clicking a cell an ALLY occupies commits the throw THERE — the click doesn't silently select the token instead (cell-pick-targeting-completion Phase 1)", async () => {
    const { page, px } = await openBoard(SMOKE_ALLY_ENC, "Smoke Throw — Ally Cell");
    const card = await openEquipment(page, "caster"); // pre-ACTIVATED in the seed
    const row = labelledRow(card, "Smoke Grenade");
    await expectLiveRow(row);

    expect(areaEffectsOf(stack, SMOKE_ALLY_ENC)).toHaveLength(0); // no cloud exists before the throw

    // Arm the throw, then click DIRECTLY on the ally's own token — the exact gesture that used to
    // silently `onSelect` the ally instead of committing the site (RAW puts no restriction on a
    // Blast center; a smoke grenade can land square on an ally). A click that selects the ally
    // instead leaves `aim` still armed, so no AreaEffect ever lands and the `waitFor` below times
    // out. The assertion is on resulting STATE, never on "the click landed" — a green headless
    // proof can't see a click silently mis-routed.
    await clickMenuRow(row);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const allyPx = px({ x: 5, y: 3 });
    await page.mouse.click(allyPx.x, allyPx.y);

    // Positive witness: the click committed the throw AT the ally's own cell, not silently
    // selecting the token instead.
    await waitFor(() => areaEffectsOf(stack, SMOKE_ALLY_ENC).length === 1);
    const state = stack.world.resolveEncounter(SMOKE_ALLY_ENC).state;
    const area = areaEffectsOf(stack, SMOKE_ALLY_ENC)[0]!;
    expect(area.origin).toEqual(squareCell(5, 3));
    expect(cellInArea(state, area, squareCell(5, 3))).toBe(true);
    expect(hasStatus(state.combatants.ally!.statuses, "Soft Cover")).toBe(false); // cover is positional, never stamped

    await page.close();
  }, 45000);

  test("Smoke: the hovered Blast-2 preview equals the resolver's true hit set — boundary-exact, and NOT shrunk by LoS (cell-pick-targeting-completion Phase 2)", async () => {
    const { page, px } = await openBoard(SMOKE_PREVIEW_ENC, "Smoke Throw — Preview Parity");
    const card = await openEquipment(page, "caster"); // pre-ACTIVATED in the seed
    const row = labelledRow(card, "Smoke Grenade");
    await expectLiveRow(row);
    await clickMenuRow(row);
    await targetingBanner(page).waitFor({ timeout: 8000 });

    // Hover the throw SITE — no click yet, so nothing has committed. The template must paint BEFORE
    // the player commits.
    const sitePx = px(SMOKE_PREVIEW_SITE);
    await page.mouse.move(sitePx.x, sitePx.y);
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackAffectedKeys().length ?? 0) > 0, { timeout: 5000 });

    const previewedKeys = (await page.evaluate(() => window.__combatBoardDebug!.getAttackAffectedKeys())).sort();
    expect(previewedKeys).toEqual(expectedBlastDiskKeys(SMOKE_PREVIEW_SITE, 2));

    const insideKey = `${SMOKE_PREVIEW_INSIDE_EDGE.x},${SMOKE_PREVIEW_INSIDE_EDGE.y}`;
    const outsideKey = `${SMOKE_PREVIEW_OUTSIDE.x},${SMOKE_PREVIEW_OUTSIDE.y}`;
    const shelteredKey = `${SMOKE_PREVIEW_SHELTERED.x},${SMOKE_PREVIEW_SHELTERED.y}`;
    expect(previewedKeys).toContain(insideKey); // exactly the Blast 2 boundary
    expect(previewedKeys).not.toContain(outsideKey); // one cell past it
    expect(previewedKeys).toContain(shelteredKey); // RAW never shrinks the painted template itself

    // Item 4: the site-based `for_each` this throw resolves through applies NO LoS filter (verified
    // against `resolveActivate`'s own "GM-adjudicated, not gated here" comment), so the preview must
    // NOT claim `sheltered` is spared — its exclusion-marker set must stay empty for this aim mode,
    // even though `sheltered` sits behind a `blocksSight` edge from the site.
    const excludedKeys = await page.evaluate(() => window.__combatBoardDebug!.getLosExcludedKeys());
    expect(excludedKeys).toEqual([]);

    // Screenshot the hovered board for the human eyeball — the template painted under the cursor,
    // with the sheltered ally standing inside it.
    await page.screenshot({ path: SMOKE_PREVIEW_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[deployables] Smoke hover-preview boundary board screenshot → ${SMOKE_PREVIEW_SHOT}`);

    // Commit the throw at the SAME hovered site, then prove the preview was exactly right by tying it
    // to the REAL resolved outcome (not re-deriving the same geometry a second time): every combatant
    // the preview covered sits inside the minted AreaEffect's disk, the one it didn't cover doesn't —
    // including the sheltered ally, which the (correctly suppressed) LoS markers never claimed was
    // spared. Cover is a live positional query off the area record, never a stamped status.
    expect(areaEffectsOf(stack, SMOKE_PREVIEW_ENC)).toHaveLength(0); // no cloud exists before the throw
    await page.mouse.click(sitePx.x, sitePx.y);

    await waitFor(() => areaEffectsOf(stack, SMOKE_PREVIEW_ENC).length === 1);
    const state = stack.world.resolveEncounter(SMOKE_PREVIEW_ENC).state;
    const area = areaEffectsOf(stack, SMOKE_PREVIEW_ENC)[0]!;
    expect(area.origin).toEqual(squareCell(SMOKE_PREVIEW_SITE.x, SMOKE_PREVIEW_SITE.y));
    expect(cellInArea(state, area, squareCell(SMOKE_PREVIEW_INSIDE_EDGE.x, SMOKE_PREVIEW_INSIDE_EDGE.y))).toBe(true); // exactly the Blast 2 boundary
    expect(cellInArea(state, area, squareCell(SMOKE_PREVIEW_SHELTERED.x, SMOKE_PREVIEW_SHELTERED.y))).toBe(true); // RAW never shrinks the painted template itself, even behind a blocksSight edge
    expect(cellInArea(state, area, squareCell(SMOKE_PREVIEW_OUTSIDE.x, SMOKE_PREVIEW_OUTSIDE.y))).toBe(false); // one cell past the boundary

    // The retired mechanism's signature must NOT reappear on any of the three.
    expect(hasStatus(state.combatants.insideEdge!.statuses, "Soft Cover")).toBe(false);
    expect(hasStatus(state.combatants.sheltered!.statuses, "Soft Cover")).toBe(false);
    expect(hasStatus(state.combatants.outsideJust!.statuses, "Soft Cover")).toBe(false);

    await page.close();
  }, 45000);

  // The mine row's browser GESTURE is entirely inherited machinery — the generic multi-pick
  // `activate_sites` aim mode with a pick count of 1 — so this leg adds only the browser-tier
  // assertions the wash/spawn can't be proven from headlessly.
  test("HEX: the mine row appears beside the grenade row (own name+cost) → arming it paints a wash EXCLUDING cells adjacent to an existing mine (D6) → clicking a legal cell deploys exactly one mine there", async () => {
    const { page, px } = await openBoard(HEX_ENC, "HEX Mine Deploy");
    const card = await openEquipment(page, "caster"); // pre-ACTIVATED in the seed

    // ── Assertion 1: the mine row renders BESIDE the grenade row on Use Equipment, each live (not
    // the greyed advisory "GM adjudicates" row) under its own name. ──
    const grenadeRow = labelledRow(card, "Frag Grenade");
    const mineRow = labelledRow(card, "Explosive Mine");
    await expectLiveRow(grenadeRow);
    await expectLiveRow(mineRow);
    expect(((await grenadeRow.locator(".tcm-label").textContent()) ?? "").trim()).toBe("Frag Grenade");
    expect(((await mineRow.locator(".tcm-label").textContent()) ?? "").trim()).toBe("Explosive Mine");

    expect(mineCount(stack, HEX_ENC)).toBe(1); // just the seed mine, before this flow deploys its own

    // ── Arm the mine's 1-pick directed placement — the SAME generic `activate_sites` gesture
    // Jericho arms, count 1 instead of 2. ──
    const readWash = async (): Promise<string[]> =>
      (await page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort();
    await clickMenuRow(mineRow);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const sitesPanel = sitesPanelOf(page);
    const sitesText = async (): Promise<string> => sitesPanel.innerText({ timeout: 1000 }).catch(() => "");
    await waitForHarness(async () => (await sitesText()).includes("1 of 1 section left"), "directed-deploy panel reads 1 of 1 section left on arm", { timeoutMs: 5000 });

    // ── Assertion 2: the wash equals a HAND-DERIVED legal set that EXCLUDES the 3 ring cells
    // adjacent to the seed mine at (7,5) — never a call into `legalDirectedDeployCells`/
    // `checkMineAdjacency` (the tautological-proof trap {@link expectedJerichoPick1} documents). ──
    const expectedWash = expectedHexMineWash();
    await waitForHarness(async () => JSON.stringify(await readWash()) === JSON.stringify(expectedWash), "legal-cell wash equals the hand-derived, mine-adjacency-excluded set", { timeoutMs: 5000 });
    // Sanity: this IS a genuine narrowing versus the plain adjacent-and-free ring (Jericho's wash
    // shape for the identical caster position) — if it weren't, the assertion above wouldn't
    // discriminate the mine-adjacency wall from a wash that never learned about the seed mine.
    expect(expectedWash.length).toBeLessThan(ring8(HEX_CASTER_POS).length);

    // ── A click on a mine-adjacency-EXCLUDED cell is illegal: no mine spawns, and the panel still
    // reads 1 of 1 (the click wasn't consumed as a pick) — the same bracket
    // {@link expectedJerichoPick1}'s illegal-click assertions use. ──
    const illegalCell = { x: 6, y: 5 }; // adjacent to the seed mine at (7,5) — the mine-only wall
    const illegalPx = px(illegalCell);
    await page.mouse.click(illegalPx.x, illegalPx.y);
    expect(mineCount(stack, HEX_ENC)).toBe(1);
    expect(await sitesText()).toContain("1 of 1 section left");

    // ── Pick the (single) legal cell — completes the draft in one click (count 1, so there's no
    // intermediate "0 of 1" panel state; it disarms the instant the pick lands). ──
    const legalCell = { x: 4, y: 4 };
    expect(expectedWash).toContain(cellKey(legalCell)); // sanity: this IS one of the hand-derived legal cells
    const legalPx = px(legalCell);
    await page.mouse.click(legalPx.x, legalPx.y);
    await sitesPanel.waitFor({ state: "detached", timeout: 5000 });

    // ── Assertion 3: FINAL STATE (not clicks) shows exactly one NEW mine, at EXACTLY the clicked
    // cell, carrying the authored HEX profile — unrolled 2d6 (the roll happens at detonation, not
    // deploy), concealed, unarmed (mid-turn deployer), attributed to the caster. ──
    await waitForHarness(async () => mineCount(stack, HEX_ENC) === 2, "a second mine (the deployed Explosive Mine) joins the seed mine", { timeoutMs: 8000 });
    const deployedMine = Object.values(stack.world.resolveEncounter(HEX_ENC).state.combatants).find(
      (c) => c.mineProfile !== undefined && c.id !== "seedMine",
    );
    if (!deployedMine || !deployedMine.pos) throw new Error("deployed mine missing or unplaced");
    expect(deployedMine.pos && "x" in deployedMine.pos ? cellKey(deployedMine.pos) : "?").toBe(cellKey(legalCell));
    expect(deployedMine.concealed).toBe(true);
    expect(deployedMine.mineProfile).toMatchObject({
      armed: false,
      burstRadius: 1,
      damage: { count: 2, sides: 6 },
      damageType: "explosive",
      saveAxis: "agility",
      deployedBy: "caster",
    });

    await page.screenshot({ path: HEX_MINE_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[deployables] HEX mine deployed board screenshot → ${HEX_MINE_SHOT}`);

    await page.close();
  }, 45000);

  test("HEX: firing the grenade row deploys NO mine (row separation, the negative direction) — the absence is asserted only AFTER the grenade's own resolution echo lands", async () => {
    const { page, px } = await openBoard(HEX_GRENADE_ENC, "HEX Grenade — No Mine");
    const card = await openEquipment(page, "caster"); // pre-ACTIVATED in the seed
    const grenadeRow = labelledRow(card, "Frag Grenade");
    await expectLiveRow(grenadeRow);

    expect(mineCount(stack, HEX_GRENADE_ENC)).toBe(0);
    const bystanderHpBefore = stack.world.resolveEncounter(HEX_GRENADE_ENC).state.combatants.bystander!.current.hp;

    // Arm the grenade's cell-target aim (HEX's grenade row shares Smoke's `activate_cell` mode),
    // then throw at the bystander's own cell — RAW puts no restriction on a Blast center landing on
    // an occupied cell (mirrors `smokeAllyEncounter`'s precedent).
    await clickMenuRow(grenadeRow);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const site = px({ x: 5, y: 3 });
    await page.mouse.click(site.x, site.y);

    // ── THE WITNESS that makes "no mine" a real assertion, not a hollow one ──
    // A hollow-negative check ("no mine exists") would pass trivially reading state BEFORE the
    // grenade's `request_activate` round-trip even lands — the pre-activation state also has no
    // mine, so that read would prove nothing about the row under test. So establish the window
    // first: wait for a POSITIVE event that can only be true once the whole activation resolved —
    // the bystander's HP actually dropping, the `hp_delta` step the for_each's `force_save` ->
    // `extra_damage` clause emits (scripted deterministically in `beforeAll`'s `diceFor` so it can't
    // land on a spurious zero). That echo requires the server to have received the intent, walked
    // `gatherActions`' `:N`-indexed clause for `:0` (and, if that indexing ever regressed to
    // return-all, the leaked `:1` clause alongside it), and broadcast the resolved result back to
    // this client — i.e. it's the SAME activation the mine assertion below is about, not a
    // different one. Only AFTER this echo does "no mine" become a claim about THIS activation's
    // clause selection rather than about the empty pre-click DOM.
    await waitForHarness(
      async () => stack.world.resolveEncounter(HEX_GRENADE_ENC).state.combatants.bystander!.current.hp < bystanderHpBefore,
      "the grenade's own resolution echo lands — the bystander's HP drops (for_each force_save -> extra_damage)",
      { timeoutMs: 8000 },
    );

    // NOW the negative assertion means something: the SAME activation that just, provably, resolved
    // through the entry's `:0` clause produced NO mine — the entry's second (`:1`, `deploy_mine`)
    // clause never fired alongside it.
    expect(mineCount(stack, HEX_GRENADE_ENC)).toBe(0);

    await page.close();
  }, 45000);

  // `deployable-mine-affordances` 2.5 — the Smoke Mine's browser half. The CLI proof
  // (`cli/proofs/smoke-mine.test.ts`) already owns the ally-vs-enemy trigger discrimination, the area's
  // `source`, and dispersal timing end-to-end over a real server — this flow does NOT re-prove any of
  // that. It owns only what headless genuinely cannot see: the mine row rendering beside the grenade
  // row, arming it painting a legal-cell wash, a click deploying exactly one mine at that cell, and the
  // resulting soft-cover area actually RENDERING on the canvas once triggered.
  test("Smoke Mine: the mine row appears beside the grenade row (own name+cost) → arming it paints the caster's adjacent-and-free wash → clicking a legal cell deploys exactly one damageless, ally-triggered, Burst-3 mine there → the deployer's own turn-end arms it → an ally moving newly adjacent detonates it and the resulting soft-cover area renders", async () => {
    const { page, px } = await openBoard(SMOKE_MINE_ENC, "Smoke Mine Deploy");
    const casterCard = await openEquipment(page, "caster"); // pre-ACTIVATED in the seed

    const casterHpBefore = stack.world.resolveEncounter(SMOKE_MINE_ENC).state.combatants.caster!.current.hp;
    const allyHpBefore = stack.world.resolveEncounter(SMOKE_MINE_ENC).state.combatants.ally!.current.hp;

    // ── Assertion 1: the mine row renders BESIDE the grenade row on Use Equipment, each live (not
    // the greyed advisory "GM adjudicates" row) under its own name. ──
    const grenadeRow = labelledRow(casterCard, "Smoke Grenade");
    const mineRow = labelledRow(casterCard, "Smoke Mine");
    await expectLiveRow(grenadeRow);
    await expectLiveRow(mineRow);
    expect(((await grenadeRow.locator(".tcm-label").textContent()) ?? "").trim()).toBe("Smoke Grenade");
    expect(((await mineRow.locator(".tcm-label").textContent()) ?? "").trim()).toBe("Smoke Mine");

    expect(mineCount(stack, SMOKE_MINE_ENC)).toBe(0);

    // ── Arm the mine's 1-pick directed placement — the SAME generic `activate_sites` gesture
    // Jericho's/HEX's flows arm, count 1. ──
    const readWash = async (): Promise<string[]> => (await page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort();
    await clickMenuRow(mineRow);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const sitesPanel = sitesPanelOf(page);
    const sitesText = async (): Promise<string> => sitesPanel.innerText({ timeout: 1000 }).catch(() => "");
    await waitForHarness(async () => (await sitesText()).includes("1 of 1 section left"), "directed-deploy panel reads 1 of 1 section left on arm", { timeoutMs: 5000 });

    // ── Assertion 2: the wash equals a HAND-DERIVED adjacent-and-free set (never a call into the
    // derivation under test — the tautological-proof trap {@link expectedJerichoPick1} documents). ──
    const expectedWash = expectedSmokeMineWash();
    await waitForHarness(async () => JSON.stringify(await readWash()) === JSON.stringify(expectedWash), "legal-cell wash equals the hand-derived adjacent-and-free set", { timeoutMs: 5000 });

    // ── Pick the (single) legal cell — completes the draft in one click (count 1). ──
    expect(expectedWash).toContain(cellKey(SMOKE_MINE_DEPLOY_CELL)); // sanity: this IS one of the hand-derived legal cells
    const deployPx = px(SMOKE_MINE_DEPLOY_CELL);
    await page.mouse.click(deployPx.x, deployPx.y);
    await sitesPanel.waitFor({ state: "detached", timeout: 5000 });

    // ── Assertion 3: FINAL STATE (not clicks) shows exactly one new mine, at EXACTLY the clicked
    // cell, carrying the authored damageless/ally-triggered/soft-cover-area Smoke Mine profile. ──
    await waitForHarness(async () => mineCount(stack, SMOKE_MINE_ENC) === 1, "the deployed Smoke Mine joins the board", { timeoutMs: 8000 });
    const deployedMine = Object.values(stack.world.resolveEncounter(SMOKE_MINE_ENC).state.combatants).find((c) => c.mineProfile !== undefined);
    if (!deployedMine || !deployedMine.pos) throw new Error("deployed Smoke Mine missing or unplaced");
    const mineId = deployedMine.id;
    expect(deployedMine.pos && "x" in deployedMine.pos ? cellKey(deployedMine.pos) : "?").toBe(cellKey(SMOKE_MINE_DEPLOY_CELL));
    expect(deployedMine.concealed).toBe(true);
    expect(deployedMine.mineProfile).toMatchObject({ armed: false, burstRadius: 3, trigger: "ally", areaGrants: "soft_cover", deployedBy: "caster" });
    // 2.1 — genuinely damageless (the key is ABSENT, not `damage: 0` — `resolveDamageCascade`'s own
    // zero-delta omission means those two shapes can look identical downstream; the schema/profile
    // level is where "absent" is provable).
    expect(deployedMine.mineProfile).not.toHaveProperty("damage");
    expect(deployedMine.mineProfile).not.toHaveProperty("damageType");

    await page.screenshot({ path: SMOKE_MINE_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[deployables] Smoke Mine deployed board screenshot → ${SMOKE_MINE_SHOT}`);

    // ── ARM: end the DEPLOYER's own turn — nothing else arms the mine. ──
    await endTurnFromMenu(page, { unitId: "caster", enc: SMOKE_MINE_ENC });
    await waitForHarness(
      async () => stack.world.resolveEncounter(SMOKE_MINE_ENC).state.combatants[mineId]?.mineProfile?.armed === true,
      "the mine arms once the deployer's own turn ends",
      { timeoutMs: 5000 },
    );

    // ── MOVE the ally into newly-adjacent contact via a REAL drag gesture (the drag itself starts its
    // turn through the pre-activation fold, `token-command-menu` 2c; the same
    // PLAY-mode move a player would use — `overwatch-move-checkpoint.e2e.ts`'s `dragMoverTo`
    // technique), never a direct command apply. This fixture's ONLY other combatant is this pc-side
    // ally — no hostile exists anywhere on the board (see {@link smokeMineEncounter}'s doc), so no
    // Overwatch offer can ever surface here; that sidesteps the CLI proof's move-checkpoint-parking
    // trap by construction rather than by answering a prompt. ──
    // The ally has not started its turn: its menu (opened by clicking its token) reads READY.
    const allyMenu = await openCommandMenu(page, "ally");
    expect((await allyMenu.locator(".tcm-turn-line").innerText()).trim()).toBe("READY");

    const fromPx = px(SMOKE_MINE_ALLY_START);
    const toPx = px(SMOKE_MINE_ALLY_DEST);
    await page.mouse.move(fromPx.x, fromPx.y);
    await page.mouse.down();
    await page.mouse.move((fromPx.x + toPx.x) / 2, (fromPx.y + toPx.y) / 2, { steps: 4 });
    await page.mouse.move(toPx.x, toPx.y, { steps: 4 });
    await page.mouse.up();

    // Positive witness BEFORE trusting any absence that follows: the ally's move genuinely APPLIED
    // (not parked behind an unanswered decision — the CLI proof's own gotcha, established here even
    // though this fixture has no hostile to raise the offer in the first place).
    await waitForHarness(
      async () => {
        const ally = stack.world.resolveEncounter(SMOKE_MINE_ENC).state.combatants["ally"];
        return !!ally?.pos && "x" in ally.pos && ally.pos.x === SMOKE_MINE_ALLY_DEST.x && ally.pos.y === SMOKE_MINE_ALLY_DEST.y;
      },
      "the ally's move genuinely lands at the destination cell (not parked behind an unanswered decision)",
      { timeoutMs: 8000 },
    );

    // ── Assertion 4: the mine detonated (removed) and a Burst-3 soft-cover AreaEffect exists at its
    // former cell, sourced to the ALLY — the detonating character, never the deployer (2.3). ──
    await waitForHarness(async () => mineCount(stack, SMOKE_MINE_ENC) === 0, "the mine is gone (detonated) after the ally's newly-adjacent move", { timeoutMs: 8000 });
    const areas = areaEffectsOf(stack, SMOKE_MINE_ENC);
    expect(areas).toHaveLength(1);
    const area = areas[0]!;
    expect(area.origin).toEqual(squareCell(SMOKE_MINE_DEPLOY_CELL.x, SMOKE_MINE_DEPLOY_CELL.y));
    expect(area.shape).toBe("disk");
    expect(area.size).toBe(3);
    expect(area.grants).toBe("soft_cover");
    expect(area.source).toBe("ally");

    // ── Assertion 5 — what headless genuinely cannot see: the area actually RENDERS on the canvas
    // (the same PIXI cloud-fill treatment `smoke-area.e2e.ts` proves for a THROWN grenade's area —
    // this is a MINE-sourced area, the first time this specific creation path reaches the canvas). ──
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAreaEffectCount() ?? 0) > 0, { timeout: 8000 });

    // Damageless by construction (2.1) — no HP moved anywhere, even on the detonator.
    expect(stack.world.resolveEncounter(SMOKE_MINE_ENC).state.combatants.caster!.current.hp).toBe(casterHpBefore);
    expect(stack.world.resolveEncounter(SMOKE_MINE_ENC).state.combatants.ally!.current.hp).toBe(allyHpBefore);

    await page.close();
  }, 45000);

  // The Turret Drones browser leg. The hazard it guards: a deploy clause gated on a bare
  // `resource ms_turret_drones` key that no real spawn ever writes renders the row fireable while
  // the deploy silently no-ops at the table. This drives the whole path end to end — a real
  // Everest's deploy row is fireable off the minted composite action, the 1-pick placement gesture
  // (the SAME generic `activate_sites` mechanism the HEX/Smoke Mine legs prove structurally, so
  // this leg does not re-derive the legal-cell wash) lands a real turret on the board at
  // server-authoritative state, its token mounts on the PIXI canvas, AND the engine's own
  // `affordanceState["ms_turret_drones"].uses` ledger reads 1 consumed afterward.
  test("Turret Drones: the deploy row is fireable off the composite action → arm the 1-pick placement → click a legal cell → a real turret spawns exactly there and renders on the board → the engine's affordanceState ledger reads 1 consumed", async () => {
    const { page, px } = await openBoard(TURRET_ENC, "Turret Drones Deploy");
    const card = await openEquipment(page, "caster"); // pre-ACTIVATED in the seed

    // ── Assertion 1: the deploy row is live, not the greyed advisory "GM adjudicates" row.
    // The row's name is the compendium's `deployables[0].name` ("Turret Drone"), not the system's
    // own name ("Turret Drones") — the same convention Jericho's "Jericho Deployable Cover" row
    // follows (`actionRegistry.ts`'s `deployName ?? itemName` fallback). ──
    const deployRow = labelledRow(card, "Turret Drone");
    await expectLiveRow(deployRow);

    expect(objectCount(stack, TURRET_ENC)).toBe(0); // no turret on the board before the click
    const casterBefore = stack.world.resolveEncounter(TURRET_ENC).state.combatants["caster"];
    if (!casterBefore) throw new Error("caster missing before deploy");
    // The engine's REAL Limited-charge ledger, unspent before the click — the key the deploy
    // clause gates on, never a bare `ms_turret_drones` key.
    expect(casterBefore.current.affordanceState?.[TURRET_SYS]?.uses ?? 0).toBe(0);

    // ── Arm the 1-pick directed placement — the SAME generic `activate_sites` gesture the
    // HEX/Smoke Mine legs above already prove structurally. ──
    await clickMenuRow(deployRow);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const sitesPanel = sitesPanelOf(page);
    const sitesText = async (): Promise<string> => sitesPanel.innerText({ timeout: 1000 }).catch(() => "");
    await waitForHarness(async () => (await sitesText()).includes("1 of 1 section left"), "directed-deploy panel reads 1 of 1 section left on arm", { timeoutMs: 5000 });

    // No other combatant occupies this fixture's board, so every one of the caster's 8 ring
    // neighbours is legal by construction (see {@link turretEncounter}'s own doc) — sanity-check
    // the live wash includes the cell this leg is about to click, without re-deriving the full RAW
    // ring (already independently proven by the Jericho/HEX legs above).
    const readWash = async (): Promise<string[]> => (await page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort();
    const legalCell = { x: 6, y: 5 };
    await waitForHarness(async () => (await readWash()).includes(cellKey(legalCell)), "legal-cell wash includes the cell this leg is about to click", { timeoutMs: 5000 });

    // ── Pick the (single) legal cell — completes the draft in one click (count 1). ──
    const legalPx = px(legalCell);
    await page.mouse.click(legalPx.x, legalPx.y);
    await sitesPanel.waitFor({ state: "detached", timeout: 5000 });

    // ── Assertion 2: FINAL STATE (not the click) — exactly one turret, at EXACTLY the clicked
    // cell, carrying the `deploy_object`-minted composite id and the RAW-exact profile. ──
    await waitForHarness(async () => objectCount(stack, TURRET_ENC) === 1, "the deployed turret drone joins the board", { timeoutMs: 8000 });
    const turret = Object.values(stack.world.resolveEncounter(TURRET_ENC).state.combatants).find((c) => c.kind === "object");
    if (!turret || !turret.pos) throw new Error("deployed turret missing or unplaced");
    expect(turret.id).toBe("caster:turret_drones:0"); // the deploy_object-minted composite id (`${near.id}:${groupId}:0`)
    expect(turret.pos && "x" in turret.pos ? cellKey(turret.pos) : "?").toBe(cellKey(legalCell));
    expect(turret.name).toBe("Turret Drone");
    expect(turret.base.size).toBe(0.5);
    expect(turret.base.maxHp).toBe(5);
    expect(turret.base.evasion).toBe(10);
    expect(turret.base.edef).toBe(10);

    // ── Assertion 3 — what headless genuinely cannot see: the turret's token actually MOUNTS on
    // the PIXI canvas (not just server-authoritative state), the same canvas-render witness the
    // Smoke Mine leg's own Assertion 5 uses above. ──
    const turretId = turret.id;
    await waitForHarness(
      async () => (await page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) !== undefined, turretId)),
      "the deployed turret's token mounts on the PIXI canvas",
      { timeoutMs: 8000 },
    );

    // ── Assertion 4 (the engine-ledger witness) — the deploy consumed exactly ONE of the engine's
    // REAL Limited-charge scene uses. Same pooled `ms_turret_drones` ledger key
    // `turretDronesRealSpawn.test.ts` proves at the engine tier and `turret-attack.test.ts` at the CLI
    // tier — never a bare `ms_turret_drones` key. ──
    const casterAfter = stack.world.resolveEncounter(TURRET_ENC).state.combatants["caster"];
    if (!casterAfter) throw new Error("caster missing after deploy");
    expect(casterAfter.current.affordanceState?.[TURRET_SYS]?.uses).toBe(1);

    await page.screenshot({ path: TURRET_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[deployables] Turret Drones deployed board screenshot → ${TURRET_SHOT}`);

    await page.close();
  }, 45000);

  // The drone deploy rail (`ll1-drones` 2.1): the Hive Drone row arms the same 1-pick `activate_sites`
  // gesture, but its wash is the Sensors-and-line-of-sight set, not the adjacent ring. The cells are
  // hand-picked from the fixture's geometry (see `HIVE_ENC`), never derived with a rules helper.
  test("Hive Drone: the deploy wash reaches the Sensors edge, stops one past it and behind a wall; a click at the edge lands a drone there", async () => {
    const { page, px } = await openBoard(HIVE_ENC, "Hive Drone Deploy");
    const card = await openEquipment(page, "caster");
    const deployRow = labelledRow(card, "Hive Drone");
    await expectLiveRow(deployRow);
    await clickMenuRow(deployRow);
    await targetingBanner(page).waitFor({ timeout: 8000 });

    const readWash = async (): Promise<string[]> => (await page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort();
    const edge = { x: 13, y: 5 };
    await waitForHarness(async () => (await readWash()).includes(cellKey(edge)), "the wash reaches the Sensors-10 edge", { timeoutMs: 5000 });
    const wash = new Set(await readWash());
    expect(wash.has(cellKey({ x: 4, y: 5 }))).toBe(true); // adjacent is still in Sensors
    expect(wash.has(cellKey({ x: 14, y: 5 }))).toBe(false); // one past Sensors
    expect(wash.has(cellKey({ x: 0, y: 5 }))).toBe(false); // in range, behind the wall
    expect(wash.has(cellKey(HIVE_CASTER_POS))).toBe(false); // the carrier's own cell

    const edgePx = px(edge);
    await page.mouse.click(edgePx.x, edgePx.y);
    await sitesPanelOf(page).waitFor({ state: "detached", timeout: 5000 });

    const droneId = "caster:hive_drone:0";
    await waitForHarness(async () => stack.world.resolveEncounter(HIVE_ENC).state.combatants[droneId] !== undefined, "the hive drone joins the board", { timeoutMs: 8000 });
    const drone = stack.world.resolveEncounter(HIVE_ENC).state.combatants[droneId]!;
    expect(drone.kind).toBe("drone");
    expect(drone.pos && "x" in drone.pos ? cellKey(drone.pos) : "?").toBe(cellKey(edge));
    expect(drone.deployedFrom).toEqual({ combatantId: "caster", entryId: HIVE_SYS, itemKey: "system:0" });
    await waitForHarness(
      async () => (await page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) !== undefined, droneId)),
      "the hive drone's token mounts on the PIXI canvas",
      { timeoutMs: 8000 },
    );
    await page.screenshot({ path: HIVE_SHOT, fullPage: false });
    await page.close();
  }, 45000);

  /**
   * Open a unit's sheet by double-clicking its token (PLAY's sheet is the unit panel, expanded). A
   * placed mine is `kind: "deployable"` and falls to `InspectorBody`'s generic body.
   */
  async function openUnitPanel(args: { page: Awaited<ReturnType<typeof stack.newPage>>; px: (a: { x: number; y: number }) => { x: number; y: number }; unitId: string; cell: { x: number; y: number } }) {
    return openUnitSheet(args.page, args.unitId, { at: args.px(args.cell) });
  }

  test("Thermite Charge (pilot gear): the on-foot pilot's Gear menu row deploys a real remote-only mine → double-clicking the MINE's own token opens its inspector with a deployer-scoped DETONATE control → clicking it lands a real detonation on authoritative state", async () => {
    const { page, px } = await openBoard(THERMITE_ENC, "Thermite Detonate");
    // ── Assertion 1: the pilot-gear row on the pilot's command menu (Gear) is a REAL fire button,
    // named off the compendium's `deployables[0].name` ("Thermite Charge"), not the advisory greyed
    // "GM adjudicates" row. An unresolvable entry surfaces instead as a raw composite id. ──
    const menu = await menuAction(page, "warbler", ["Gear"]);
    const gear = menuCard(menu, "equipment");
    await gear.waitFor({ timeout: 8000 });
    expect((await menu.locator(".tcm-turn-line").innerText()).trim()).toBe("YOUR TURN"); // pre-ACTIVATED in the seed
    const row = gear.locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: "Thermite Charge" }) });
    await expectLiveRow(row);
    expect(mineCount(stack, THERMITE_ENC)).toBe(0); // nothing placed yet

    // ── Arm the 1-pick directed placement (the SAME generic `activate_sites` gesture the HEX/
    // Smoke Mine/Turret legs above already prove structurally — this leg does not re-derive the
    // wash, only sanity-checks the ONE cell it's about to click is offered). ──
    await clickMenuRow(row);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const sitesPanel = sitesPanelOf(page);
    const sitesText = async (): Promise<string> => sitesPanel.innerText({ timeout: 1000 }).catch(() => "");
    await waitForHarness(async () => (await sitesText()).includes("1 of 1 section left"), "directed-deploy panel reads 1 of 1 section left on arm", { timeoutMs: 5000 });
    const readWash = async (): Promise<string[]> => (await page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort();
    await waitForHarness(async () => (await readWash()).includes(cellKey(THERMITE_MINE_CELL)), "legal-cell wash includes the cell this leg is about to click", { timeoutMs: 5000 });

    // ── Click the legal cell — completes the 1-pick draft. ──
    const minePx = px(THERMITE_MINE_CELL);
    await page.mouse.click(minePx.x, minePx.y);
    await sitesPanel.waitFor({ state: "detached", timeout: 5000 });

    // ── Assertion 2: FINAL STATE shows exactly one new mine, at exactly the clicked cell,
    // concealed, remote-triggered, attributed to Warbler, carrying the authored RAW payload —
    // the same shape 2.3's entry test pins for the SHIPPED overlay, observed here through the
    // real deploy gesture instead. ──
    await waitForHarness(async () => mineCount(stack, THERMITE_ENC) === 1, "the deployed Thermite Charge mine joins the board", { timeoutMs: 8000 });
    const mine = Object.values(stack.world.resolveEncounter(THERMITE_ENC).state.combatants).find((c) => c.mineProfile !== undefined);
    if (!mine || !mine.pos) throw new Error("deployed mine missing or unplaced");
    const mineCell = mine.pos && "x" in mine.pos ? { x: mine.pos.x, y: mine.pos.y } : null;
    expect(mineCell && cellKey(mineCell)).toBe(cellKey(THERMITE_MINE_CELL));
    expect(mine.concealed).toBe(true);
    expect(mine.mineProfile).toMatchObject({
      armed: false, // mid-turn deployer — arms at Warbler's own turn-end, not yet
      burstRadius: 1,
      damage: 3,
      damageType: "energy",
      ap: true,
      objectDamage: 10,
      saveAxis: "engineering",
      saveDc: 11, // level-2 Warbler: 10 + grit(1) — pre-flighted, see the `diceFor` comment above
      deployedBy: "warbler",
      trigger: "remote",
    });

    // ── Assertion 3: the mine's token actually MOUNTS on the PIXI canvas — what headless
    // genuinely cannot see (mirrors the HEX/Smoke Mine/Turret legs' own canvas-render witness). ──
    await waitForHarness(
      async () => await page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) !== undefined, mine.id),
      "the deployed mine's token mounts on the PIXI canvas",
      { timeoutMs: 8000 },
    );

    // ── Assertion 4 (the NEW seam this leg exists for) — double-clicking the mine's OWN token
    // opens its OWN sheet (the unit panel, expanded: the generic `InspectorBody` fallback — a
    // `deployable`-kind combatant, no bespoke control surface the way NPC/mech/pilot get one),
    // and it carries a real, deployer-scoped DETONATE button — `MineDetonateControl`
    // (`CombatWindows.tsx`), rendered because this GM client's `canControl` reads true on the
    // mine (its `controllerSlotId` is frozen to Warbler's own owner slot at deploy time, and a
    // GM's `canControl` is unconditionally true regardless). ──
    const minePanel = await openUnitPanel({ page, px, unitId: mine.id, cell: THERMITE_MINE_CELL });
    const detonateBtn = minePanel.locator("button.cw-mine-detonate-btn", { hasText: "DETONATE" });
    await detonateBtn.waitFor({ timeout: 8000 });

    // ── Positive witness BOTH characters the blast will catch are at full HP before the click —
    // establishes the window the post-click damage reads mean something in. Warbler's 7 is the
    // real, computed on-foot pilot HP (level 2, `compute()`'s pilot combat stats) — not hand-typed
    // by this fixture, mirroring `thermiteTarget`'s hand-built 10 only for the bystander mech. ──
    expect(stack.world.resolveEncounter(THERMITE_ENC).state.combatants["target"]!.current.hp).toBe(10);
    expect(stack.world.resolveEncounter(THERMITE_ENC).state.combatants["warbler"]!.current.hp).toBe(7);

    // ── THE CLICK — the actual rendered button, not a programmatically-built intent. ──
    await detonateBtn.click();

    // ── Assertion 5: FINAL STATE — the mine is spent (removed) and BOTH characters inside its
    // Burst 1 took the exact, scripted-dice-deterministic outcome for their own save — the target
    // AND the deployer, Warbler, who deployed adjacent to itself and is caught in its own blast
    // (friendly fire, no same-side exemption — see the `diceFor` comment above for why this is
    // structural, not a fixture oversight):
    //   - `target` (scripted d20 `1`, save bonus 0): FAILS the DC-11 Engineering save — full,
    //     un-halved, AP (armor-bypassing) 3 Energy damage, 10 → 7.
    //   - `warbler` (scripted d20 `10`, save bonus 1 — its own frozen `base.saveBonus`, grit; see
    //     the `diceFor` comment above for why this is NOT `base.save`/11): total 11 PASSES the
    //     SAME DC-11 save (>= is the pass rule) — half, rounded up, Energy AP damage, 7 → 5.
    // Both rolls are controlled here, so neither outcome is approximate. ──
    await waitForHarness(async () => mineCount(stack, THERMITE_ENC) === 0, "the detonated mine is removed from the board", { timeoutMs: 8000 });
    expect(mineCount(stack, THERMITE_ENC)).toBe(0);
    await waitForHarness(
      async () => stack.world.resolveEncounter(THERMITE_ENC).state.combatants["target"]!.current.hp === 7,
      "the target's HP lands at exactly 7 (10 - 3, failed save)",
      { timeoutMs: 8000 },
    );
    expect(stack.world.resolveEncounter(THERMITE_ENC).state.combatants["target"]!.current.hp).toBe(7);
    await waitForHarness(
      async () => stack.world.resolveEncounter(THERMITE_ENC).state.combatants["warbler"]!.current.hp === 5,
      "Warbler's own HP lands at exactly 5 (7 - 2, passed save halves the 3 damage, rounded up) — the deployer catches its own blast",
      { timeoutMs: 8000 },
    );
    expect(stack.world.resolveEncounter(THERMITE_ENC).state.combatants["warbler"]!.current.hp).toBe(5);

    await page.screenshot({ path: THERMITE_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[deployables] Thermite Charge detonated board screenshot → ${THERMITE_SHOT}`);

    await page.close();
  }, 45000);
});
