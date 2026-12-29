/**
 * Flow — **the terrain-picker reach for `ms_eva_module`**. A real GM sets Zero-G through the real
 * Map setup's Environment chips, and a real EVA-Module-carrying mech gains Flying on a real
 * browser turn — the inspector's START TURN button, never a headless `resolveLifecycleTrigger` call.
 *
 * `packages/rules/src/encounter/evaModuleReachability.test.ts` proves the pipeline headlessly (real
 * `spawnMech` + real `set_environment` command + `resolveLifecycleTrigger`, with no-environment and
 * no-EVA-Module negatives) — but a headless fixture sets the predicate directly, which proves the
 * atom and not the reach. This flow is the reach: the environment fact is produced by the real GM
 * affordance (the Map setup chips), and the turn-start grant is observed through the real turn-start
 * gesture (`activate_unit` is referee-hooked server-side, so the room fires the lifecycle point on
 * the button's own command). Since `token-command-menu` 2c a ready mech's first action opens its
 * turn, and there is no ACTIVATE TURN. The one gesture that starts a turn and does nothing else is
 * the GM's **START TURN** on a PLAYER-owned mech's sheet (`turn-state-on-the-map` 3.3; it replaced
 * the TURN rail's GO), so the mechs here are player-owned and the GM drives them: that isolates the
 * turn-start effect under test from any action's own consequences.
 *
 * Three arms:
 *   1. POSITIVE — Map setup → Zero-G, then START TURN the EVA mech: the Flying pill renders on its
 *      panel and the server-authoritative state carries Flying.
 *   2. Module negative (same encounter, same environment) — END TURN the EVA mech, START TURN a
 *      mech WITHOUT the module: no Flying, inside an established window (its turn is genuinely
 *      live — the same lifecycle point that just granted the EVA mech its Flying).
 *   3. Environment negative (second encounter, never touched by the Map setup gesture) — the SAME
 *      EVA mech shape, the SAME START TURN gesture: no Flying. Discriminates the grant on the GM's
 *      gesture itself, which the engine tier's `set_environment`-command negative cannot speak to.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import { deployMech } from "../src/lib/encounter/deploy";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar, PLAYER_SLOT } from "./harness";
import { closeUnitSheet, endTurn, loginAsGm, openCombat, openMapSetup, openUnitSheet } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const EVA = "ms_eva_module";
const CELL = 40;

const EVA_ID = "eva-mech";
const EVA_NAME = "Aquanaut"; // carries ms_eva_module
const CONTROL_ID = "control-mech";
const CONTROL_NAME = "Landlubber"; // same frame, NO module — the in-encounter negative
const EVA_POS = { x: 4, y: 4 };
const CONTROL_POS = { x: 7, y: 4 };

const ENV_ENC = "eva-environment";
const NOENV_ENC = "eva-environment-unset";

/** A real level-2 GMS Everest pilot whose mech carries `systems`. */
function mechPilot(id: string, mechName: string, systems: string[]): PilotData {
  return {
    id,
    callsign: mechName.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    // Player-owned, so the GM starts the turn with the inspector's explicit START TURN (the rail's GO
    // before `turn-state-on-the-map`): the GM acting through a player's mech folds no activation.
    owner: PLAYER_SLOT,
  };
}

/** EVA mech + module-less control mech, NOBODY activated and NO environment set — both facts are
 *  produced (or deliberately not produced) by the browser gestures under test. */
function seededEncounter(id: string, title: string): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const eva = deployMech({ actorId: "gm", pilot: mechPilot("p-eva", EVA_NAME, [EVA]), mechIdx: 0, compendium, combatantId: EVA_ID });
  if (!eva.ok) throw new Error(eva.error);
  s = unwrap(applyEncounter(s, eva.value)).state;
  const control = deployMech({ actorId: "gm", pilot: mechPilot("p-control", CONTROL_NAME, []), mechIdx: 0, compendium, combatantId: CONTROL_ID });
  if (!control.ok) throw new Error(control.error);
  s = unwrap(applyEncounter(s, control.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: EVA_ID, to: { grid: "square", ...EVA_POS } })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: CONTROL_ID, to: { grid: "square", ...CONTROL_POS } })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app — the Map setup picker reach for ms_eva_module (session-one-combat-readiness Phase 6.2 browser tier)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ENV_ENC]: { snapshot: { state: seededEncounter(ENV_ENC, "EVA Environment") } },
        [NOENV_ENC]: { snapshot: { state: seededEncounter(NOENV_ENC, "EVA Environment Unset") } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture. It is staged because the harness mirrors production, which
      // carries this pack — NOT because omitting it would blank the sidecar. Since
      // `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is skipped BY ITSELF
      // and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting the fixture would
      // now cost only those entries, not the whole pack. Keep staging it: these flows assert on
      // content that needs it (main-e2e-standing-reds-2026-09 item 8; harness.ts's npcPack doc).
      packs: [npcPack()],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  function encounterState(id: string): EncounterState {
    return stack.world.resolveEncounter(id).state as EncounterState;
  }

  /** Double-click a token and return its mech sheet (PLAY mode: the unit panel, expanded). */
  async function openMechPanel(args: { page: Page; encounterId: string; id: string; cell: { x: number; y: number } }) {
    const { page, encounterId, id, cell } = args;
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(encounterState(encounterId));
    const anchor = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const panel = await openUnitSheet(page, id, { at: { x: wrap.x + anchor.x + cell.x * CELL + CELL / 2, y: wrap.y + anchor.y + cell.y * CELL + CELL / 2 } });
    await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 15000 });
    return panel;
  }

  /**
   * Start `id`'s turn through the inspector header's **START TURN** (`activate_unit`), the GM's
   * explicit turn-start gesture on a player-owned mech (`turn-state-on-the-map` 3.3). A READY sheet
   * carries no open-turn END TURN (its END TURN passes, in the quiet style), so this asserts that
   * absence too, then waits for the open turn's END TURN and the authoritative acting actor.
   */
  async function startTurnViaStart(args: { encounterId: string; name: string; id: string; panel: Locator }): Promise<void> {
    const { encounterId, name, id, panel } = args;
    expect(await panel.locator("button.unit-sheet-activate").count()).toBe(0); // ready: no open-turn END TURN
    await panel.getByRole("button", { name: "START TURN", exact: true }).click();
    await panel.locator("button.unit-sheet-activate.is-active").waitFor({ timeout: 10000 }); // "END TURN"
    await waitFor(
      () => {
        const a = encounterState(encounterId).activation;
        return a.turn.phase === "acting" && a.turn.actor === id;
      },
      `${name}'s turn is genuinely live after START TURN`,
    );
  }

  test("Map setup → Zero-G, then the real turn-start gesture (the inspector's START TURN): the EVA mech gains a visible Flying pill; a module-less mech's turn grants nothing", async () => {
    // ── 1. THE ENVIRONMENT GESTURE — the real Map setup chips, never a seeded
    // set_environment command.
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, ENV_ENC);
    expect(encounterState(ENV_ENC).environment).toBeUndefined(); // nothing pre-seeded
    await openMapSetup(gm);
    await gm.getByRole("button", { name: "Zero-G", exact: true }).click();
    await waitFor(() => encounterState(ENV_ENC).environment === "zero_g", "authoritative environment lands on zero_g via the Map setup chip");
    await gm.close();

    // ── 2. THE POSITIVE — a fresh PLAY-mode page starts the EVA mech's turn through the real START TURN;
    // the room's referee hook fires turn_start, the authored clause grants Flying, the pill renders.
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await openCombat(page, stack, ENV_ENC);
    const evaPanel = await openMechPanel({ page, encounterId: ENV_ENC, id: EVA_ID, cell: EVA_POS });
    expect(encounterState(ENV_ENC).combatants[EVA_ID]!.statuses.some((s) => s.name === "Flying")).toBe(false); // not pre-granted
    await startTurnViaStart({ encounterId: ENV_ENC, name: EVA_NAME, id: EVA_ID, panel: evaPanel });

    const pill = evaPanel.locator(".unit-sheet-status", { hasText: "Flying" });
    await pill.waitFor({ timeout: 10000 });
    await waitFor(
      () => encounterState(ENV_ENC).combatants[EVA_ID]!.statuses.some((s) => s.name === "Flying"),
      "authoritative EVA mech state carries Flying after its browser-activated turn start",
    );
    await evaPanel.screenshot({ path: `${shotDir()}/eva-module-flying-pill.png` });

    // ── 3. THE MODULE NEGATIVE — end the EVA turn (the sheet's END TURN), then run the SAME
    // START TURN gesture on the module-less mech: its turn is genuinely live (the positive witness that the
    // very lifecycle point under test fired for it) and no Flying appears.
    await endTurn(evaPanel.locator(".unit-sheet-state"));
    await waitFor(() => {
      const a = encounterState(ENV_ENC).activation;
      return a.turn.phase !== "acting";
    }, "the EVA mech's turn has genuinely ended");

    // Collapse the EVA sheet first, so the control mech's sheet opens fresh.
    await closeUnitSheet(page);
    const controlPanel = await openMechPanel({ page, encounterId: ENV_ENC, id: CONTROL_ID, cell: CONTROL_POS });
    // The control mech's turn genuinely live is the window the negative is read inside.
    await startTurnViaStart({ encounterId: ENV_ENC, name: CONTROL_NAME, id: CONTROL_ID, panel: controlPanel });
    expect(await controlPanel.locator(".unit-sheet-status", { hasText: "Flying" }).count()).toBe(0);
    expect(encounterState(ENV_ENC).combatants[CONTROL_ID]!.statuses.some((s) => s.name === "Flying")).toBe(false);

    await page.close();
  }, 60000);

  test("discriminating negative: the SAME EVA mech, the SAME START TURN gesture, but the GM never touched the Map setup picker — no Flying", async () => {
    // Positive witness first: this encounter genuinely has no environment fact.
    expect(encounterState(NOENV_ENC).environment).toBeUndefined();

    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await openCombat(page, stack, NOENV_ENC);
    const panel = await openMechPanel({ page, encounterId: NOENV_ENC, id: EVA_ID, cell: EVA_POS });
    // The EVA mech's turn genuinely live is the window the negative is read inside.
    await startTurnViaStart({ encounterId: NOENV_ENC, name: EVA_NAME, id: EVA_ID, panel });
    expect(await panel.locator(".unit-sheet-status", { hasText: "Flying" }).count()).toBe(0);
    expect(encounterState(NOENV_ENC).combatants[EVA_ID]!.statuses.some((s) => s.name === "Flying")).toBe(false);

    await page.close();
  }, 60000);
});
