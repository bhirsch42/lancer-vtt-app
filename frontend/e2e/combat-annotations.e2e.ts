/**
 * Flow — **draw annotations**. Real-browser proof that the board tool rail's Line/Draw/Erase (`BoardToolRail.tsx`, reachable by GM AND
 * player alike) actually reaches the canvas → ws → server path: the geometry (distance-threshold
 * sampling, RDP simplification, the point cap) is unit-tested without a canvas
 * (`combatDrawing.test.ts`); this guards the UI wiring the unit tests can't reach — the palette
 * buttons, the `CombatStage` pointer gestures (polyline click-accumulate + Enter-to-finish,
 * freehand drag), and the authorship stamp landing correctly per role.
 *
 * It boots a bare 16×16 square encounter (no combatants needed — Draw doesn't touch them) plus a
 * player-owned pilot roster, and drives TWO real clients:
 *
 *   - **GM** logs in, opens `/combat/$id` (default PLAY — Draw never needs EDIT), draws a 3-vertex
 *     **polyline** (click, click, click, Enter) in the default green, then picks the cyan swatch
 *     and draws a **freehand** stroke (a real drag). Both land in the server's authoritative
 *     `EncounterState.annotations`, correctly shaped (`kind`, `color`, `authorSlotId: "gm"`).
 *   - The GM makes the encounter active; a **player** joins via the menubar COMBAT tab (PLAY-locked, same as
 *     `player-combat-surface.e2e.ts`) and draws its OWN 2-vertex polyline — landing with
 *     `authorSlotId` stamped to the PLAYER'S slot, never the GM's — the forge-proof
 *     `canIssueEncounter` gate, exercised end-to-end rather than just at the reducer.
 *
 * Assertions read the backend's authoritative `state.annotations` throughout — the real source of
 * truth, exactly like `room-autowall.e2e.ts`/`combat-windows.e2e.ts` read `state.rooms`/`state.edges`
 * rather than trying to introspect konva canvas pixels (not DOM-observable). "Present in both roles'
 * views" is proven by keeping BOTH clients open and connected for the whole flow, polling the SAME
 * server state each draws into, and asserting neither page threw a render error (`pageerror`) at any
 * point — including after the OTHER role's stroke arrives over the live ws broadcast. Screenshots are
 * the human eyeball layer (holo stroke fidelity is not asserted here).
 *
 * A SECOND test covers the **select gesture**: click-select +
 * double-click-inspect + Delete-key erase, driven by THREE real clients (GM + two non-GM players,
 * `pilot-1`/`pilot-2` — a cross-owner denial needs two DIFFERENT non-GM authors, since the GM bypasses
 * the ownership gate entirely). It proves, all against the server's authoritative state: two-client
 * sync (a player stroke reaches the GM, a GM stroke reaches a player), cross-owner erase REJECTED
 * (the stroke survives, a `[role="alert"]` rejection toast surfaces on the denied client), own-erase
 * ALLOWED, an undo restoring the erased stroke synced across clients, recolor via the tiny inspector,
 * and the inspector's OWNERSHIP AFFORDANCE (a non-owner/non-GM viewer sees a read-only label, no
 * recolor/delete controls) — while the Delete key itself is proven to still route through the real
 * server gate regardless of that affordance — the UI must never be the only guard.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { applyEncounter, emptyEncounter, gridExtent, type Annotation, type AnnotationId, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { ExtraSlot, Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { armPen, armRailTool, gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer, railTool } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "annotations";
const ENCOUNTER_NAME = "Sketch Deck";
const CELL = 40;
/** A second, non-GM player slot for the cross-owner-erase proof — a DENIAL needs two DIFFERENT
 *  non-GM authors, since the GM bypasses `canIssueEncounter`'s ownership gate entirely. */
const BOB_SLOT = "pilot-2";
const BOB_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: BOB_SLOT, name: BOB_SLOT_NAME, role: "player", token: "tok-bob-e2e" }];
const SHOT_DIR = shotDir();
const GM_SHOT = process.env.ANNOTATIONS_GM_SHOT ?? `${SHOT_DIR}/combat-annotations-gm.png`;
const PLAYER_SHOT = process.env.ANNOTATIONS_PLAYER_SHOT ?? `${SHOT_DIR}/combat-annotations-player.png`;

/** A bare 16×16 square encounter — Draw needs only a board, no combatants. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 16 })).state;
  return s;
}

/** The server's authoritative encounter state (the real source of truth). */
function serverState(stack: Stack): EncounterState {
  return stack.world.resolveEncounter(ENCOUNTER_ID).state;
}

/** Every persisted annotation, oldest-first by nothing-in-particular (object insertion order). */
function annotations(stack: Stack): Annotation[] {
  return Object.values(serverState(stack).annotations ?? {});
}

/** Set the table scene server-side (an encounter, or narrative for null) (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("draw annotations (Phase 2-3)", () => {
  let stack: Stack;
  const viewByPage = new Map<Page, { x: number; y: number }>();
  const errorsByPage = new Map<Page, string[]>();

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      extraSlots: EXTRA_SLOTS,
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Track uncaught page-side JS errors so a later assertion can prove a client rendered every
   *  annotation (including one authored by the OTHER role, over the live ws broadcast) without a
   *  konva/React crash — the closest this suite gets to "the canvas actually drew it" without
   *  pixel-diffing (which no other flow here does either — see the module doc). */
  function trackErrors(page: Page): void {
    const errors: string[] = [];
    errorsByPage.set(page, errors);
    page.on("pageerror", (err) => errors.push(String(err)));
  }

  /** The page-pixel screen point for a WORLD-px (scale-1) board point, from the captured one-time
   *  centred view + the wrap's screen offset — the same technique `room-autowall.e2e.ts`'s
   *  `cellCenter` uses, minus the cell→px multiplication (annotation points are already world-px). */
  async function screenPoint(page: Page, world: { x: number; y: number }): Promise<{ x: number; y: number }> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const view = viewByPage.get(page);
    if (!view) throw new Error("screenPoint: capture the view first");
    return { x: wrap.x + view.x + world.x, y: wrap.y + view.y + world.y };
  }

  /** Capture the stage's one-time centred view (the board never re-centres after first measure). */
  async function captureView(page: Page): Promise<void> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(serverState(stack));
    viewByPage.set(page, {
      x: Math.round((wrap.width - ext.width * CELL) / 2),
      y: Math.round((wrap.height - ext.height * CELL) / 2),
    });
  }

  /** Pick a stroke color swatch (only rendered while a draw tool is armed). */
  async function pickColor(page: Page, color: "cyan" | "amber" | "pink" | "green"): Promise<void> {
    await page.getByRole("button", { name: `${color} stroke` }).click();
  }

  /** Draw a click-vertex polyline through `vertices` (world px), finished with Enter. */
  async function drawPolyline(page: Page, vertices: { x: number; y: number }[]): Promise<void> {
    for (const v of vertices) {
      const p = await screenPoint(page, v);
      await page.mouse.click(p.x, p.y);
    }
    await page.keyboard.press("Enter");
  }

  /** Draw a freehand drag through `path` (world px) — a real mousedown → move × N → mouseup. */
  async function drawFreehand(page: Page, path: { x: number; y: number }[]): Promise<void> {
    const first = path[0];
    if (!first) throw new Error("drawFreehand: empty path");
    const start = await screenPoint(page, first);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const w of path.slice(1)) {
      const p = await screenPoint(page, w);
      await page.mouse.move(p.x, p.y);
    }
    await page.mouse.up();
  }

  /** Drag the armed ERASER through `path` (world px) — a real mousedown → move × N → mouseup,
   *  the exact same shape as {@link drawFreehand} (the eraser gesture mirrors freehand's own). */
  async function dragEraser(page: Page, path: { x: number; y: number }[]): Promise<void> {
    const first = path[0];
    if (!first) throw new Error("dragEraser: empty path");
    const start = await screenPoint(page, first);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const w of path.slice(1)) {
      const p = await screenPoint(page, w);
      await page.mouse.move(p.x, p.y);
    }
    await page.mouse.up();
  }

  /** Click-select a stroke at its (world-px) anchor point — the plain select gesture. */
  async function selectAnnotationAt(page: Page, world: { x: number; y: number }): Promise<void> {
    const p = await screenPoint(page, world);
    await page.mouse.click(p.x, p.y);
  }

  /** Double-click a stroke at its anchor point to open the tiny inspector. */
  async function inspectAnnotationAt(page: Page, world: { x: number; y: number }): Promise<void> {
    const p = await screenPoint(page, world);
    await page.mouse.dblclick(p.x, p.y);
    await page.locator(".combat-annot-inspector").waitFor({ timeout: 5000 });
  }

  /** Every annotation id already present, as a set — diff against a later snapshot to find what a
   *  gesture just added (robust across a describe block whose earlier tests keep growing the state). */
  function annotationIdSet(stack: Stack): Set<AnnotationId> {
    return new Set(annotations(stack).map((a) => a.id));
  }

  test("GM draws a polyline + a freehand stroke; a joining player's own stroke is separately owned; both clients render every stroke without error", async () => {
    // ── GM: open the surface (default PLAY — Draw never needs EDIT), draw a 3-vertex polyline in
    // the default color, then switch to cyan and draw a freehand stroke. ─────────────────────────
    const gmPage = await stack.newPage();
    trackErrors(gmPage);
    await gmPage.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await railTool(gmPage, "pen").waitFor({ timeout: 10000 }); // the tool rail is up
    await gmPage.waitForTimeout(150); // let the first ResizeObserver measure + centre settle
    await captureView(gmPage);

    await armPen(gmPage, "polyline");
    await drawPolyline(gmPage, [
      { x: 80, y: 80 },
      { x: 200, y: 100 },
      { x: 150, y: 220 },
    ]);
    await waitFor(() => annotations(stack).length === 1);
    const poly = annotations(stack)[0]!;
    expect(poly.kind).toBe("polyline");
    expect(poly.points).toHaveLength(3); // verbatim — no simplification
    expect(poly.color).toBe("green"); // DEFAULT_ANNOTATION_COLOR — no swatch picked yet
    expect(poly.authorSlotId).toBe("gm");

    await pickColor(gmPage, "cyan");
    // D puts the armed Pen down (the rail's keys go through the root listener); Freehand re-arms it.
    await gmPage.keyboard.press("d");
    await railTool(gmPage, "pen").and(gmPage.locator('[aria-pressed="false"]')).waitFor({ timeout: 5000 });
    await armPen(gmPage, "freehand");
    await drawFreehand(gmPage, [
      { x: 300, y: 300 },
      { x: 340, y: 260 },
      { x: 380, y: 320 },
      { x: 420, y: 270 },
      { x: 460, y: 330 },
    ]);
    await waitFor(() => annotations(stack).length === 2);
    const free = annotations(stack).find((a) => a.kind === "freehand");
    expect(free).toBeDefined();
    expect(free!.color).toBe("cyan");
    expect(free!.authorSlotId).toBe("gm");
    expect(free!.points.length).toBeGreaterThanOrEqual(2);

    await gmPage.waitForTimeout(150);
    await gmPage.screenshot({ path: GM_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-annotations] GM view (polyline + freehand) → ${GM_SHOT}`);

    // ── The GM makes the fight active; a PLAYER joins and draws its OWN polyline. ─────────────────
    await setActive(stack, ENCOUNTER_ID);
    const playerPage = await stack.newPage();
    trackErrors(playerPage);
    await playerPage.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(playerPage, stack.frontendUrl);
    await playerPage.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(playerPage);
    await playerPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    // The two GM strokes already reached this client over the join snapshot — no render crash yet.
    await railTool(playerPage, "pen").waitFor({ timeout: 10000 }); // the rail is up for a player too
    await playerPage.waitForTimeout(150);
    await captureView(playerPage);

    // The player arms the Pen in Polygon by its key, L.
    await playerPage.keyboard.press("l");
    await playerPage.locator('.combat-tool-rail [data-pen-mode="polyline"][aria-pressed="true"]').waitFor({ timeout: 5000 }); // L armed Polygon
    await drawPolyline(playerPage, [
      { x: 500, y: 80 },
      { x: 560, y: 160 },
    ]);
    await waitFor(() => annotations(stack).length === 3);
    const playerStroke = annotations(stack).find((a) => a.authorSlotId === PLAYER_SLOT);
    expect(playerStroke).toBeDefined();
    expect(playerStroke!.kind).toBe("polyline");
    expect(playerStroke!.authorSlotId).not.toBe("gm"); // the forge-proof stamp — never the GM's

    // The player's stroke syncs back to the STILL-OPEN GM client over the live broadcast.
    await waitFor(() => annotations(stack).length === 3);
    await gmPage.waitForTimeout(200); // let the GM's own render settle after the broadcast lands

    await playerPage.waitForTimeout(150);
    await playerPage.screenshot({ path: PLAYER_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-annotations] player view (all three strokes) → ${PLAYER_SHOT}`);

    // Both clients rendered every stroke — including the cross-role ones that arrived over the wire
    // (the GM's two + the join snapshot on the player, the player's one broadcast back to the GM) —
    // with no uncaught page-side error at any point in the flow.
    expect(errorsByPage.get(gmPage)).toEqual([]);
    expect(errorsByPage.get(playerPage)).toEqual([]);

    await gmPage.close();
    await playerPage.close();
  }, 60000);

  test("select / erase / recolor (Phase 3.1): two-client sync, cross-owner erase DENIED (survives + toast), own-erase ALLOWED + undo restores it (synced), recolor, ownership affordance", async () => {
    await setActive(stack, ENCOUNTER_ID); // still the active fight (idempotent if test 1 already set it)

    // Three clients on the SAME fight: GM + two DIFFERENT non-GM players (a cross-owner denial needs
    // two non-GM authors — the GM bypasses the ownership gate entirely).
    const gm = await stack.newPage();
    const p1 = await stack.newPage();
    const p2 = await stack.newPage();
    trackErrors(gm);
    trackErrors(p1);
    trackErrors(p2);
    await gm.setViewportSize({ width: 1440, height: 900 });
    await p1.setViewportSize({ width: 1440, height: 900 });
    await p2.setViewportSize({ width: 1440, height: 900 });

    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gm.waitForTimeout(150);
    await captureView(gm);

    await loginAsPlayer(p1, stack.frontendUrl, "Pilot One");
    await gotoStage(p1, stack, ENCOUNTER_ID);
    await p1.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await p1.waitForTimeout(150);
    await captureView(p1);

    await loginAsPlayer(p2, stack.frontendUrl, BOB_SLOT_NAME);
    await gotoStage(p2, stack, ENCOUNTER_ID);
    await p2.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await p2.waitForTimeout(150);
    await captureView(p2);

    // ── P1 draws its OWN 2-vertex polyline S1 (a fresh region, clear of test 1's strokes). ─────────
    let before = annotationIdSet(stack);
    await armPen(p1, "polyline");
    const s1Points = [{ x: 100, y: 450 }, { x: 220, y: 450 }];
    await drawPolyline(p1, s1Points);
    await waitFor(() => annotations(stack).length === before.size + 1);
    const s1 = annotations(stack).find((a) => !before.has(a.id))!;
    expect(s1.authorSlotId).toBe(PLAYER_SLOT);
    // Disarm Draw on P1's OWN client before any select gesture: `drawTool` is local per-client UI
    // state (never synced), and finishing a polyline via Enter does NOT auto-disarm the tool (it
    // stays armed for the next stroke) — a click while still armed would accumulate a fresh vertex
    // instead of selecting (`AnnotationsLayer`'s `selectable = drawTool === null` guard).
    await armRailTool(p1, "select");

    // TWO-CLIENT SYNC #1 — P1's stroke reaches the GM (and Bob) over the live broadcast: the server
    // state both other clients poll is the SAME state P1 just wrote into (the real source of truth —
    // no separate "did the GM's canvas draw it" assertion; `errorsByPage` at the end proves it didn't
    // crash either renderer).
    await waitFor(() => annotations(stack).some((a) => a.id === s1.id));
    await gm.waitForTimeout(150);
    await p2.waitForTimeout(150);

    // ── GM draws a freehand stroke S2 (a second fresh region). ──────────────────────────────────────
    before = annotationIdSet(stack);
    await armPen(gm, "freehand");
    const s2Points = [{ x: 350, y: 450 }, { x: 390, y: 410 }, { x: 430, y: 470 }, { x: 470, y: 420 }];
    await drawFreehand(gm, s2Points);
    await waitFor(() => annotations(stack).length === before.size + 1);
    const s2 = annotations(stack).find((a) => !before.has(a.id))!;
    expect(s2.authorSlotId).toBe("gm");

    // TWO-CLIENT SYNC #2 — the GM's stroke reaches BOTH players over the live broadcast.
    await waitFor(() => annotations(stack).some((a) => a.id === s2.id));
    await p1.waitForTimeout(150);
    await p2.waitForTimeout(150);

    // ── CROSS-OWNER ERASE REJECTION — Bob selects P1's S1 and presses Delete: DENIED. ──────────────
    const beforeDenyCount = annotations(stack).length;
    await selectAnnotationAt(p2, s1Points[0]!);
    await p2.keyboard.press("Delete");
    // No positive event to await on a no-op — settle, then assert NOTHING changed server-side.
    await p2.waitForTimeout(400);
    expect(annotations(stack).length).toBe(beforeDenyCount);
    expect(annotations(stack).some((a) => a.id === s1.id)).toBe(true); // S1 SURVIVES the denied attempt
    // The real server gate fired (not a client-side no-op): Bob's client shows the rejection toast.
    await p2.locator('[role="alert"]').waitFor({ timeout: 5000 });
    expect((await p2.locator('[role="alert"]').innerText()).toLowerCase()).toContain("not permitted");

    // ── OWN-ERASE ALLOWED — P1 selects its OWN S1 and presses Delete: applied. ──────────────────────
    await selectAnnotationAt(p1, s1Points[0]!);
    await p1.keyboard.press("Delete");
    await waitFor(() => !annotations(stack).some((a) => a.id === s1.id));
    // Synced to the other two clients (the server-authoritative removal, not a local-only optimistic
    // change that only P1 sees).
    await gm.waitForTimeout(150);
    await p2.waitForTimeout(150);
    expect(annotations(stack).some((a) => a.id === s1.id)).toBe(false);

    // ── UNDO restores it, synced across clients — undo is PER-ACTOR (`EncounterHistory`), so P1
    // (who issued the erase) undoes it via its OWN Undo button, not the GM's or Bob's. ──────────────
    const undoBtn = p1.getByRole("button", { name: /^Undo/ });
    await undoBtn.waitFor({ timeout: 5000 });
    expect(await undoBtn.isDisabled()).toBe(false);
    await undoBtn.click();
    await waitFor(() => annotations(stack).some((a) => a.id === s1.id));
    await gm.waitForTimeout(150);
    await p2.waitForTimeout(150);
    expect(annotations(stack).some((a) => a.id === s1.id)).toBe(true); // restored, and visible to the other two

    // ── RECOLOR — Bob draws its OWN stroke S3, opens its tiny inspector, and recolors it. ───────────
    before = annotationIdSet(stack);
    await armPen(p2, "polyline");
    const s3Points = [{ x: 550, y: 450 }, { x: 610, y: 500 }];
    await drawPolyline(p2, s3Points);
    await waitFor(() => annotations(stack).length === before.size + 1);
    const s3 = annotations(stack).find((a) => !before.has(a.id))!;
    expect(s3.authorSlotId).toBe(BOB_SLOT);
    expect(s3.color).toBe("green"); // DEFAULT_ANNOTATION_COLOR — no swatch picked for this stroke
    await armRailTool(p2, "select"); // disarm Draw on Bob's client before the select gesture below

    await inspectAnnotationAt(p2, s3Points[0]!);
    // Bob owns S3 — the inspector shows the recolor swatches (not the read-only label).
    expect(await p2.locator(".combat-annot-inspector-readonly").count()).toBe(0);
    await p2.getByRole("button", { name: "recolor amber" }).click();
    await waitFor(() => annotations(stack).find((a) => a.id === s3.id)?.color === "amber");
    await gm.waitForTimeout(150);
    await p1.waitForTimeout(150);
    expect(annotations(stack).find((a) => a.id === s3.id)?.color).toBe("amber"); // synced

    // ── OWNERSHIP AFFORDANCE — P1 double-clicks S2 (the GM's stroke, not P1's own): the tiny
    // inspector shows a READ-ONLY label, no recolor/delete controls — a UI convenience, never the
    // actual wall, which is the server gate proven above. ────────────────────────────────────────
    await inspectAnnotationAt(p1, s2Points[0]!);
    expect(await p1.locator(".combat-annot-inspector-readonly").count()).toBe(1);
    expect((await p1.locator(".combat-annot-inspector-readonly").innerText()).toLowerCase()).toContain("gm");
    expect(await p1.locator(".combat-annot-inspector-swatches").count()).toBe(0);
    expect(await p1.locator(".combat-annot-inspector-delete").count()).toBe(0);
    await p1.keyboard.press("Escape"); // close the inspector — also proves Escape doesn't erase anything

    // ── SECOND-SITE REACHABILITY WITNESS: P1 (non-owner, non-GM) inspects S3 — BOB'S stroke, not the GM's. The GM case just above can't discriminate a
    // raw-id leak: the slug "gm" and the display name "GM" coincide case-insensitively, so it passes
    // whether or not the ownership line resolves. Bob's slug ("pilot-2") and callsign ("Pilot Two")
    // genuinely diverge, so this is the real positive witness — establish the window (a non-owner
    // opens the inspector on someone else's annotation), assert the real callsign renders, THEN,
    // inside that same window, assert it is never the raw `authorSlotId`.
    await inspectAnnotationAt(p1, s3Points[0]!);
    expect(await p1.locator(".combat-annot-inspector-readonly").count()).toBe(1);
    const readonlyText = await p1.locator(".combat-annot-inspector-readonly").innerText();
    expect(readonlyText).toContain(BOB_SLOT_NAME); // positive: the real callsign renders
    expect(readonlyText).not.toContain(BOB_SLOT); // negative, inside the established window: never the raw slug
    await p1.keyboard.press("Escape");

    // No uncaught page-side error at any point across all three clients, including after every
    // cross-client broadcast (draw, deny, erase, undo, recolor).
    expect(errorsByPage.get(gm)).toEqual([]);
    expect(errorsByPage.get(p1)).toEqual([]);
    expect(errorsByPage.get(p2)).toEqual([]);

    await gm.close();
    await p1.close();
    await p2.close();
  }, 90000);

  test("drag eraser (map-cleanup-tools Phase 3): a GM drag erases a cross-author pair as ONE undo unit, leaving a third stroke standing; a player's drag-erase across a MIXED region only removes her own, leaves the other's standing, no rejection toast", async () => {
    await setActive(stack, ENCOUNTER_ID); // still the active fight (idempotent if an earlier test already set it)

    const gm = await stack.newPage();
    const p1 = await stack.newPage();
    const p2 = await stack.newPage();
    trackErrors(gm);
    trackErrors(p1);
    trackErrors(p2);
    await gm.setViewportSize({ width: 1440, height: 900 });
    await p1.setViewportSize({ width: 1440, height: 900 });
    await p2.setViewportSize({ width: 1440, height: 900 });

    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gm.waitForTimeout(150);
    await captureView(gm);

    await loginAsPlayer(p1, stack.frontendUrl, "Pilot One");
    await gotoStage(p1, stack, ENCOUNTER_ID);
    await p1.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await p1.waitForTimeout(150);
    await captureView(p1);

    await loginAsPlayer(p2, stack.frontendUrl, BOB_SLOT_NAME);
    await gotoStage(p2, stack, ENCOUNTER_ID);
    await p2.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await p2.waitForTimeout(150);
    await captureView(p2);

    // ── Seed three FRESH strokes in a row, one per author, in a region clear of every earlier
    // test's marks (y=580, well below test 2's y≈410-500 band): GM's gS, P1's aS, Bob's bS — a
    // straight horizontal layout so ONE eraser drag can cross an exact, chosen subset. ────────────
    let before = annotationIdSet(stack);
    await armPen(gm, "polyline");
    await drawPolyline(gm, [{ x: 50, y: 580 }, { x: 130, y: 580 }]);
    await waitFor(() => annotations(stack).length === before.size + 1);
    const gS = annotations(stack).find((a) => !before.has(a.id))!;
    expect(gS.authorSlotId).toBe("gm");
    await armRailTool(gm, "select"); // disarm before the erase drag below

    before = annotationIdSet(stack);
    await armPen(p1, "polyline");
    await drawPolyline(p1, [{ x: 200, y: 580 }, { x: 280, y: 580 }]);
    await waitFor(() => annotations(stack).length === before.size + 1);
    const aS = annotations(stack).find((a) => !before.has(a.id))!;
    expect(aS.authorSlotId).toBe(PLAYER_SLOT);
    await armRailTool(p1, "select"); // disarm

    before = annotationIdSet(stack);
    await armPen(p2, "polyline");
    await drawPolyline(p2, [{ x: 350, y: 580 }, { x: 430, y: 580 }]);
    await waitFor(() => annotations(stack).length === before.size + 1);
    const bS = annotations(stack).find((a) => !before.has(a.id))!;
    expect(bS.authorSlotId).toBe(BOB_SLOT);
    await armRailTool(p2, "select"); // disarm

    // Let all three strokes sync to every client before the erase drag.
    await waitFor(
      () =>
        annotations(stack).some((a) => a.id === gS.id) &&
        annotations(stack).some((a) => a.id === aS.id) &&
        annotations(stack).some((a) => a.id === bS.id),
    );
    await gm.waitForTimeout(150);
    await p1.waitForTimeout(150);
    await p2.waitForTimeout(150);

    // ── GM DRAG-ERASE across exactly TWO of the three (gS + aS — a cross-author pair, the GM's OWN
    // stroke AND a player's, in the SAME drag, since the GM may erase anyone's), leaving bS
    // untouched. ────────────────────────────────────────────────────────────────────────────────
    const beforeErase = annotations(stack).length;
    await armRailTool(gm, "erase");
    // Mid-drag, before the release: the eraser shows its ring at its reach, and a stroke it has
    // passed over is already gone from this board while the server still has it (the erase commits
    // once, on release).
    const start = await screenPoint(gm, { x: 20, y: 580 });
    await gm.mouse.move(start.x, start.y);
    const ring = gm.locator(".combat-eraser-ring");
    await ring.waitFor({ state: "visible", timeout: 5000 });
    const ringBox = (await ring.boundingBox())!;
    const radiusPx = Number(await ring.getAttribute("data-radius-px"));
    expect(Math.abs(ringBox.width / 2 - radiusPx)).toBeLessThan(1);
    await gm.mouse.down();
    const mid = await screenPoint(gm, { x: 160, y: 580 });
    await gm.mouse.move(mid.x, mid.y);
    await gm.waitForFunction((id) => !window.__combatBoardDebug!.getAnnotationIds().includes(id), gS.id, { timeout: 5000 }); // gone from the board mid-drag
    expect(annotations(stack).some((a) => a.id === gS.id)).toBe(true); // not sent yet
    const end = await screenPoint(gm, { x: 300, y: 580 });
    await gm.mouse.move(end.x, end.y);
    await gm.mouse.up();
    // POSITIVE WITNESS FIRST — the erase actually landed (both targeted strokes gone) — established
    // before any absence claim about the third stroke.
    await waitFor(() => !annotations(stack).some((a) => a.id === gS.id) && !annotations(stack).some((a) => a.id === aS.id));
    expect(annotations(stack).length).toBe(beforeErase - 2); // EXACTLY two remove_annotations landed
    expect(annotations(stack).some((a) => a.id === bS.id)).toBe(true); // the THIRD survives
    await armRailTool(gm, "select"); // disarm

    // Both player clients see the SAME server-authoritative removal (their own render doesn't throw
    // rendering the broadcast that pulls two strokes out from under them) — the same "shared
    // server-state + no page error" proof of cross-client sync the rest of this file uses.
    await p1.waitForTimeout(200);
    await p2.waitForTimeout(200);
    expect(annotations(stack).some((a) => a.id === gS.id)).toBe(false);
    expect(annotations(stack).some((a) => a.id === aS.id)).toBe(false);

    // ── ONE UNDO restores BOTH — the whole drag committed as ONE `batch`, hence one undo entry
    // — the whole erase drag is one command, so it is one undo entry. ─────────────────────────────
    const gmUndoBtn = gm.getByRole("button", { name: /^Undo/ });
    await gmUndoBtn.waitFor({ timeout: 5000 });
    expect(await gmUndoBtn.isDisabled()).toBe(false);
    await gmUndoBtn.click();
    await waitFor(() => annotations(stack).some((a) => a.id === gS.id) && annotations(stack).some((a) => a.id === aS.id));
    expect(annotations(stack).length).toBe(beforeErase); // back to the pre-erase count — ONE undo, BOTH restored
    await p1.waitForTimeout(150);
    await p2.waitForTimeout(150);

    // ── PLAYER DRAG-ERASE across a MIXED region (P1's OWN restored stroke aS + Bob's bS): only aS
    // is removed, bS survives, and — the positive proof of the client-side filter doing its job —
    // no rejection toast appears (an unfiltered batch containing Bob's stroke would be denied
    // WHOLESALE server-side and erase nothing at all, per `permissions.ts`'s `batch` gate). ─────────
    const beforeMixed = annotations(stack).length;
    await armRailTool(p1, "erase");
    await dragEraser(p1, [{ x: 180, y: 580 }, { x: 320, y: 580 }, { x: 460, y: 580 }]);
    // POSITIVE WITNESS — P1's own erase actually landed (proves the drag reached the server and
    // something real happened, not a silently-dead gesture) BEFORE any absence claim.
    await waitFor(() => !annotations(stack).some((a) => a.id === aS.id));
    expect(annotations(stack).length).toBe(beforeMixed - 1); // exactly ONE removed — hers, not Bob's
    expect(annotations(stack).some((a) => a.id === bS.id)).toBe(true); // Bob's SURVIVES
    expect(annotations(stack).some((a) => a.id === gS.id)).toBe(true); // the GM's (outside the drag path) — unrelated control
    // NOW, inside that established window, the absence claim: no rejection toast on P1's client.
    expect(await p1.locator('[role="alert"]').count()).toBe(0);
    await armRailTool(p1, "select"); // disarm

    expect(errorsByPage.get(gm)).toEqual([]);
    expect(errorsByPage.get(p1)).toEqual([]);
    expect(errorsByPage.get(p2)).toEqual([]);

    await gm.close();
    await p1.close();
    await p2.close();
  }, 90000);
});
