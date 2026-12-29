/**
 * Flow — the browser-tier proof that `t_ace:1` ("Acrobatics") REACHES a real pilot from COMBAT.app:
 * the election affordance's appearance is conditional on frozen state, the on-miss reposition's
 * consequence is canvas, and the Agility save bonus is card text — all three invisible to a headless
 * assertion. `packages/rules/src/encounter/aceReachability.test.ts` proves the arms at the engine
 * tier over a real `spawnMech`; this file is the browser half that tier cannot stand in for.
 *
 * **Registered content, real freeze.** Every mech that matters for the STATUS-adjacent assertions is
 * a real `deployMech` (the frontend's own `spawnMech` call site) over a `PilotData` carrying
 * `talents: { t_ace: 1 }` and the real `ms_type_i_flight_system`, against the REAL shipped
 * `packs/core-rulebook/sidecar`. `bootStack`'s `InMemoryWorldStore` fixture does NOT auto-load that
 * sidecar — hence `readCoreRulebookSidecar()` below.
 *
 * `election` proves the mint end to end: press the row, get real, server-confirmed Flying, from
 * nothing but a real spawn and a real row. The Ace mech's own actions (the Type-I row under Use
 * Equipment, `reposition`'s attacker Skirmish) are driven from its docked token command menu
 * (`token-command-menu` Phase 4 retired the mech sheet's action grid); the mech sheet is opened only
 * to read its status pills, after the menu work. The Grenadier is a pilot on foot, and its throw
 * comes from its own command menu too (Gear → Use Frag Grenade, `pilot-command-menu` Phase 3). `flying-save` / `grounded-save` / `reposition` build on
 * that rather than re-deriving it: their Ace mechs are the SAME real `deployMech` shape, but the
 * `Flying` status itself is seeded at fixture-construction time (`statuses: [{ name: "Flying", … }]`)
 * instead of pressed through the UI again. That is not a freeze bypass — `Combatant.statuses` is the
 * deliberately runtime-attachable lane (`CLAUDE.md` "Composable entities: capabilities over kinds"),
 * unlike the `pilotEffectIds`/`affordances`/tag-ref freezes, and every sibling flow seeds statuses
 * directly the same way.
 *
 * **Four fixture constraints, each of which silently breaks this flow if violated:**
 *
 *   1. **Grant Flying AFTER the ace's turn has ended, via the real `apply_status`.** The reducer's
 *      fall trigger (`reducer.ts`, `case "end_turn"`) strips Flying from a unit that spent NONE of
 *      its move budget that turn — expiry is irrelevant, `until_removed` included. Seeding Flying
 *      before `end_turn` means it is simply gone by the time the assertion looks.
 *   2. **Issue `set_table_scene` in `beforeAll`.** A PLAYER is admitted to
 *      `/combat/$encounterId` only when it equals the live `activeEncounterId`
 *      (`routes/combat.tsx`); without it the player page sits un-admitted and `.combat-stage-wrap`
 *      never mounts.
 *   3. **The grenade thrower is a SEPARATE real on-foot pilot combatant, never the Ace mech
 *      itself.** `spawnMech` freezes NO `pilotGearEffectIds` and mints NO composite gear-action row
 *      (only `spawnPilot`/`spawnDismountedPilot` do), so a mech whose pilot carries
 *      `pg_frag_grenades` never grows a Frag Grenade row. Using a separate thrower also makes every
 *      throw a genuine cross-combatant one rather than a self-throw.
 *   4. **Drive the direction click from the PLAYER's page, with Ace player-owned.** The GM's own
 *      window renders the direction prompt, but the click-a-cell gesture completing from the GM's
 *      page is not a proven path anywhere in this suite; `reaction-direction.e2e.ts` only ever
 *      drives it from the defender's page.
 *
 * `t_ace:1`'s clause carries `optional: true` + `name: "ace_acrobatics"`, so the on-miss reposition
 * is routed off the unprompted on_miss production bus and onto the attack outcome's reactions as a
 * self-routed offer whose decider is the missed defender. The consent step this flow drives is
 * therefore RAW's "you MAY fly up to 2 spaces", and the reaction it spends is the 1/round cost that
 * keeps every incoming miss from granting another free reposition.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { Page } from "playwright-core";
import { deployMech, deployPilot } from "../src/lib/encounter/deploy";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { clickMenuRow, commandMenu, gotoStage, loginAsGm, loginAsPlayer, menuAction, menuCard, narratedSaveRows, openResultCard, openUnitSheet, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const TYPE_I = "ms_type_i_flight_system";
const ACE_TALENT = "t_ace";
const ACE_MECH_NAME = "Warbler";
const ATTACKER_NAME = "Attacker";
const FRAG_GRENADES = "pg_frag_grenades";
const GRENADIER_NAME = "Grenadier";

const ELECTION_ENC = "ace-flight-election";
const FLYING_SAVE_ENC = "ace-flight-save-flying";
const GROUNDED_SAVE_ENC = "ace-flight-save-grounded";
const REPOSITION_ENC = "ace-flight-reposition";

const CELL = 40;
const REPOSITION_SHOT = `${shotDir()}/ace-flight-reposition.png`;

/** `saveEncounter`'s Ace/grenadier cells — both far from the origin so neither the mech sheet
 *  nor the UNIT panel (fixed top-left, opened at (4,4) elsewhere in this file) occludes the
 *  cross-combatant throw's target click — safe distances start around x=12, the same spacing
 *  `tech-quick-targeting.e2e.ts` uses. */
const ACE_SAVE_POS = { x: 14, y: 4 };
const GRENADIER_POS = { x: 12, y: 4 };

/**
 * A real level-2 GMS Everest pilot who took Ace rank 1 and equipped Type-I Flight System —
 * mirrors `packages/rules/src/encounter/aceReachability.test.ts`'s `acePilot`. Carries no gear of
 * its own — `spawnMech` freezes NO pilot-gear row onto a mech's own bar, so the save-forcing throw
 * comes from a separate real pilot combatant (`grenadierPilot`) instead; see this file's header.
 */
function acePilot(id: string, opts: { owner?: string } = {}): PilotData {
  return {
    id,
    callsign: ACE_MECH_NAME,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: { [ACE_TALENT]: 1 },
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: ACE_MECH_NAME, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [TYPE_I] }] }],
    owner: opts.owner ?? "gm",
  };
}

/**
 * Deploy the real Ace mech, force it onto `pos`, and ACTIVATE it. `owner`, when set, assigns
 * Ace's controlling slot (default `"gm"`) — `repositionEncounter` uses a real player slot so the
 * on-miss reposition's decision prompt genuinely routes cross-actor, mirroring
 * `reaction-direction.e2e.ts`'s own defender/GM/attacker shape.
 *
 * Deliberately does NOT grant Flying — grant it via {@link grantFlying} AFTER the ace's turn has
 * ended. Granting it earlier trips the reducer's fall trigger: `end_turn` strips Flying from a
 * unit that spent none of its move budget that turn, regardless of the instance's expiry.
 */
function deployAce(s: EncounterState, compendium: ReturnType<typeof loadCoreCompendium>, args: { id: string; pos: { x: number; y: number }; owner?: string }): EncounterState {
  const { id, pos, owner } = args;
  const d = deployMech({ actorId: "gm", pilot: acePilot(id, { owner }), mechIdx: 0, compendium, combatantId: id });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: id, to: { grid: "square", x: pos.x, y: pos.y } })).state;
  next = unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: id })).state;
  return next;
}

/**
 * Grant a real, `until_removed` `Flying` status through the actual `apply_status` command (the
 * manual/GM tier — the same gesture a GM's status editor drives), never a raw state mutation.
 * Call it only AFTER the combatant's fixture turn (if any) has ended — see {@link deployAce}'s
 * doc for the fall trigger that otherwise strips it at `end_turn`.
 */
function grantFlying(s: EncounterState, combatantId: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "apply_status", actorId: "gm", combatantId, status: "Flying" })).state;
}

/**
 * A real, on-foot PILOT combatant (no mech) carrying `pg_frag_grenades` — the save-forcing means
 * for `flying-save`/`grounded-save`. `spawnMech` freezes NO pilot-gear row onto a mech's own bar
 * (`packages/rules/src/encounter/pilotGearVectorMove.test.ts` asserts
 * `expect(gearRowIds).toEqual([])` for a real `spawnMech`) — the effect/action vector lives only on
 * the pilot-shaped carriers. A real `spawnPilot`'d pilot DOES carry it (that same file's paired
 * positive), so the grenade throw is a separate real combatant, never the Ace mech's own bar.
 */
function grenadierPilot(id: string): PilotData {
  return {
    id,
    callsign: GRENADIER_NAME,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [FRAG_GRENADES],
    printedMechs: {},
    mechs: [],
    owner: "gm",
  };
}

/** Deploy a real on-foot pilot (`spawnPilot` via the frontend's own `deployPilot`), force it onto `pos`, and ACTIVATE it. */
function deployGrenadier(s: EncounterState, compendium: ReturnType<typeof loadCoreCompendium>, args: { id: string; pos: { x: number; y: number } }): EncounterState {
  const { id, pos } = args;
  const d = deployPilot({ actorId: "gm", pilot: grenadierPilot(id), compendium, combatantId: id });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: id, to: { grid: "square", x: pos.x, y: pos.y } })).state;
  next = unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: id })).state;
  return next;
}

/** A hand-built attacker (its own identity carries none of the freezes under test) — mirrors `reaction-direction.e2e.ts`'s `attackerMech`. No `range` field, positioned adjacent to its target — the same no-range-uncertainty shape that flow uses. */
function attackerMech(id: string, pos: NonNullable<Combatant["pos"]>): Combatant {
  return {
    id,
    kind: "mech",
    name: ATTACKER_NAME,
    pos,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
      weapons: [{ id: "mw_plain_e2e", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      coreActionIds: ["mech:skirmish"],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** `ELECTION_ENC` — one real Ace mech, NOT flying, activated, no gear. Proves the row + press + real Flying. */
function electionEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ELECTION_ENC, "Ace Flight Election", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
  s = deployAce(s, compendium, { id: "ace", pos: { x: 4, y: 4 } });
  return s;
}

/**
 * `FLYING_SAVE_ENC` / `GROUNDED_SAVE_ENC` — a real Ace mech (`flying` seeds the real-shaped
 * status directly, see header) plus a SEPARATE real on-foot Grenadier pilot carrying Frag
 * Grenades (a mech carries no pilot-gear row of its own). Ace ends its own turn so the
 * Grenadier can be the active actor that spends the Quick action (mirrors `repositionEncounter`'s
 * established deploy → end_turn → deploy-and-activate-the-next-actor shape).
 */
function saveEncounter(id: string, title: string, flying: boolean): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 10 })).state;
  s = deployAce(s, compendium, { id: "ace", pos: ACE_SAVE_POS });
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "ace" })).state;
  s = deployGrenadier(s, compendium, { id: "grenadier", pos: GRENADIER_POS });
  // AFTER ace's turn has ended — earlier and end_turn's no-move fall trigger strips it (see
  // deployAce's doc).
  if (flying) s = grantFlying(s, "ace");
  return s;
}

/**
 * `REPOSITION_ENC` — a real, ALREADY-flying Ace mech (see header doc) adjacent to a hand-built,
 * pre-ACTIVATED attacker. Ace is owned by a real PLAYER slot (`PLAYER_SLOT`), not `"gm"` — the
 * on-miss reposition raises a cross-actor decision prompt, and `sendDecisionPrompt`
 * (`backend/src/encounterRoom.ts`) routes that to the DECIDER's own slot + every GM slot, so a
 * real player owner is what makes this a genuine cross-actor routing proof rather than a
 * same-slot GM-talking-to-itself shape.
 */
function repositionEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(REPOSITION_ENC, "Ace Flight Reposition", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  // deployAce also activates the Ace mech — end its turn immediately so the SEEDED attacker can be
  // activated instead (activate_unit hard-rejects while another combatant is mid-turn). Flying is
  // granted AFTER that end_turn: the reducer's no-move fall trigger strips Flying at end_turn
  // regardless of expiry, and this fixture deliberately doesn't chain a live election.
  s = deployAce(s, compendium, { id: "ace", pos: { x: 5, y: 4 }, owner: PLAYER_SLOT });
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "ace" })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attackerMech("atk", squareCell(4, 4)) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  s = grantFlying(s, "ace");
  return s;
}

/** Poll the AUTHORITATIVE persisted encounter snapshot until `pred` holds — never a client echo. */
async function waitForServer(args: { stack: Stack; encounterId: string; pred: (s: EncounterState) => boolean; timeoutMs?: number }): Promise<EncounterState> {
  const { stack, encounterId, pred, timeoutMs = 8000 } = args;
  let last: EncounterState | undefined;
  await waitFor(
    () => {
      last = stack.world.resolveEncounter(encounterId).state as EncounterState;
      return pred(last);
    },
    `authoritative encounter ${encounterId} state matches predicate`,
    { timeoutMs },
  );
  return last!;
}

describe.skipIf(chrome === null)("COMBAT.app — t_ace:1 reaches a real pilot (session-one-combat-readiness Phase 4.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: (encounterId) => {
        // FLYING_SAVE_ENC: d20 15 + one accuracy d6 (face 4) — a clean PASS regardless of the
        // real spawned save bonus (Everest saves are never negative), so `on_fail`'s
        // `extra_damage` branch never fires and no further dice are drawn.
        if (encounterId === FLYING_SAVE_ENC) return scriptedDiceSource([15, 4]);
        // GROUNDED_SAVE_ENC: the SAME force_save, but not flying — no accuracy die is drawn at
        // all (acc === 0 draws exactly one d20, per `packages/rules/src/dice.ts`'s `rollD20`).
        if (encounterId === GROUNDED_SAVE_ENC) return scriptedDiceSource([15]);
        // REPOSITION_ENC: the attacker's to-hit roll — d20 1, a guaranteed MISS against any real
        // spawned evasion (never assert on a real-dice hit/miss — house rule; this is a scripted
        // certainty, not a probabilistic one).
        return scriptedDiceSource([1]);
      },
      encounters: {
        [ELECTION_ENC]: { snapshot: { state: electionEncounter() } },
        [FLYING_SAVE_ENC]: { snapshot: { state: saveEncounter(FLYING_SAVE_ENC, "Ace Flight Save — Flying", true) } },
        [GROUNDED_SAVE_ENC]: { snapshot: { state: saveEncounter(GROUNDED_SAVE_ENC, "Ace Flight Save — Grounded", false) } },
        [REPOSITION_ENC]: { snapshot: { state: repositionEncounter() } },
      },
      // The real shipped core-rulebook sidecar — see readCoreRulebookSidecar's own doc. Without
      // it, both t_ace:1's clauses AND Type-I's election clause resolve against the bare
      // SEED_OVERLAY, which would make this whole file pass or fail for the wrong reason.
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture, staged because the harness mirrors production, which carries
      // this pack. Since `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is
      // skipped BY ITSELF and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting
      // it would no longer take `t_ace:1`'s own clauses down with it — but this flow asserts on
      // that content, so keep it staged (main-e2e-standing-reds-2026-09 item 8; harness.ts).
      packs: [npcPack()],
    });
    // A PLAYER is admitted to /combat/$encounterId only when it equals the live
    // activeEncounterId (routes/combat.tsx) — without this, `reposition`'s defender page is
    // refused and `.combat-stage-wrap` never mounts. GM pages are admitted regardless, so the
    // three GM-driven tests are unaffected by which encounter is active.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: REPOSITION_ENC } }, "gm");
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive the GM to a combat surface and return page/cell-pixel helpers. Wide viewport (2400px), so neither the command menu nor a sheet window at the canvas's top-left occludes the tokens this flow clicks. */
  async function openBoard(args: { encounterId: string; boardTitle: string }) {
    const { encounterId, boardTitle } = args;
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.waitForTimeout(150); // let the one-time board centring settle

    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const px = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });
    return { page, px };
  }

  /** {@link openBoard}, then open a unit's sheet by double-clicking its token. */
  async function openMechPanel(args: { encounterId: string; boardTitle: string; unitId: string; cell: { x: number; y: number } }) {
    const { page, px } = await openBoard(args);
    const panel = await openSecondPanel({ page, px, unitId: args.unitId, cell: args.cell });
    return { page, panel, px };
  }

  /** The pre-activated mech's command menu shows unasked (it is the acting unit), reading YOUR TURN. */
  async function expectActing(page: Page, unitId: string): Promise<void> {
    const menu = commandMenu(page, unitId);
    await menu.waitFor({ timeout: 15000 });
    await waitFor(async () => ((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim() === "YOUR TURN", `${unitId}'s menu reads YOUR TURN (pre-activated in the seed)`, { timeoutMs: 8000 });
  }

  /**
   * Open a unit's sheet on an ALREADY-open page (double-click its token: PLAY's sheet is the unit
   * panel, expanded, `openUnitSheet`). A later selection change carries the sheet to that unit, so
   * read it before driving another unit's menu.
   */
  async function openSecondPanel(args: { page: Page; px: (gx: number, gy: number) => { x: number; y: number }; unitId: string; cell: { x: number; y: number } }) {
    const { page, px, unitId, cell } = args;
    const panel = await openUnitSheet(page, unitId, { at: px(cell.x, cell.y) });
    await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });
    return panel;
  }

  /** Arm the pre-activated Grenadier's Frag Grenade throw from its command menu (Gear → Use Frag Grenade): targeting mode, awaiting a cell. */
  async function throwFragGrenade(page: Page): Promise<void> {
    await menuAction(page, "grenadier", ["Gear", "Use Frag Grenade"]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
  }

  /** The screen pixel of a board cell on a freshly-centred board, for a page that did NOT go through {@link openMechPanel} (mirrors `reaction-direction.e2e.ts`'s own `cellPixel`). */
  async function cellPixelOn(p: Page, encounterId: string, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
    const wrap = await p.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
  }

  test("the Type-I Flight System row exists (conditional on the real frozen/derived state, Phase 4.1's union) and pressing it grants real, server-confirmed Flying", async () => {
    const { page, px } = await openBoard({ encounterId: ELECTION_ENC, boardTitle: "Ace Flight Election" });
    await expectActing(page, "ace");

    // The granted row sits under Use Equipment on the Ace mech's command menu, live (not greyed as
    // an advisory "GM adjudicates" row).
    const menu = await menuAction(page, "ace", ["Use Equipment"]);
    const row = menuCard(menu, "equipment").locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: "Type-I Flight System" }) });
    await row.waitFor({ timeout: 10000 });
    expect((await row.getAttribute("class")) ?? "").not.toContain("is-unavail");
    expect(await row.getAttribute("aria-disabled")).toBeNull(); // a real, live row — not the advisory greyed one

    await clickMenuRow(row);

    // AUTHORITATIVE outcome: real Flying landed on the mech via the real request_activate ->
    // checkGrantedActionLegality -> resolveActivate pipeline — a real end-to-end ws round-trip
    // through this new button, not a server-side-only proof.
    const after = await waitForServer({ stack, encounterId: ELECTION_ENC, pred: (s) => !!s.combatants["ace"]?.statuses.some((st) => st.name === "Flying") });
    expect(after.combatants["ace"]!.statuses.some((st) => st.name === "Flying")).toBe(true);

    // The generic combatant.statuses -> pill mapping also shows it by name, on the mech sheet
    // (opened now, after the menu work: a sheet opens in the free lane beside the menu (`windowLane.ts`) and covers the board there).
    const panel = await openSecondPanel({ page, px, unitId: "ace", cell: { x: 4, y: 4 } });
    const pill = panel.locator(".unit-sheet-status", { hasText: "Flying" });
    await pill.waitFor({ timeout: 5000 });
    expect(await pill.count()).toBe(1);

    await page.close();
  }, 45000);

  test("the Agility save bonus is VISIBLE on the COMMS.app result card for a real, flying Ace mech", async () => {
    const { page, panel, px } = await openMechPanel({ encounterId: FLYING_SAVE_ENC, boardTitle: "Ace Flight Save — Flying", unitId: "ace", cell: ACE_SAVE_POS });
    // Positive witness the flying status is really there before reading the card — the whole
    // point of this test is that flying is what changes the card, not the row's mere presence.
    const flyingPill = panel.locator(".unit-sheet-status", { hasText: "Flying" });
    await flyingPill.waitFor({ timeout: 5000 });

    // The save-forcing throw is a SEPARATE real on-foot Grenadier combatant (a mech carries no
    // pilot-gear row of its own; see the header). Gear → Use Frag Grenade on its command menu arms
    // the cell throw.
    await throwFragGrenade(page);

    // Throw AT THE ACE MECH'S cell — a real cross-combatant throw (never a self-throw: the
    // Grenadier stands 2 cells away, well outside pg_frag_grenades' Blast 1 disk centred on Ace).
    const site = px(ACE_SAVE_POS.x, ACE_SAVE_POS.y);

    const feed = page.locator(".comms-feed");
    const countBefore = await feed.locator(".comms-line-resolution").count();
    await page.mouse.click(site.x, site.y);

    const card = await openResultCard(feed, countBefore);
    const [save] = await narratedSaveRows(card);
    if (save === undefined) throw new Error("no narrated SAVE row on the grenade's card");

    // The narrated SAVE row reads `<Ace> Agility save d20 N + B bonus + A Accuracy die beats DC D
    // — RESULT` (the narrator's `saveRow`). A real spawned Everest's flat save bonus is unknown ahead
    // of time and must never be hardcoded, so this asserts the SHAPE: flying adds the accuracy-die
    // term (`t_ace:1`'s saveCheckBonus draws a d6) beside the d20 and the flat bonus. The paired
    // negative (grounded-save below) reads the same row WITHOUT it — a discriminating pair.
    expect(save.text).toMatch(/Agility save d20 \d+ [+−] \d+ bonus \+ [1-6] Accuracy die (?:beats|meets|short of) DC \d+ — (PASS|FAIL)$/);
    // The accuracy term must not be anonymous: the sub-row names WHICH talent drew it, so a player
    // sees not just that their save rolled better while flying but why.
    expect(save.sources).toEqual(["Ace I +1"]);

    await card.screenshot({ path: `${shotDir()}/ace-flight-save-flying.png` });

    await page.close();
  }, 45000);

  test("discriminating negative: the SAME save line has NO accuracy term when the mech never elected flight", async () => {
    const { page, panel, px } = await openMechPanel({ encounterId: GROUNDED_SAVE_ENC, boardTitle: "Ace Flight Save — Grounded", unitId: "ace", cell: ACE_SAVE_POS });
    // Positive witness: confirm there is genuinely NO Flying pill before reading the card — this
    // is what makes the absent third term meaningful (the mech never elected, not a card bug).
    expect(await panel.locator(".unit-sheet-status", { hasText: "Flying" }).count()).toBe(0);

    // Same real, separate Grenadier combatant as `flying-save` — see that test's comment.
    await throwFragGrenade(page);

    const site = px(ACE_SAVE_POS.x, ACE_SAVE_POS.y);

    const feed = page.locator(".comms-feed");
    const countBefore = await feed.locator(".comms-line-resolution").count();
    await page.mouse.click(site.x, site.y);

    const card = await openResultCard(feed, countBefore);
    const [save] = await narratedSaveRows(card);
    if (save === undefined) throw new Error("no narrated SAVE row on the grenade's card");
    expect(save.text).toMatch(/Agility save d20 \d+ [+−] \d+ bonus (?:beats|meets|short of) DC \d+ — (PASS|FAIL)$/); // no accuracy-die term at all
    // With no modifier folded, the step omits its contributions entirely, so no sub-row names one.
    expect(save.sources).toEqual([]);

    await page.close();
  }, 45000);

  test("the on-miss reposition moves the token ON CANVAS, observed on authoritative server state, for a real, already-flying Ace mech whose attacker misses", async () => {
    const posBefore = stack.world.resolveEncounter(REPOSITION_ENC).state.combatants["ace"]!.pos;
    expect(posBefore).toEqual(squareCell(5, 4));

    // Cross-actor shape, mirroring `reaction-direction.e2e.ts` — the one flow that has proven a
    // client can COMPLETE this click-a-cell gesture, not merely render it. Ace is a real
    // PLAYER-owned combatant (`repositionEncounter`'s `owner: PLAYER_SLOT`), so a second page
    // logged in as that player is where the direction click is driven from. See the file header
    // for why the GM's own window is not used.
    const defender = await stack.newPage();
    await defender.setViewportSize({ width: 2400, height: 1100 });
    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await gotoStage(defender, stack, REPOSITION_ENC);
    await defender.locator(".combat-stage-wrap").waitFor({ timeout: 15000 });
    await defender.waitForTimeout(150); // let the one-time board centring settle

    const { page, px } = await openBoard({ encounterId: REPOSITION_ENC, boardTitle: "Ace Flight Reposition" });
    await expectActing(page, "atk"); // the attacker, pre-ACTIVATED in the seed

    // Attack → Skirmish → the Rifle (on no frozen mount, so its own row) arms it: targeting mode.
    await menuAction(page, "atk", ["Attack", "Skirmish", "Rifle"]);
    await targetingBanner(page).waitFor({ timeout: 10000 });

    const defenderPx = px(5, 4);
    await page.mouse.click(defenderPx.x, defenderPx.y);

    // The direction-type spatial decision routes to Ace's real controlling player + every GM slot
    // (`backend/src/encounterRoom.ts`'s `sendDecisionPrompt` cross-actor branch). Complete the
    // gesture from the DEFENDER's own page — the proven pattern.
    const promptModal = defender.locator('[role="dialog"][aria-label="resolution prompt"]');
    await promptModal.waitFor({ timeout: 15000 });

    // ── The CONSENT step ──
    // The reposition is a real reaction, not an auto-applied effect: the FIRST thing the defender
    // sees is a discrete accept/decline options prompt, and the spatial targeting overlay does not
    // appear until it is accepted. Engine tests prove the offer is compiled and the entry test proves it
    // on real pack content; only this tier proves the choice reaches a player's screen as something
    // they can act on.
    const consentOptions = promptModal.locator("button.pm-opt");
    await consentOptions.first().waitFor({ timeout: 10000 });
    expect(await consentOptions.allInnerTexts()).toEqual(["Use", "Decline"]);
    // The targeting overlay must NOT be up yet — the gate's whole point is that the direction pick
    // is downstream of consent. Established inside the window opened by the modal above, so this is
    // a real absence rather than a hollow one: the prompt is demonstrably rendered right now.
    expect(await defender.locator(".combat-stage-targeting").count()).toBe(0);

    await consentOptions.filter({ hasText: "Use" }).click();
    await defender.locator(".combat-stage-targeting").waitFor({ timeout: 10000 });

    // Click 2 cells east of the Ace mech's position, on the DEFENDER's own board render — t_ace:1's
    // clause is `dist: 2`, so a clear, unobstructed cell exactly that far away should land the mech
    // there (mirrors `talents/ace.1.test.ts`'s own `reactionToward: squareCell(2, 0)` -> lands
    // exactly there).
    const targetPx = await cellPixelOn(defender, REPOSITION_ENC, { x: 7, y: 4 });
    await defender.mouse.click(targetPx.x, targetPx.y);
    await promptModal.waitFor({ state: "detached", timeout: 15000 });

    // AUTHORITATIVE outcome, read after the resolution broadcast settles: the token actually
    // moved — the canvas consequence a headless assertion cannot see.
    const after = await waitForServer({
      stack,
      encounterId: REPOSITION_ENC,
      pred: (s) => {
        const pos = s.combatants["ace"]?.pos;
        return !!pos && JSON.stringify(pos) !== JSON.stringify(posBefore);
      },
    });
    expect(after.combatants["ace"]!.pos).not.toEqual(posBefore);

    await page.screenshot({ path: REPOSITION_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[ace-flight-reachability] reposition board screenshot → ${REPOSITION_SHOT}`);

    await page.close();
    await defender.close();
  }, 45000);
});
