/**
 * Flow — the smoke-cloud PIXI treatment: a live `AreaEffect` cloud renders in a real browser (not just
 * proven server-side) and its Graphics are actually torn down when the cloud disperses, not left
 * orphaned on screen. `deployables.e2e.ts`'s Smoke tests prove the THROW mechanism end-to-end (a live
 * record lands on `state.areaEffects`, no status stamped); this flow's job is narrower: does the board
 * actually DRAW the cloud, and does it actually STOP drawing it once dispersal lands.
 *
 * **The dispersal timing is RAW "until the end of your NEXT turn"** — the cloud must SURVIVE the turn
 * it was thrown during and disperse only at the caster's genuinely next turn-end, one full round
 * later. Asserting dispersal at the end of the SAME turn is the signature of a first-turn punt bug,
 * not the correct behavior. See `cli/proofs/smoke-charges.test.ts` steps 6b-6f for the worked CLI
 * sequence this mirrors.
 *
 * Sequence: log in as GM → the pre-ACTIVATED caster's command menu (shown unasked for the active
 * unit) → Use Equipment → Smoke Grenade arms the throw (targeting mode's cell pick) → throw Smoke
 * Charges at a cell that also catches a bare npc target → assert a live `AreaEffect` lands (server,
 * `state.areaEffects`) AND the board's cloud-fill container gains a child (browser, via
 * `window.__combatBoardDebug.getAreaEffectCount()` — a cheap non-visual read, the same shape
 * `getAttackOverlayCount` uses) → screenshot for the human eyeball pass → end
 * the caster's OWN turn from the menu's END TURN (the SAME turn the throw happened on, since the seed pre-activates the caster)
 * → **assert the cloud is STILL STANDING** (the load-bearing witness — this is exactly where a
 * punt disperses it one turn early) → drive the npc-side `target` through its own turn via its
 * inspector's PASS (closing round 1 — `target` needs a real `allegiance` for this, see `bareNpc`'s
 * doc) → close round 1 via the round header's NEXT ROUND → the caster is `ready` again for round 2
 * (the side that didn't act last opens next) → take and end that GENUINELY next turn with the
 * caster's inspector PASS (`activate_unit` → `end_turn`) → assert dispersal. `target` never moves and never becomes the throw's target — it exists purely to
 * give the npc side a turn to take, exactly like `smoke-charges.test.ts`'s own combatant roster needs a
 * real npc participant to legally close a round (that script additionally needs a THIRD unit, "decoy",
 * to test a same-side non-source turn-end in isolation from round-closing — this flow doesn't
 * re-prove that differentiation, already pinned server-side by `encounterRoom.test.ts`'s "area-effect
 * dispersal through a real end_turn" test).
 *
 * The dispersal assertion establishes its WINDOW before asserting an absence (worktree `CLAUDE.md`'s
 * "Assertion races" §(c), a hollow negative otherwise): it first waits on the retained log's
 * `area_expiry` resolution — the positive, server-side witness that the turn-end area expiry actually
 * fired — and only THEN polls the canvas-side `getAreaEffectCount()` down to 0. A bare "0 nodes" read
 * with nothing preceding it could never flake red (nothing ever writes an area-effect fill on this
 * page unless the throw already happened), so it would silently stop catching a leaked-Graphics
 * regression; polling after the server-confirmed dispersal event makes the read meaningful — if the
 * render side ever stopped tearing its fill down, this step would time out and fail. The NEW
 * "survives its own turn" assertion needs the same discipline in reverse: it first waits on the
 * server's authoritative `activation.activeSide` flipping off `"pc"` (the real proof the caster's
 * `end_turn` landed, not an optimistic client-side button flip) before reading `areaEffectsOf` /
 * `getAreaEffectCount()` — those reads are meaningful only once that server-confirmed event fired.
 *
 * Screenshots: `SMOKE_AREA_VISIBLE_SHOT` (cloud up, over the target), `SMOKE_AREA_DISPERSED_SHOT`
 * (cloud gone). WIDE (2400px) viewport — the command menu docks at the canvas's top-left and this
 * flow clicks canvas cells/tokens, so the centred board has to clear it. SKIPs cleanly on a browserless machine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, hasStatus, squareCell, type AreaEffect, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { endTurn, gotoStage, loginAsGm, menuAction, menuCard, nextRoundTab, openCommandMenu, passFromSheet, targetingBanner, tokenState } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "smoke-area";
const SHOT_DIR = shotDir();
const SMOKE_AREA_VISIBLE_SHOT = process.env.SMOKE_AREA_VISIBLE_SHOT ?? `${SHOT_DIR}/smoke-area-visible.png`;
const SMOKE_AREA_DISPERSED_SHOT = process.env.SMOKE_AREA_DISPERSED_SHOT ?? `${SHOT_DIR}/smoke-area-dispersed.png`;

const EVEREST = "mf_standard_pattern_i_everest";
const SMOKE_SYS = "ms_pattern_a_smoke_charges";
const CASTER_NAME = "Smoke Bearer";
const TARGET_NAME = "Covered Mark";
const CELL = 40;

/** A level-2 Everest pilot carrying `SMOKE_SYS` — mirrors `deployables.e2e.ts`'s `everestPilot`. */
function smokeCasterPilot(): PilotData {
  return {
    id: "caster",
    callsign: "CASTER",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "caster-m", name: CASTER_NAME, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [SMOKE_SYS] }] }],
    owner: "gm",
  };
}

/** A bare placed npc token — no pilot needed, just something for the cloud to visibly cover (mirrors
 *  `combat-holo-surface.e2e.ts`'s `bareCombatant`). **`allegiance: "npc"` is load-bearing, not
 *  decorative**: `sideOf` (`@lancer-vtt/domain`) reads `base.allegiance` directly with no
 *  kind-derived fallback, and `frontend/e2e` is type-blind (`CombatantBase.allegiance` is a
 *  REQUIRED field tsc never checks here) — an omitted allegiance would silently make `target`
 *  invisible to both the `pc`/`npc` un-acted pools (`ableUnactedOnSide`), so it would never block
 *  round completion and never need to take a turn. This flow needs `target` to be a genuine
 *  npc-side turn participant (see the module doc): round 1 can't legally close on the caster's own
 *  turn-end alone, and closing it is how the flow reaches the caster's GENUINELY next turn. */
function bareNpc(args: { id: string; name: string; x: number; y: number }): Combatant {
  return {
    id: args.id,
    kind: "npc",
    name: args.name,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(args.x, args.y),
  };
}

/** A 14×10 square encounter with a pre-ACTIVATED Smoke-bearer at (3,3) and a bare npc mark at (7,3) —
 *  the same throw/target geometry `deployables.e2e.ts`'s `smokeEncounter` uses (site (6,3), Blast 2 —
 *  the target sits Chebyshev distance 1 inside it), so this flow's throw click lands on already-proven
 *  boundary math and this session's own risk is isolated to the render, not the geometry. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Smoke Area", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;

  const d = deployMech({ actorId: "gm", pilot: smokeCasterPilot(), mechIdx: 0, compendium, combatantId: "caster" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "caster", to: { grid: "square", x: 3, y: 3 } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "caster" })).state;

  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: bareNpc({ id: "target", name: TARGET_NAME, x: 7, y: 3 }) })).state;
  return s;
}

/** Every live `AreaEffect` in the encounter — the server-side positive witness (mirrors
 *  `deployables.e2e.ts`'s `areaEffectsOf`). */
const areaEffectsOf = (stack: Stack): AreaEffect[] => Object.values(stack.world.resolveEncounter(ENCOUNTER_ID).state.areaEffects ?? {});

describe.skipIf(chrome === null)("smoke-cloud PIXI treatment renders + tears down (expiring-cell-effects Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      // The real core-rulebook sidecar — the server needs it to accept the throw and the browser
      // needs it to classify the granted row as fireable (mirrors `deployables.e2e.ts`).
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

  afterAll(async () => {
    await stack?.stop();
  });

  test("throwing Smoke Charges paints a live cloud on the board, survives the throw turn, and tears down at the caster's genuinely-next turn end", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 2400, height: 1000 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const px = (a: { x: number; y: number }) => ({ x: wrap.x + view.x + a.x * CELL + CELL / 2, y: wrap.y + view.y + a.y * CELL + CELL / 2 });

      // The caster is pre-ACTIVATED in the seed, so its command menu shows unasked (YOUR TURN).
      const menu = await openCommandMenu(page, "caster");
      expect((await menu.locator(".tcm-turn-line").innerText()).trim()).toBe("YOUR TURN");

      // Nothing live yet, on either side of the wire.
      expect(areaEffectsOf(stack)).toHaveLength(0);
      expect(await page.evaluate(() => window.__combatBoardDebug?.getAreaEffectCount() ?? 0)).toBe(0);

      // Arm the throw row (Use Equipment → Smoke Grenade: a cell pick in targeting mode), then click
      // the site — same geometry `deployables.e2e.ts` proves lands the target inside the Blast 2 disk.
      await menuAction(page, "caster", ["Use Equipment", "Smoke Grenade"]);
      await targetingBanner(page).waitFor({ timeout: 8000 });
      const site = px({ x: 6, y: 3 });
      await page.mouse.click(site.x, site.y);

      // Positive witness #1 (server): a live standing AreaEffect record landed on state.
      await waitFor(() => areaEffectsOf(stack).length === 1, "a live AreaEffect lands on state.areaEffects after the throw");
      const area = areaEffectsOf(stack)[0]!;
      expect(area.shape).toBe("disk");
      expect(area.grants).toBe("soft_cover");
      // D4, re-checked at this seam too: the retired status-stamp mechanism never reappears.
      expect(hasStatus(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants.target!.statuses, "Soft Cover")).toBe(false);

      // Positive witness #2 (browser): the board's own cloud-fill container actually gained a child —
      // the PIXI treatment this session built, not just the underlying state.
      await page.waitForFunction(() => (window.__combatBoardDebug?.getAreaEffectCount() ?? 0) > 0, { timeout: 8000 });

      await page.screenshot({ path: SMOKE_AREA_VISIBLE_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[smoke-area] cloud-visible board screenshot → ${SMOKE_AREA_VISIBLE_SHOT}`);

      // End the caster's OWN turn — the pre-activated seed means this is the SAME tracked turn the
      // throw happened on. The cloud must SURVIVE this: a first-turn punt would disperse it here,
      // one turn early.
      // The menu's END TURN sits under its card stack, on any screen (`menu-advisory-diet` 2.4), and
      // leaves the menu once the turn ends: a DONE unit's menu has none.
      await endTurn(await openCommandMenu(page, "caster"));

      // Establish the WINDOW first (worktree `CLAUDE.md`'s hollow-negative guard): wait for the real,
      // server-side `activeSide` to flip off "pc" — the authoritative proof the caster's `end_turn`
      // actually landed, not just an optimistic client-side button flip — before reading state/canvas.
      await waitFor(
        () => stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.activeSide === "npc",
        "activeSide flips to npc once the caster's own end_turn lands server-side",
      );

      // THE FIX's own positive witness: the cloud is STILL STANDING right after the turn it was
      // thrown during ends — both server state and the board's own render.
      expect(areaEffectsOf(stack)).toHaveLength(1);
      expect(await page.evaluate(() => window.__combatBoardDebug?.getAreaEffectCount() ?? 0)).toBeGreaterThan(0);

      // Drive the turn cycle around to the caster's GENUINELY next turn-end (`smoke-charges.test.ts` steps
      // 6b-6f is the worked CLI sequence this mirrors): the npc-side `target` takes its own (only)
      // turn via its inspector header's PASS (`activate_unit` + `end_turn` in one click) — this
      // closes round 1, since both sides now have zero able un-acted units.
      await passFromSheet(page, "target");
      await waitFor(
        () => stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.activated.includes("target"),
        "target's PASS (activate_unit + end_turn) lands server-side",
      );

      // Round 1 is now genuinely complete (caster + target both acted) — close it via the GM-only
      // NEXT ROUND tab. R5 (cross-round alternation): npc acted last this round, so round 2 opens
      // on pc — the caster goes `ready` again immediately.
      const nextRound = nextRoundTab(page);
      await waitFor(async () => (await nextRound.innerText()).includes("NEXT ROUND"), "NEXT ROUND becomes legal once round 1's able units have all acted");
      await nextRound.click();
      await waitFor(() => stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.round === 2, "round 2 opens server-side");

      // The cloud must ALSO survive round 1 closing (it's not a turn_end at all — nothing should
      // touch it here).
      expect(areaEffectsOf(stack)).toHaveLength(1);

      // The caster's GENUINELY NEXT turn (round 2, one full round after the throw): take and end it
      // with its inspector header's PASS (`activate_unit` → `end_turn`) — no `set_activation` fiat
      // anywhere. THIS is the turn-end the cloud's `source_next_turn_end` expiry is actually keyed to.
      await waitFor(async () => (await tokenState(page, "caster")) === "ready", "the caster is drawn READY in round 2");
      await passFromSheet(page, "caster");

      // Establish the dispersal WINDOW first (worktree `CLAUDE.md`'s hollow-negative guard): the
      // retained log's `area_expiry` resolution is the positive, server-confirmed witness that
      // the turn-end area expiry actually fired, BEFORE polling the canvas down to empty.
      await waitFor(
        () => stack.world.resolveEncounter(ENCOUNTER_ID).retainedLog().some((e) => e.tier === "resolution" && e.kind === "area_expiry"),
        "the area_expiry resolution lands in the retained log after the caster's genuinely-next end_turn",
      );
      expect(areaEffectsOf(stack)).toHaveLength(0);

      // NOW the absence assertion means something: if the render side ever stopped tearing its fill
      // down on a genuine dispersal, this poll times out and the test fails — the exact bug class
      // (a dispersed cloud whose Graphics linger on screen) this project exists to kill.
      await page.waitForFunction(() => (window.__combatBoardDebug?.getAreaEffectCount() ?? -1) === 0, { timeout: 8000 });

      await page.screenshot({ path: SMOKE_AREA_DISPERSED_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[smoke-area] cloud-dispersed board screenshot → ${SMOKE_AREA_DISPERSED_SHOT}`);
    } finally {
      await page.close();
    }
  }, 45000);
});
