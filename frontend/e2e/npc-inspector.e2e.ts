/**
 * Flow — the **NPC control surface**. It boots a seeded encounter with one **real, placed NPC** spawned
 * from the v3 fixture pack (`Ace`, a striker, deployed at tier 2 via the production `deployNpc` →
 * `spawnNpc` path) AND serves that same `.lcp` over the world-packs channel (so the browser's live
 * compendium resolves the NPC's class/role line). It then logs in as the GM, drives the canonical
 * `/combat/$encounterId` surface, double-clicks the NPC token, and asserts `NpcInspectorBody`
 * (`.unit-sheet-control`) renders:
 *
 *   - **kind-gating** — an NPC opens the `.unit-sheet-control` control surface, NOT the generic inspector body; the
 *     window titlebar reads "NPC · {name}".
 *   - **data-driven identity** — *this* NPC's real name (`Ace`), its class · role (`Ace · striker`,
 *     resolved from the served pack via `sourceRef`), its `T2` tier badge, and its real frozen base
 *     stats (EVA 15 / E-DEF 8 / SPD 6 / ARM 0 / SAVE 12).
 *   - **structure** — the sheet keeps only the REACTION column (in the loadout's `.unit-sheet-loadout-side`); every
 *     other action is the token command menu's (`npc-command-menu` 3.2), NOT the generic `InspectorActionBar`;
 *     the unit sheet's `.unit-sheet-vital` vitals (`.unit-sheet-step`), NOT `TrackBar`; read-only condition
 *     chips; per-action ⓘ tooltips (no inline blurb); and exactly ONE activate affordance.
 *   - **deferred mechanics are reference-only** — Ace's real v3 stat block carries a heatcap (8), so the
 *     HEAT vital + EXPOSED cell render (a real per-class value, never a faked bar — an NPC with NO
 *     heatcap, `maxHeat` omitted, would omit both instead); the REACTION column's Overwatch is a live
 *     button, and the command menu lists the other thirteen NPC actions, every one available.
 *
 * A second, templated Ace (Veteran + its own "Parting Gift" optional pick, the same `deployNpc` path
 * the picker's config panel drives) is seeded alongside the first at (6, 4), so a second test in this
 * SAME describe — reusing the one stack, not a second `bootStack` — proves the inspector renders the
 * template badge AND the granted advisory action row, now a Features row on the command menu greyed
 * "GM adjudicates" (no authored `npc_feature` overlay exists), never a fake live affordance.
 *
 * A third, plain Ace is seeded at (8, 4) with its real "SSC Flight System" (a pure-display System — no
 * `actions[]`/`bonuses[]`) pre-marked destroyed directly on `current.resources` — no command destroys
 * an item outside a live System Trauma roll, so the fixture seeds the marker the same way the domain
 * tests do — proving the loadout row's `is-destroyed` class and its DESTROYED pill render for real
 * in the browser, turn-state-independently (the loadout always renders regardless of activation).
 *
 * The first test also opens `npc1`'s command menu on Attack → Skirmish and asserts its mount rows
 * list the frozen weapons. With no `optionalFeatureIds`, `deployNpc`/`composeNpcFeatures` freeze only a
 * class's `base: true` npc_features (`spawn.ts`'s `resolveOriginFeatures`/`chosenInFlagOrder`) — of
 * Ace's two Weapon-type features only Missile Launcher carries `base: true` (Missile Swarm sits in the
 * unpicked optional pool). `npc1` deliberately picks `optionalFeatureIds:
 * ["npcf_missile_swarm_ace"]` so BOTH freeze into `base.weapons`, proving both effect-line sides in
 * one Skirmish card: Missile Launcher at "Range 10, Blast 1" beside Missile Swarm.
 *
 * The third test also asserts the loadout's shape (`unit-sheet-redesign` 4.3–4.4). The same
 * `base: true` gate leaves Ace with TWO non-weapon base features: SSC Flight System, a System row
 * (`SYS`) in TRAITS · SYSTEMS · TECH, and Barrel Roll, a read-only Reaction row (`RCT`) under the
 * REACTION column, with its RECHARGE tag and CHARGED pill. A row's rule text opens on click. A
 * fourth, hand-built, featureless NPC at (10, 4) (`base.npcFeatures` omitted) proves the TRAITS ·
 * SYSTEMS · TECH group is absent — not rendered-but-empty — for a combatant with no features.
 *
 * **On-canvas konva double-clicks ARE driven here:** Konva has no per-token DOM node, so the test
 * computes the token's screen pixel from the board's one-time centred view and dispatches a real
 * OS-level `mouse.dblclick`. SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  destroyedItemResourceKey,
  emptyEncounter,
  gridExtent,
  squareCell,
  TRAMPLING_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { randomDiceSource, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, resolveChrome, waitFor, waitForAppBoot, readCoreRulebookSidecar } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, closeUnitSheet, gotoStage, loginAsGm, menuAction, menuCard, openUnitSheet, roundReadout, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "hostiles";
// Portable, gitignored destination (`frontend/e2e/artifacts.ts`). Don't point this at a checked-in
// path: a live wall clock in the rendered UI rewrites the PNGs with a 6-10% byte delta on EVERY run
// even when the flow passes, and nothing ever diffs them — so a committed "baseline" is pure noise
// every integrator has to `git checkout --` away.
const SHOT_DIR = process.env.NPC_SHOT_DIR ?? shotDir();
const NPC_INSPECTOR_SHOT = process.env.NPC_INSPECTOR_SHOT ?? `${SHOT_DIR}/npc-inspector.png`;
const NPC_INSPECTOR_DESTROYED_SHOT = process.env.NPC_INSPECTOR_DESTROYED_SHOT ?? `${SHOT_DIR}/npc-inspector-destroyed.png`;

const NPC_PACK_PATH = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");
const NPC_TIER = 2 as const;
/** The first NPC class in the sorted v3 fixture — a fixed, real spawn target the assertions key on. */
const EXPECTED_NAME = "Ace";
const EXPECTED_ROLE = "striker";
/** A couple of GM-applied conditions so the read-only chip styling renders (matches the prototype). */
const SEED_STATUSES = ["lock on", "impaired"] as const;

/** The real NPC content pack (33 `npc_class` entries), served over the world-packs channel. */
function npcPack(): WorldPackBytes {
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(NPC_PACK_PATH)) };
}

/** The second (templated) NPC's board cell — far enough from (4, 4) that the two tokens never overlap. */
const TEMPLATED_CELL = { x: 6, y: 4 } as const;
/** The third (destroyed-gear) NPC's board cell — non-overlapping with the other two. */
const DESTROYED_CELL = { x: 8, y: 4 } as const;
/** The fourth (raw, featureless) NPC's board cell — non-overlapping with the other three. */
const FEATURELESS_CELL = { x: 10, y: 4 } as const;
const FEATURELESS_NAME = "Bare Hostile";

/** A hand-built, featureless NPC combatant (mirrors `skirmish-hud.e2e.ts`'s `npcTarget` helper) —
 * `base.npcFeatures` is omitted entirely, so the loadout has no TRAITS · SYSTEMS · TECH group. */
function featurelessNpc(args: { id: string; name: string; x: number; y: number }): Combatant {
  const { id, name, x, y } = args;
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * A 12×12 square encounter with THREE real, placed NPCs (the v3 fixture's first sorted class, Ace):
 * a plain one at (4, 4), tier 2; a SECOND, templated one at (6, 4) — Ace + the Veteran template +
 * Veteran's own "Parting Gift" optional pick, via the exact same `deployNpc` path the picker's
 * config panel drives, so the templated-badge/granted-row proof reuses this ONE stack instead of
 * paying for a second `bootStack` (backend + browser) in the same file; and a THIRD, plain one at
 * (8, 4) whose real "SSC Flight System" (a pure-display System — no `actions[]`/`bonuses[]`, so a
 * destroyed marker is its ENTIRE mechanical footprint) is pre-marked destroyed directly on
 * `current.resources`. The DESTROYED tag is a per-encounter runtime marker with no dedicated
 * command, so a fixture seeds it the way the domain tests do, rather than driving an actual System
 * Trauma roll end-to-end through the browser.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);
  const option = npcDeployOptions(compendium)[0];
  if (!option) throw new Error("v3 fixture resolved zero npc_class entries");
  if (option.name !== EXPECTED_NAME) throw new Error(`fixture drift: expected first NPC "${EXPECTED_NAME}", got "${option.name}"`);

  let s = emptyEncounter(ENCOUNTER_ID, "Hostiles", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployNpc({
    actorId: "gm",
    npcClass: option.npcClass,
    tier: NPC_TIER,
    compendium,
    combatantId: "npc1",
    // Deliberately pick Missile Swarm (base: null → optional pool) alongside npc1's `base: true`
    // Missile Launcher, so the Skirmish chooser proof below can assert BOTH effect-line sides
    // in one on-turn NPC: Launcher's empty effect (no `.skirmish-hud-wpn-effect`) and Swarm's real
    // effect text (renders one). Doesn't touch npc2/npc3's own deploys.
    optionalFeatureIds: ["npcf_missile_swarm_ace"],
  });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "npc1", to: { grid: "square", x: 4, y: 4 } })).state;
  for (const status of SEED_STATUSES) {
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: "gm", combatantId: "npc1", status })).state;
  }
  // Open the round on the NPC side so the NPC is `ready` and its first action legally starts its turn. A fresh
  // round opens players-first (`openingSide(null) === "pc"`), and `activate_unit` is hard-gated to the
  // active side — so a lone-NPC encounter sits on the PC's turn and the NPC can't self-activate. The
  // `set_activation` GM override sets the whole `ActivationState` (`round` + `reactions` + the
  // discriminated `turn`) to the NPC side with `turn` idle — Ace stays OFF-turn (the off-turn column
  // assertions still hold) until its first action starts its turn through the pre-activation fold.
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: { round: s.activation.round, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 } })).state;

  // The second, templated NPC — same class, Veteran template + its own "Parting Gift" optional
  // pick, at a non-overlapping cell.
  const templated = deployNpc({
    actorId: "gm",
    npcClass: option.npcClass,
    tier: NPC_TIER,
    compendium,
    templateIds: ["npct_veteran"],
    optionalFeatureIds: ["npcf_parting_gift_veteran"],
    combatantId: "npc2",
  });
  if (!templated.ok) throw new Error(templated.error);
  s = unwrap(applyEncounter(s, templated.value)).state;
  s = unwrap(
    applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "npc2", to: { grid: "square", x: TEMPLATED_CELL.x, y: TEMPLATED_CELL.y } }),
  ).state;

  // The third, plain NPC — same class, no template, at a non-overlapping cell, with its real
  // "SSC Flight System" pre-marked destroyed.
  const destroyedTarget = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: NPC_TIER, compendium, combatantId: "npc3" });
  if (!destroyedTarget.ok) throw new Error(destroyedTarget.error);
  s = unwrap(applyEncounter(s, destroyedTarget.value)).state;
  s = unwrap(
    applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "npc3", to: { grid: "square", x: DESTROYED_CELL.x, y: DESTROYED_CELL.y } }),
  ).state;
  const npc3 = s.combatants["npc3"];
  const flightSystem = npc3?.base.npcFeatures?.find((f) => f.name === "SSC Flight System");
  if (!flightSystem?.instanceId) throw new Error("fixture drift: Ace's SSC Flight System has no equippedSystems twin instanceId");
  // No dedicated command destroys an item outside a live System Trauma roll — the destroyed marker
  // is a plain `current.resources` entry (`isItemDestroyed`'s own contract), so a fixture seeds it
  // directly on the built `EncounterState`, exactly like `packages/domain`'s own reducer tests do.
  s = {
    ...s,
    combatants: {
      ...s.combatants,
      npc3: { ...npc3!, current: { ...npc3!.current, resources: { [destroyedItemResourceKey(flightSystem.instanceId)]: 1 } } },
    },
  };

  // A fourth, hand-built, featureless NPC (2.2's absence proof) — `base.npcFeatures` omitted entirely,
  // at a non-overlapping cell, proving the features group doesn't render at all for such a combatant.
  s = unwrap(
    applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: featurelessNpc({ id: "npc4", name: FEATURELESS_NAME, x: FEATURELESS_CELL.x, y: FEATURELESS_CELL.y }) }),
  ).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app NPC inspector (npc-control-panel-redesign Phase 4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      packs: [npcPack()],
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("double-clicking a real NPC token opens the redesigned NPC control surface (prototype design language)", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default

      // Capture the one-time board centring (CombatStage computes it once in this PLAY layout).
      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const tokenX = wrap.x + view.x + 4 * CELL + CELL / 2;
      const tokenY = wrap.y + view.y + 4 * CELL + CELL / 2;

      // Double-click the NPC token → its sheet: the unit panel, expanded.
      // KIND-GATING: it's the dedicated NPC control surface (`.unit-sheet-control`), not the generic body.
      const npc = await openUnitSheet(page, "npc1", { at: { x: tokenX, y: tokenY } });
      await npc.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

      // DATA-DRIVEN IDENTITY (the unit sheet's header): real name + class·role (resolved from the
      // served pack) + the T{n} tier badge + the HOSTILE tag.
      // (`.unit-sheet-name` is CSS-uppercased, so `innerText` reads "ACE" — compare case-insensitively.)
      expect((await npc.locator(".unit-sheet-name").innerText()).toLowerCase()).toBe(EXPECTED_NAME.toLowerCase());
      await npc.locator(".unit-sheet-kindline").waitFor({ timeout: 10000 }); // renders only when the pack resolves
      const classRole = (await npc.locator(".unit-sheet-kindline").innerText()).toLowerCase();
      expect(classRole).toContain(EXPECTED_NAME.toLowerCase());
      expect(classRole).toContain(EXPECTED_ROLE);
      expect(await npc.locator(".unit-sheet-tier").innerText()).toBe(`T${NPC_TIER}`);
      expect(await npc.locator(".unit-sheet-side").innerText()).toBe("HOSTILE");

      // Real frozen base stats — the mini-stat grid mirrors the spawned base, NOT the prototype's numbers.
      const statText = await npc.locator(".unit-sheet-stats:not(.is-hase)").innerText();
      for (const v of ["15", "8", "6", "0", "12"]) expect(statText).toContain(v); // EVA/E-DEF/SPD/ARM/SAVE
      for (const label of ["EVA", "E-DEF", "SPD", "ARM", "SAVE"]) expect(statText).toContain(label);

      // NEVER the prototype's hardcoded NPC anywhere on the surface.
      expect(await npc.locator("text=VESPER-9").count()).toBe(0);

      // ── STRUCTURE ────────────────────────────────────────────────────────────────────────────────
      // The sheet keeps only the REACTION column (`npc-command-menu` 3.2), in the loadout's side
      // column (`unit-sheet-redesign` 4.4): its other actions are the command menu's (checked
      // below), and there is no generic InspectorActionBar.
      expect(await npc.locator(".unit-sheet-loadout-side .unit-sheet-col").count()).toBe(1);
      expect(await npc.locator(".unit-sheet-col").count()).toBe(1);
      const colTitles = await npc.locator(".unit-sheet-col-title").allInnerTexts();
      expect(colTitles.map((t) => t.trim().toUpperCase())).toEqual(["REACTION"]);
      // The economy folded into the column header: the REACTION column carries its readout.
      expect(await npc.locator(".unit-sheet-col-avail").count()).toBe(1);

      // The unit sheet's vitals (`.unit-sheet-vital` + `.unit-sheet-step`), NOT the generic `TrackBar`.
      // Ace's real v3 stat block carries a heatcap (8) → two vitals (HP + HEAT), so four stepper buttons.
      expect(await npc.locator(".unit-sheet-vital").count()).toBe(2);
      expect(await npc.locator(".unit-sheet-step").count()).toBe(4);
      // An NPC's HASE row, frozen at spawn: the GM rolls its saves from it.
      const haseText = await npc.locator(".unit-sheet-stats.is-hase").innerText();
      for (const label of ["HULL", "AGILITY", "SYSTEMS", "ENGINEERING"]) expect(haseText).toContain(label);
      expect(await npc.locator('.unit-sheet-stats.is-hase button[aria-label^="roll "]').count()).toBe(4);

      // Read-only condition chips (the GM-applied statuses; status authoring stays in EDIT).
      const chips = (await npc.locator(".unit-sheet-status").allInnerTexts()).map((t) => t.trim().toLowerCase());
      for (const s of SEED_STATUSES) expect(chips).toContain(s);

      // No activate affordance off-turn (`token-command-menu` 2c removed ACTIVATE TURN; the duplicate
      // system-Activate is gone too): the NPC's first action starts its turn.
      expect(await npc.locator(".unit-sheet-activate").count()).toBe(0);
      // No leaked generic action bar: its Activate system button and Skirmish button (the
      // InspectorActionBar tells) are absent from the NPC surface.
      expect(await npc.locator(".cw-actionbar").count()).toBe(0);

      // Exposed has no cell of its own any more: the status chip and the HEAT fill's tone carry it. Ace
      // isn't Exposed, so its HEAT fill is the plain heat tone. The REACTION column's one row,
      // Overwatch, is a live button; the other thirteen NPC actions are the command menu's (below).
      expect(await npc.locator('[data-vital="heat"] .unit-sheet-bar-fill.is-heat').count()).toBe(1);
      expect(await npc.locator(".unit-sheet-arow.is-pending").count()).toBe(0);
      expect(await npc.locator(".unit-sheet-arow.is-live button.unit-sheet-arow-take").count()).toBe(1);

      // Action descriptions live ONLY in the ⓘ tooltip.
      const tips = await npc.locator(".unit-sheet-arow-tip").count();
      expect(tips).toBeGreaterThan(0);

      // The ready NPC's REACTION column is lit through the pre-activation preview (OPEN, not
      // dimmed). Nothing has been sent, so the server still has nobody acting.
      expect(await npc.locator(".unit-sheet-col.is-unavail").count()).toBe(0);
      expect(stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.turn.phase).toBe("idle");
      const avails = (await npc.locator(".unit-sheet-col-avail").allInnerTexts()).map((t) => t.trim().toUpperCase());
      expect(avails).toEqual(["OPEN"]);

      // ── Screenshot the now-on-turn panel ─────────────────────────────────────────────────────────
      await npc.scrollIntoViewIfNeeded();
      await npc.screenshot({ path: NPC_INSPECTOR_SHOT });
      // eslint-disable-next-line no-console
      console.log(`[npc-inspector] redesigned NPC panel screenshot (${EXPECTED_NAME}, tier ${NPC_TIER}) → ${NPC_INSPECTOR_SHOT}`);

      // Hovering an ⓘ shows the RAW blurb in the portalled tooltip (no inline description anywhere else).
      // Overwatch is the REACTION column's row → its blurb names the threat-range trigger.
      const overwatchTip = npc
        .locator(".unit-sheet-arow", { hasText: "Overwatch" })
        .locator(".unit-sheet-arow-tip");
      await overwatchTip.hover();
      await page.locator(".be-tip", { hasText: /threat range/i }).waitFor({ timeout: 5000 });

      // ── The command menu carries the other thirteen NPC actions, every one available ──────────
      // The sheet was opened before the menu showed, so it may cover the menu: close it first.
      await closeUnitSheet(page);
      const expected: Record<string, string[]> = {
        Attack: ["Skirmish", "Barrage", "Ram", "Grapple", "Improvised Attack"],
        Hack: ["Quick Tech", "Full Tech"],
        Maneuver: ["Boost", "Hide", "Search", "Prepare", "Disengage"],
        System: ["Stabilize"],
      };
      for (const [group, labels] of Object.entries(expected)) {
        const menu = await menuAction(page, "npc1", [group]);
        const card = menuCard(menu);
        for (const label of labels) {
          const row = card.locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: new RegExp(`^\\s*${label}\\s*$`) }) });
          expect(await row.count()).toBe(1);
          expect(await row.getAttribute("aria-disabled")).toBeNull();
        }
      }

      // ── 2.1: Attack → Skirmish lists Ace's frozen weapons on its mount rows ────────────────────
      // npc1 is still ready: drilling sends nothing. `npc1`'s deploy picks
      // `optionalFeatureIds: ["npcf_missile_swarm_ace"]`, so BOTH Missile Launcher (`base: true`)
      // and Missile Swarm (optional) freeze into `base.weapons`, each its own mount.
      const menu = await menuAction(page, "npc1", ["Attack", "Skirmish"]);
      const skirmish = menuCard(menu, "skirmish");
      await skirmish.waitFor({ timeout: 8000 });
      expect(await skirmish.locator(".tcm-weapon").count()).toBe(2);
      const launcher = skirmish.locator(".tcm-weapon", { hasText: "Missile Launcher" });
      expect((await launcher.locator(".tcm-stats").textContent())?.toUpperCase()).toContain("RANGE 10, BLAST 1");
      expect(await skirmish.locator(".tcm-weapon", { hasText: "Missile Swarm" }).count()).toBe(1);
      expect(stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.turn.phase).toBe("idle");
    } finally {
      await page.close();
    }
  }, 30000);

  test("a templated NPC's inspector shows the template badge + a granted advisory action row (npc-deploy-composition Phase 3)", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 });

      // Same one-time board-centring technique as the test above, but targeting the SECOND
      // (templated) NPC's cell.
      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const tokenX = wrap.x + view.x + TEMPLATED_CELL.x * CELL + CELL / 2;
      const tokenY = wrap.y + view.y + TEMPLATED_CELL.y * CELL + CELL / 2;

      const npc = await openUnitSheet(page, "npc2", { at: { x: tokenX, y: tokenY } });
      await npc.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

      // The template badge, resolved off `Combatant.templateIds` against the served pack.
      await npc.locator(".unit-sheet-tmpl").first().waitFor({ timeout: 10000 });
      expect((await npc.locator(".unit-sheet-tmpl").innerText()).toLowerCase()).toContain("veteran");

      // The granted advisory action row — Parting Gift's Self-Destruct action folds in via
      // `base.affordances` + `enumerateActions` — is a Features row on the command menu, greyed
      // "GM adjudicates" (no authored `npc_feature` overlay exists): display truth, never a fake liveness.
      await closeUnitSheet(page);
      const menu = await menuAction(page, "npc2", ["Features"]);
      const grantedRow = menuCard(menu, "equipment").locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: "Self-Destruct" }) });
      expect(await grantedRow.count()).toBe(1);
      expect(await grantedRow.getAttribute("aria-disabled")).toBe("true");
      expect((await grantedRow.locator(".tcm-sub").textContent()) ?? "").toContain("GM adjudicates");
    } finally {
      await page.close();
    }
  }, 30000);

  test("an NPC with a destroyed System feature shows a DESTROYED tag on that feature's row (npc-gear-destruction Phase 3)", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 });

      // Same one-time board-centring technique, targeting the THIRD (destroyed-gear) NPC's cell.
      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const tokenX = wrap.x + view.x + DESTROYED_CELL.x * CELL + CELL / 2;
      const tokenY = wrap.y + view.y + DESTROYED_CELL.y * CELL + CELL / 2;

      const npc = await openUnitSheet(page, "npc3", { at: { x: tokenX, y: tokenY } });
      await npc.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

      // The loadout always renders regardless of turn state — the destroyed marker is a static
      // display fact, so no ACTIVATE/turn dance is needed. Each feature is a loadout row
      // (`unit-sheet-redesign` 4.3): a kind tag, its tags and state pills, and its rule text on click.
      const rowNamed = (scope: typeof npc, name: string) => scope.locator(".unit-sheet-lrow", { has: page.locator(".unit-sheet-lrow-label", { hasText: new RegExp(`^${name}$`) }) });
      const flightRow = rowNamed(npc, "SSC Flight System");
      await flightRow.waitFor({ timeout: 10000 });
      expect(await flightRow.getAttribute("class")).toContain("is-destroyed");
      // The DESTROYED pill is on the row (at a glance), not hidden in its rule text.
      expect((await flightRow.locator(".unit-sheet-pill.is-warn").innerText()).toUpperCase()).toBe("DESTROYED");

      // GROUND TRUTH, verified live: with no `optionalFeatureIds`, only Ace's `base: true`
      // npc_features spawn (same gate as 2.1 above) — SSC Flight System (System), Barrel Roll
      // (Reaction) and Missile Launcher (a Weapon, first in the WEAPONS group).
      expect((await flightRow.locator(".unit-sheet-kind").innerText()).trim()).toBe("SYS");
      expect(await rowNamed(npc.locator(".unit-sheet-lgroup").first(), "Missile Launcher").count()).toBe(1);
      // Barrel Roll is a reaction feature: a read-only row under the REACTION column.
      const barrelRow = rowNamed(npc.locator(".unit-sheet-loadout-side"), "Barrel Roll");
      await barrelRow.waitFor({ timeout: 10000 });
      expect(await barrelRow.getAttribute("class")).not.toContain("is-destroyed");
      expect((await barrelRow.locator(".unit-sheet-kind").innerText()).trim()).toBe("RCT");
      // Barrel Roll carries tg_recharge: its row states the target and whether it is charged.
      expect(await barrelRow.locator(".unit-sheet-ltag", { hasText: /^RECHARGE \d\+$/ }).count()).toBe(1);
      expect(await barrelRow.locator(".unit-sheet-pill", { hasText: /^CHARGED$/ }).count()).toBe(1);

      // Rule text is closed until the row is clicked: "can fly" is NOT inline in the loadout…
      expect((await npc.locator(".unit-sheet-loadout").innerText()).toLowerCase()).not.toContain("can fly");
      // …and a click on the SSC Flight System row opens it. Destruction never hides the RAW rule
      // text, only marks it.
      await flightRow.locator("button.unit-sheet-lrow-head").click();
      await flightRow.locator(".unit-sheet-lrow-text", { hasText: /can fly/i }).waitFor({ timeout: 5000 });

      await npc.scrollIntoViewIfNeeded();
      await npc.screenshot({ path: NPC_INSPECTOR_DESTROYED_SHOT });
      // eslint-disable-next-line no-console
      console.log(`[npc-inspector] destroyed-gear panel screenshot (${EXPECTED_NAME}, tier ${NPC_TIER}) → ${NPC_INSPECTOR_DESTROYED_SHOT}`);
    } finally {
      await page.close();
    }
  }, 30000);

  test("a raw, featureless NPC opens the control surface with no feature stat block (2.2 absence proof)", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 });

      // Same one-time board-centring technique, targeting the FOURTH (featureless) NPC's cell.
      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const tokenX = wrap.x + view.x + FEATURELESS_CELL.x * CELL + CELL / 2;
      const tokenY = wrap.y + view.y + FEATURELESS_CELL.y * CELL + CELL / 2;

      const npc = await openUnitSheet(page, "npc4", { at: { x: tokenX, y: tokenY } });
      await npc.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

      // `base.npcFeatures` was omitted entirely on this raw combatant, so the loadout has no
      // TRAITS · SYSTEMS · TECH group, unlike Ace's. The REACTION column is the positive witness
      // that the loadout itself rendered.
      await npc.locator(".unit-sheet-loadout-side .unit-sheet-col.is-react").waitFor({ timeout: 10000 });
      expect(await npc.locator('.unit-sheet-lgroup[aria-label="traits · systems · tech"]').count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30000);
});

// ── Phase 6.3 (npc-features-fielded-roster) — Charge's live row + the direction-prompt round
// trip through PromptModal ──────────────────────────────────────────────────────────────────

/** The floating resolution-prompt window (generic, keyed only by role — same locator every other flow uses). */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

const CHARGE_ENCOUNTER_ID = "npc-charge";
const CHARGE_NAME = "Cataphract";
/** Tier 1 — matches the live `landing-zone` encounter this project is fielding for (`TABLE-KIT.md`). */
const CHARGE_TIER = 1 as const;
const CHARGE_CELL = { x: 0, y: 4 } as const;
/** Beyond the Cataphract's real tier-1 Speed (8, probed live) — the engine clamps the walk to the
 * real distance regardless of how far the clicked cell lies, mirroring `--toward 20,0` in
 * `cli/proofs/prove-npc-features.test.ts` §9. */
const CHARGE_TOWARD_CELL: [number, number] = [15, 4];

/**
 * One real, placed Cataphract carrying BOTH of Phase 6's granted rows: Charge (`npcf_charge_
 * cataphract`, an OPTIONAL feature — `optionalFeatureIds` fields it, mirroring the CLI proof's
 * `--feature`) and Impale (`npcf_impale_cataphract`, a BASE feature that rides along with no
 * extra pick). A wide, short board gives Charge's full Speed-8 walk room without needing a second
 * placed combatant. This encounter only confirms Impale's row is no longer advisory; Impale's own
 * round trip (direction → combatant pick → placement tie) runs on {@link impaleEncounter}, a second
 * encounter in the same stack (Phase 15.2).
 */
function chargeEncounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === CHARGE_NAME);
  if (!option) throw new Error(`fixture drift: expected an NPC class named "${CHARGE_NAME}" in the v3 fixture`);

  let s = emptyEncounter(CHARGE_ENCOUNTER_ID, "Charge Test", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 8 })).state;
  const d = deployNpc({
    actorId: "gm",
    npcClass: option.npcClass,
    tier: CHARGE_TIER,
    compendium,
    combatantId: "prince",
    optionalFeatureIds: ["npcf_charge_cataphract"],
  });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(
    applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "prince", to: { grid: "square", x: CHARGE_CELL.x, y: CHARGE_CELL.y } }),
  ).state;
  // Open the round on the NPC side, idle — the SAME `set_activation` override `seededEncounter()`
  // above uses, so the Prince is ready and its Charge starts its turn through the pre-activation fold.
  s = unwrap(
    applyEncounter(s, {
      type: "set_activation",
      actorId: "gm",
      activation: {
        round: s.activation.round,
        activeSide: "npc",
        activated: [],
        reactionSlot: {},
        reactionUses: {},
        actionRoundUses: {},
        turn: { phase: "idle" },
        heldActions: {},
        activationsUsed: {},
        turnOrdinal: 0,
      },
    }),
  ).state;
  return s;
}

// ── Phase 15.2 (npc-features-fielded-roster) — Impale's combatant pick, answered on the board since board-pick-prompts ──

const IMPALE_ENCOUNTER_ID = "npc-impale";
/**
 * The geometry of the Impale golden's two-candidate arm and `cli/proofs/prove-npc-features.test.ts` §10,
 * on the map's top edge row (row -1 is off the map, which is what makes the placement a TWO-way tie):
 * the Cataphract walks (0,0) → (8,0) THROUGH Grunt at (4,0) (passed-through, not adjacent to either
 * end) and ends beside Bystander at (9,0) (endpoint-adjacent). Picking Grunt forces a real pull, and
 * the two nearest free spaces adjacent to (8,0) are (7,0) and (7,1), both 3 from (4,0).
 */
const IMPALE_PRINCE_CELL = { x: 0, y: 0 } as const;
const IMPALE_GRUNT_CELL = { x: 4, y: 0 } as const;
const IMPALE_BYSTANDER_CELL = { x: 9, y: 0 } as const;
/** The Cataphract's endpoint: the walk is clamped to Impale's own 8 spaces. */
const IMPALE_END_CELL = { x: 8, y: 0 } as const;
/** The direction click — past the endpoint, like Charge's (15, 4). The engine clamps to 8, so the
 * endpoint is still (8,0). Far right of the board so it clears the prompt window, whose card first
 * opens 440px into the free lane (`firstOpenGeometry`). */
const IMPALE_TOWARD_CELL: [number, number] = [15, 0];
/** The tie options, as `place_adjacent`'s cell keys. The flow answers "7,1", NOT the lowest key: the
 * non-interactive fallback takes the lowest ("7,0"), so landing on (7,1) proves the answer was used. */
const IMPALE_TIE_KEYS = ["7,0", "7,1"] as const;
const IMPALE_TIE_PICK = { x: 7, y: 1 } as const;
/**
 * Scripted dice for the Impale room. The only draws are Grunt's Hull save: a d20 then the one
 * Difficulty d6 (Impale's `accuracy: -1`). [5, 6] fails for any plausible bonus (5 + bonus − 6 vs the
 * Cataphract's Save Target 12). The room re-resolves the tie answer off the SAME save roll
 * (`npcImpalePickAndDrag.integration.test.ts`'s tie arm), so two values are needed. The second pair
 * is a pad in case a halted leg re-draws (the CLI proof budgets `5,6,5,6` on that assumption); any
 * 5/6 ordering still fails. The Trample sweep on the path draws no dice (its {tier} damage is flat).
 */
const IMPALE_DICE = [5, 6, 5, 6];

/** A hand-built PC-side mech (the `save-attribution.e2e.ts` shape): a real character for `select: "character"`. */
function pcMech(args: { id: string; name: string; x: number; y: number }): Combatant {
  const { id, name, x, y } = args;
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * A real tier-1 Cataphract (Impale is a BASE feature, no optional pick) at (0,0) and two PC mechs
 * the Impale can pick from, on a 16×3 board. The Cataphract is ALREADY mid-turn (`activate_unit`),
 * and carries `Trampling` seeded directly: that marker is what lets its line pass through Grunt's
 * occupied cell (movement tier 1a), and the real grant is a turn-start lifecycle trigger that a
 * reducer-level `activate_unit` does not fire. Same fixture move as the backend integration test
 * (`npcImpalePickAndDrag.integration.test.ts`'s `realCataphract`).
 */
function impaleEncounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === CHARGE_NAME);
  if (!option) throw new Error(`fixture drift: expected an NPC class named "${CHARGE_NAME}" in the v3 fixture`);

  let s = emptyEncounter(IMPALE_ENCOUNTER_ID, "Impale Test", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 3 })).state;
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: CHARGE_TIER, compendium, combatantId: "prince" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(
    applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "prince", to: { grid: "square", x: IMPALE_PRINCE_CELL.x, y: IMPALE_PRINCE_CELL.y } }),
  ).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: pcMech({ id: "grunt", name: "Grunt", ...IMPALE_GRUNT_CELL }) })).state;
  s = unwrap(
    applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: pcMech({ id: "bystander", name: "Bystander", ...IMPALE_BYSTANDER_CELL }) }),
  ).state;
  s = unwrap(
    applyEncounter(s, {
      type: "set_activation",
      actorId: "gm",
      activation: {
        round: s.activation.round,
        activeSide: "npc",
        activated: [],
        reactionSlot: {},
        reactionUses: {},
        actionRoundUses: {},
        turn: { phase: "idle" },
        heldActions: {},
        activationsUsed: {},
        turnOrdinal: 0,
      },
    }),
  ).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "prince" })).state;
  const prince = s.combatants["prince"];
  if (!prince) throw new Error("prince missing after deploy");
  if (!prince.base.equippedSystems?.some((sys) => sys.id === "npcf_impale_cataphract")) {
    throw new Error("fixture drift: the tier-1 Cataphract no longer carries Impale as a base System");
  }
  return {
    ...s,
    combatants: { ...s.combatants, prince: { ...prince, statuses: [...prince.statuses, { name: TRAMPLING_STATUS, expiry: { kind: "until_removed" } }] } },
  };
}

describe.skipIf(chrome === null)("NPC granted-action rows fire for real (npc-features-fielded-roster Phase 6.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [CHARGE_ENCOUNTER_ID]: { snapshot: { state: chargeEncounter() } },
        [IMPALE_ENCOUNTER_ID]: { snapshot: { state: impaleEncounter() } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      // Scripted dice for the Impale room only; the Charge room keeps the default live source
      // (`WorldRooms.boot`'s own fallback), which it never draws from.
      diceFor: (encounterId) => (encounterId === IMPALE_ENCOUNTER_ID ? scriptedDiceSource(IMPALE_DICE) : randomDiceSource()),
    });
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("Charge's menu row is live (not advisory); firing it raises a direction prompt in PromptModal, and clicking a board cell completes the move (no Disengaged) + free Skirmish earmark", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      // WIDE (2400px): the prompt window first opens 440px into the free lane (`windowLane.ts`,
      // `decisions/0191`), which at 1440 put its card over the (15,4) direction click below. At 2400
      // the centred board sits right of the prompt's card.
      await page.setViewportSize({ width: 2400, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, CHARGE_ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 15000 });
      await page.waitForTimeout(150); // let the one-time board centring settle

      const cellPixel = async (cell: [number, number]) => {
        const wrap = await page.locator(".combat-stage-wrap").boundingBox();
        if (!wrap) throw new Error("combat-stage-wrap not found");
        const ext = gridExtent(stack.world.resolveEncounter(CHARGE_ENCOUNTER_ID).state);
        const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
        return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
      };

      // Charge is a live Features row on the command menu (not advisory): the sidecar-authored
      // overlay body makes it `resolvable: true`, and it is a one-click "self"-targeting row (its
      // clause never binds a target), so choosing it sends `request_activate` at once and starts
      // the ready Prince's turn (no ACTIVATE TURN, `token-command-menu` 2c). Impale's row is live too.
      const menu = await menuAction(page, "prince", ["Features"]);
      const features = menuCard(menu, "equipment");
      expect(await features.locator(".tcm-row[data-row-id='npcf_charge_cataphract:0']").getAttribute("aria-disabled")).toBeNull();
      expect(await features.locator(".tcm-row[data-row-id='npcf_impale_cataphract:0']").getAttribute("aria-disabled")).toBeNull();
      await menuAction(page, "prince", ["Features", "npcf_charge_cataphract:0"]);

      // The server halts on the unanswered `move_toward:prince` decision — PromptModal opens with
      // the direction hint and NO discrete options (the browser twin of the CLI's own leg-1 halt,
      // `cli/proofs/prove-npc-features.test.ts` §9c).
      const modal = promptModal(page);
      await modal.waitFor({ timeout: 15000 });
      expect(await modal.locator(".pm-direction-hint").count()).toBe(1);
      expect(await modal.locator(".pm-opts").count()).toBe(0);

      // The board entered click-a-cell mode; clicking a bare cell resubmits the SAME
      // `request_activate` with `toward` filled — `answerPromptDirection`'s new `request_activate`
      // branch (Phase 6.3; before it, this click was a silent no-op and the prompt never cleared).
      await page.locator(".combat-stage-targeting").waitFor({ timeout: 5000 });
      const towardPx = await cellPixel(CHARGE_TOWARD_CELL);
      await page.mouse.click(towardPx.x, towardPx.y);

      // The modal clears on the resolution broadcast.
      await modal.waitFor({ state: "detached", timeout: 15000 });

      // Authoritative state: the full Speed-8 walk landed, no Disengaged is left behind (RAW scopes
      // "ignoring reactions and engagement" to the charge move itself), a free Skirmish is
      // earmarked, and Charge is discharged under the SAME composite id the Recharge gate reads
      // (`cli/proofs/prove-npc-features.test.ts` §9d's exact assertions, browser-side).
      const after = stack.world.resolveEncounter(CHARGE_ENCOUNTER_ID).state;
      const prince = after.combatants["prince"];
      if (!prince) throw new Error("prince vanished from authoritative state");
      expect(prince.pos).toEqual(squareCell(8, CHARGE_CELL.y));
      expect((prince.statuses ?? []).some((st) => st.name === "Disengaged")).toBe(false);
      expect((prince.current.resources ?? {})["free_action_use:skirmish"]).toBe(1);
      expect(prince.current.affordanceState?.["npcf_charge_cataphract:0"]?.discharged).toBe(true);
    } finally {
      await page.close();
    }
  }, 30000);

  test("Impale's combatant pick and placement tie are answered on the board: the GM aims, clicks the passed-through character, clicks the tied space, and only that character is saved, Grappled both ways, and pulled beside the Cataphract", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      // Wide, so the far-right direction click clears the prompt window (fixed at x 520).
      await page.setViewportSize({ width: 2400, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, IMPALE_ENCOUNTER_ID);
      await waitForAppBoot(page.locator(".combat-stage-wrap"), "impale: combat stage");
      await page.waitForTimeout(150); // let the one-time board centring settle

      const cellPixel = async (cell: [number, number]) => {
        const wrap = await page.locator(".combat-stage-wrap").boundingBox();
        if (!wrap) throw new Error("combat-stage-wrap not found");
        const ext = gridExtent(stack.world.resolveEncounter(IMPALE_ENCOUNTER_ID).state);
        const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
        return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
      };
      /** Fail with a name if a window covers the board at `px`, rather than as a later opaque timeout. */
      const expectCanvasAt = async (px: { x: number; y: number }, label: string) => {
        const tag = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? "none", px);
        if (tag !== "CANVAS") throw new Error(`${label}: the point (${px.x}, ${px.y}) hits <${tag}>, not the board canvas`);
      };
      const state = () => stack.world.resolveEncounter(IMPALE_ENCOUNTER_ID).state;

      // Impale's re-authored body has no top-level target binding, so `targetingFromOverlay` reads
      // it "self": a one-click Features row on the command menu, straight to `request_activate`.
      await menuAction(page, "prince", ["Features", "npcf_impale_cataphract:0"]);

      // Leg 1: the direction prompt (the Charge test's shape).
      const modal = promptModal(page);
      await modal.waitFor({ timeout: 15000 });
      await modal.locator(".pm-direction-hint").waitFor({ timeout: 5000 });
      expect(await modal.locator(".pm-opts").count()).toBe(0);

      await page.locator(".combat-stage-targeting").waitFor({ timeout: 5000 });
      const towardPx = await cellPixel(IMPALE_TOWARD_CELL);
      await expectCanvasAt(towardPx, "direction click");
      await page.mouse.click(towardPx.x, towardPx.y);

      // Leg 2: the `answerKind: "combatant"` pick, answered on the board (`board-pick-prompts`
      // ruling A): no prompt window, the banner asks, and both RAW halves ring, Grunt (passed
      // through) and Bystander (ended adjacent).
      await targetingBanner(page).getByText("CLICK A RINGED UNIT · 2 UNITS").waitFor({ timeout: 15000 });
      await modal.waitFor({ state: "detached", timeout: 8000 });
      await page.waitForFunction(() => window.__combatBoardDebug!.getTargetRingIds().length === 2, { timeout: 8000 });
      expect((await page.evaluate(() => window.__combatBoardDebug!.getTargetRingIds())).sort()).toEqual(["bystander", "grunt"]);
      // Nothing has landed yet: a halted pick applies nothing.
      expect(state().combatants["prince"]!.pos).toEqual(squareCell(IMPALE_PRINCE_CELL.x, IMPALE_PRINCE_CELL.y));
      const gruntPx = await boardCellPoint(page, IMPALE_GRUNT_CELL);
      await page.mouse.click(gruntPx.x, gruntPx.y);

      // Leg 3: the `place_adjacent` tie, a `"cell"` prompt: its two spaces wash and one click answers.
      await targetingBanner(page).getByText("CLICK A HIGHLIGHTED SPACE · 2 SPACES").waitFor({ timeout: 15000 });
      await page.waitForFunction(() => window.__combatBoardDebug!.getDirectedDeployWashKeys().length === 2, { timeout: 8000 });
      expect((await page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort()).toEqual([...IMPALE_TIE_KEYS]);
      const tiePx = await boardCellPoint(page, IMPALE_TIE_PICK);
      await page.mouse.click(tiePx.x, tiePx.y);

      await targetingBanner(page).waitFor({ state: "detached", timeout: 15000 });
      await waitFor(
        () => (state().combatants["grunt"]?.statuses ?? []).some((st) => st.name === "Grappled"),
        "impale: Grunt carries Grappled in authoritative state",
      );

      const after = state();
      const prince = after.combatants["prince"]!;
      const grunt = after.combatants["grunt"]!;
      const bystander = after.combatants["bystander"]!;
      expect(prince.pos).toEqual(squareCell(IMPALE_END_CELL.x, IMPALE_END_CELL.y));

      // BOTH sides carry Grappled, each partnered to the other (15.2's mutual bind).
      expect(grunt.statuses.some((st) => st.name === "Grappled" && st.partner === "prince")).toBe(true);
      expect(prince.statuses.some((st) => st.name === "Grappled" && st.partner === "grunt")).toBe(true);

      // The pull landed on the ANSWERED tie cell, adjacent to the Cataphract's endpoint.
      expect(grunt.pos).toEqual(squareCell(IMPALE_TIE_PICK.x, IMPALE_TIE_PICK.y));
      const gp = grunt.pos as { x: number; y: number };
      const pp = prince.pos as { x: number; y: number };
      expect(Math.max(Math.abs(gp.x - pp.x), Math.abs(gp.y - pp.y))).toBe(1);

      // The un-picked candidate was never saved, grappled, or moved.
      expect(bystander.statuses.some((st) => st.name === "Grappled")).toBe(false);
      expect(bystander.pos).toEqual(squareCell(IMPALE_BYSTANDER_CELL.x, IMPALE_BYSTANDER_CELL.y));
      expect(prince.current.affordanceState?.["npcf_impale_cataphract:0"]?.discharged).toBe(true);

      // The Hull save was Grunt's, and it failed on the scripted d20: read off the resolution the
      // encounter room bridged into the game feed (the steps the COMMS result card renders).
      type SaveStepView = { op?: string; actor?: string; against?: string; d20?: number; result?: string };
      const saveSteps = (): SaveStepView[] =>
        stack.world.game
          .feedSnapshot()
          .flatMap((e) => (e.kind === "system" && e.event === "resolution" && e.resolution ? (e.resolution.steps as SaveStepView[]) : []))
          .filter((st) => st.op === "save");
      await waitFor(() => saveSteps().length > 0, "impale: the resolution's save step reached the game feed");
      const saves = saveSteps();
      expect(saves).toHaveLength(1);
      expect(saves[0]).toMatchObject({ actor: "grunt", against: "hull", d20: 5, result: "fail" });
    } finally {
      await page.close();
    }
  }, 45000);
});
