/**
 * Flow — the **map-click direction-prompt interaction mode**: the browser-tier proof of the
 * click-a-cell board surface. When a spatial `needs_decision`
 * (`answerKind: "direction"`) is pending for the local player, the board enters a "click a cell"
 * mode, the player clicks a target cell, and the client re-submits the echoed intent with
 * `reactionToward` filled — completing the halted resolution.
 *
 * The concrete carrier is Ace's Acrobatics (`t_ace:1`'s on-miss reaction move): the defender
 * mech carries a WORLD-level sidecar override of the real `t_ace:1` id (mirrors
 * `backend/src/reactionTowardCli.integration.test.ts`'s fixture — a TEST-only mechanization, no
 * `packs/core-rulebook` edit) whose on_miss trigger fires `move_self_toward_target{toward:"chosen"}`
 * — an unanswered spatial decision. The attack is forced to MISS via scripted dice (never real
 * dice — a real-dice hit/miss assertion is forbidden per house rule).
 *
 * Cross-actor shape mirrors `brace-reaction.e2e.ts`: the ATTACKER is a SEPARATE player (pilot-2,
 * owns the attacking mech) and the DEFENDER is the default player (pilot-1, owns the Ace-carrier
 * mech) — the realistic "someone else's attack triggers MY reaction" shape, never same-actor. The
 * cross-actor `reactionToward` answer has to be folded into `EncounterRoom.resolutionAttribution`'s
 * `defenders` entitlement list; a gate that only recognizes a `choices`-keyed reaction answer like
 * Brace drops it (`promptRoundtrip.integration.test.ts` carries the isolated proof, this flow is
 * the browser-tier witness on top of it).
 *
 * The attacker arms its Skirmish from its docked token command menu (`menuAction`: Attack →
 * Skirmish → the Rifle, which arms at once) and clicks the defender token. The attacker page uses a
 * WIDE viewport (2400px): the menu docked at the canvas's top-left can occlude a canvas token/cell
 * click at a narrower width. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { exportSidecar, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, ExtraSlot } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { loginAsGm, loginAsPlayer, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();

const CELL = 40;
const ENC = "hair-trigger-arena";

/** The slots: the harness default player (pilot-1, "Pilot One") owns the DEFENDER; a 2nd player owns the ATTACKER. */
const DEFENDER_SLOT = "pilot-1";
const ATTACKER_SLOT = "pilot-2";
const ATTACKER_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: ATTACKER_SLOT, name: ATTACKER_SLOT_NAME, role: "player", token: "tok-attacker-direction-e2e" }];

/** The sidecar entity id this fixture mechanizes — a REAL talent-rank id (`t_ace` is a core talent). */
const ACE_ID = "t_ace:1";

/** The world-level fixture sidecar: overrides `t_ace:1` with an on-miss "fly toward a chosen cell" reaction (Ace's Acrobatics carrier vector) — test-only, never touches `packs/core-rulebook`. */
const ACE_SIDECAR_FILES = exportSidecar(
  [
    {
      id: ACE_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: false },
          effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }],
        },
      ],
    },
  ],
  { id: "test-ace-style-fixture-e2e", enriches: "core-rulebook" },
);

/** A literal attacker mech (no compendium dependency). */
function attackerMech(id: string): Combatant {
  return {
    id, kind: "mech", name: "Attacker",
    controllerSlotId: ATTACKER_SLOT,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
      weapons: [{ id: "mw_plain_e2e", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      // The action bar reads the frozen `coreActionIds` composite list, not a kind default — a
      // literal (non-`deployMech`) combatant needs it stamped explicitly so Skirmish actually
      // renders on its command menu.
      coreActionIds: ["mech:skirmish"],
    },
    current: { hp: 10, heat: 0 }, statuses: [],
  };
}

/** The defender: carries `t_ace:1` as a frozen pilot effect (the carrier vector), evasion 20 so a scripted d20=1 always misses. */
function defenderMech(id: string): Combatant {
  return {
    id, kind: "mech", name: "Defender",
    controllerSlotId: DEFENDER_SLOT,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 20, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
      pilotEffectIds: [ACE_ID],
    },
    current: { hp: 10, heat: 0 }, statuses: [],
  };
}

/** A 12×12 square encounter: attacker at (4,4), the Ace-carrier defender adjacent at (5,4), attacker ACTIVATED. */
function seededEncounter(id: string): EncounterState {
  let s = emptyEncounter(id, "Acrobatics Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attackerMech("atk") })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: defenderMech("def") })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "def", to: { grid: "square", x: 5, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** A page bound to one client driving one encounter on `stack` — the context the canvas helpers thread. */
type Driver = { page: Page; stack: Stack; encounterId: string };

/** The screen pixel of a board cell on a freshly-centred 12×12 board. */
async function cellPixel(d: Driver, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await d.page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(d.stack.world.resolveEncounter(d.encounterId).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
}

/**
 * Arm the attacker's Skirmish from its command menu (Attack → Skirmish → the weapon, which arms at
 * once: targeting mode), then click the defender token to fire (the real attack gesture). No sheet
 * window is opened: a sheet opens in the free lane beside the menu (`windowLane.ts`) and covers the board there.
 */
async function fireSkirmishAt(d: Driver, opts: { attackerId: string; weapon: string; defCell: [number, number] }): Promise<void> {
  await menuAction(d.page, opts.attackerId, ["Attack", "Skirmish", opts.weapon]);
  await targetingBanner(d.page).waitFor({ timeout: 8000 });
  // Click the defender token on the canvas → fire (handleSelect → fireAt → request_attack).
  const defPx = await cellPixel(d, opts.defCell);
  await d.page.mouse.click(defPx.x, defPx.y);
}

/** The generic resolution prompt window (`PromptModal`). */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

describe.skipIf(chrome === null)("map-click direction-prompt interaction mode (fire-context-map-click Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // The one attack in this fight draws a scripted d20=1 — a guaranteed MISS vs the defender's
      // evasion 20 (never assert on a real-dice hit/miss — house rule). Ace's Acrobatics then
      // fires, halting on the spatial `needs_decision`.
      diceFor: () => scriptedDiceSource([1]),
      encounters: { [ENC]: { snapshot: { state: seededEncounter(ENC) } } },
      sidecars: [{ name: "test-ace-style-fixture-e2e", files: ACE_SIDECAR_FILES }],
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("a miss fires the defender's on-miss reaction → the direction prompt appears on the defender's AND the GM's window (B2's direction carve-out), never the attacker's → clicking a board cell completes the resolution and moves the defender's token, auto-dismissing the GM's window too", async () => {
    const defender = await stack.newPage();
    const gm = await stack.newPage();
    const attacker = await stack.newPage();
    // WIDE viewports: the DEFENDER's prompt docks at the map's bottom centre (THE ACTION ASKS, which
    // the click-a-cell gesture must click clear of) and the ATTACKER drives its docked command menu —
    // both sit at the top-left and can occlude a board-cell/token click at a narrower width.
    await defender.setViewportSize({ width: 2400, height: 1100 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1100 });

    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, ENC);

    const defPosBefore = stack.world.resolveEncounter(ENC).state.combatants["def"]!.pos;
    expect(defPosBefore).toEqual({ grid: "square", x: 5, y: 4 });

    // The attacker fires its rifle at the defender — misses (scripted d20=1 vs evasion 20) — Hair
    // Trigger's on-miss reaction move halts on the spatial decision.
    await fireSkirmishAt({ page: attacker, stack, encounterId: ENC }, { attackerId: "atk", weapon: "Rifle", defCell: [5, 4] });

    // The direction prompt renders on BOTH the DEFENDER (who = def) AND the GM — never a discrete
    // option list (answerKind: "direction" ⇒ the "click a cell" instruction instead). This is the
    // direction carve-out: unlike an options-type prompt
    // (Brace/Overwatch), a direction-type decision carries NO `options` at all (`interpret.ts`'s
    // `move_self_toward_target` throws its `NeedsDecisionSignal` with `options: []`), so it was
    // never resolvable from the COMMS card even for the DECIDER — only the window's click-a-cell
    // board gesture completes it. Since the card can't host this kind (a named, deferred follow-on
    // for card-hosted direction-type resolution), the client-side render gate NEVER suppresses a
    // direction-type prompt for the GM, so the GM keeps its own floating window as a backstop
    // (this flow doesn't exercise the GM actually clicking it — that's the defender's job below;
    // it only proves the window itself is there, unsuppressed).
    await promptModal(defender).waitFor({ timeout: 15000 });
    await promptModal(gm).waitFor({ timeout: 15000 });
    expect(await promptModal(defender).locator(".pm-direction-hint").count()).toBe(1);
    expect(await promptModal(defender).locator(".pm-opts").count()).toBe(0);
    expect(await promptModal(gm).locator(".pm-direction-hint").count()).toBe(1);
    // The ATTACKER never receives this cross-actor prompt.
    expect(await promptModal(attacker).count()).toBe(0);

    // The board itself entered click-a-cell mode: the crosshair cursor class is live.
    await defender.locator(".combat-stage-targeting").waitFor({ timeout: 5000 });

    // The defender player clicks a bare board cell — the click-a-cell commit (`onCommitDirection`
    // → `answerPromptDirection` → re-submits the intent with `reactionToward` filled).
    const cellPx = await cellPixel({ page: defender, stack, encounterId: ENC }, [8, 4]);
    await defender.mouse.click(cellPx.x, cellPx.y);

    // The defender's own window clears on the resolution broadcast — and so does the GM's stale
    // copy (the same auto-dismiss the Brace suite proves: any client still holding the answered
    // promptId clears it, GM included).
    await promptModal(defender).waitFor({ state: "detached", timeout: 15000 });
    await promptModal(gm).waitFor({ state: "detached", timeout: 15000 });

    // The halted resolution completed: the defender's token actually moved (server-authoritative —
    // read AFTER the broadcast-driven modal detach above, so the state is settled).
    const after = stack.world.resolveEncounter(ENC).state;
    expect(after.combatants["def"]!.pos).not.toEqual(defPosBefore);

    await Promise.all([defender.close(), gm.close(), attacker.close()]);
  }, 90000);
});
