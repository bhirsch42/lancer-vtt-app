/**
 * Flow — **an area attack OFFERS Brace to every caught mech, in the browser** (`area-attack-reaction-offers`
 * Phase 3.1). Until Phase 1.1, `resolveAreaAttack` forced `interactive: false` onto every
 * sub-resolution and swallowed any `needs_decision` it returned, so a character caught in a Blast was
 * declined for SILENTLY — no prompt, no message, full damage, and no way to know a choice had been
 * made for them. RAW lets them Brace (Core p.73: the trigger is "you are hit by an attack and damage
 * has been rolled" — any attack).
 *
 * The engine tier is pinned in `packages/rules/src/encounter/resolve.brace.test.ts`'s area describe,
 * the socket tier in `backend/src/promptRoundtrip.integration.test.ts:600` (four sockets), and the
 * CLI tier in `cli/proofs/area-brace.test.ts`. This flow proves the things ONLY a real browser can:
 *
 *   1. The defender's **floating `PromptModal` renders for caught mech 1**, and — after it answers —
 *      again for caught mech 2, on the SAME client, each naming the mech it is asking about in its
 *      `.pm-for` decider line. (D1: prompts are SEQUENTIAL, one caught target at a time, in the
 *      fan-out's own id order — never a batched "everyone answer now".)
 *   2. The attacker's **`ReactionWaitBanner` names the current decider by mech name**, and re-keys from
 *      mech 1 to mech 2 as the chain advances — the attacker is never handed the modal.
 *   3. The GM's **COMMS decision card count stays at ONE across the whole chain** — the D3 (Phase 2.1)
 *      re-halt teardown witness: bracer 1's answered card is torn down when the room re-halts on
 *      bracer 2, not held pinned until the attack commits. Without D3 this reads 2.
 *   4. The committed resolution lands **mech 1 halved + Braced, mech 2 full**, and **nothing lingers**:
 *      zero decision cards and zero prompt modals on all three pages.
 *
 * **THREE pages, not four** — attacker player (pilot-2), ONE defender player (pilot-1) who owns BOTH
 * caught mechs, and the GM. Two sequential prompts on one client is the whole point of the 3-page
 * shape; cross-player prompt ROUTING is already proven at the socket tier (Phase 1.4), so it is not
 * re-proven here.
 *
 * ── MEASURED FIXTURE (Phase 3.2 probe, a throwaway `*.probe.test.ts` driven through a real in-process
 * `EncounterRoom` with these EXACT fixtures; re-derive if the weapon, the pilot level or the frame
 * changes) ─────────────────────────────────────────────────────────────────────────────────────────
 *
 *   Attacker: level-2 Everest, ONE Auxiliary-mounted **Missile Rack** (`mw_missile_rack` — Range 10,
 *   **Blast 1**, `1d3+1` explosive, `tg_loading`). Auxiliary because `"Aux"` is the frame mount-type key
 *   `MOUNT_SLOT_SIZES` recognises and the Missile Rack's `Auxiliary` size fits it
 *   (`los-attack-area.e2e.ts:87-90` carries the full note). **Deliberately NOT `mw_mortar`**: the
 *   Mortar's `tg_inaccurate` difficulty die is SIDECAR overlay content this harness does not stage, so
 *   its dice budget silently differs by one draw per to-hit (tracker Gotchas).
 *   Everest base, as spawned: maxHp 15, armor 0, evasion 9; a level-2 pilot's grit ⇒ attackBonus 1.
 *
 *   **DICE — exactly 4 draws, in this order** (`DICE` below; the area spine's order is shared-pool base
 *   dice → the pool's crit extension, drawn even when nobody crits → then one d20 per caught target in
 *   id order, plus that target's accuracy/difficulty dice; the Missile Rack has NONE, `accuracy: 0`):
 *     [0] d3 = 3  — the shared damage pool's base die  ⇒ 3 + 1 bonus = **4 explosive**
 *     [1] d3 = 1  — the pool's crit extension (drawn, unused: nothing crits)
 *     [2] d20 = 15 — `def1`'s to-hit: 15 + 1 = 16 ≥ evasion 9 ⇒ hit; 16 < 20 ⇒ no crit
 *     [3] d20 = 16 — `def2`'s to-hit: 16 + 1 = 17 ≥ 9 ⇒ hit; no crit
 *   The trailing 99s are a re-draw tripwire: a 99 reaching a damage roll shows up as a 99-point hit and
 *   one reaching a d20 crits, so an accidental re-roll cannot pass silently.
 *   Measured `recordedDice` on the echoed intent: `[3,1,15]` at halt 1, `[3,1,15,16]` at halt 2 — the
 *   re-run REPLAYS the first three positions and extends by exactly the one new draw.
 *
 *   **Measured outcomes:** halt 1 is `promptId "brace:def1"` / `who "def1"` / `whoSlotIds ["pilot-1"]`,
 *   halt 2 is `"brace:def2"`, both carrying `incomingDamage {type:"explosive", rolled:4, ifDeclined:4,
 *   ifReacted:2}`. Final state with def1 Braced and def2 declining: **def1 15 → 13** (Resistance halves
 *   4 → 2) with a `Braced` status and `reactionSlot["def1"] === 0`; **def2 15 → 11** (full 4), no status,
 *   reaction unspent. The committed broadcast's `promptIds` is `["brace:def1","brace:def2"]` (D4).
 *
 * ── SELECTORS + COPY THIS FLOW DEPENDS ON (every one lifted from a green flow or read off the writer) ─
 *   `.combat-stage-wrap`                                  board root      — brace-reaction.e2e.ts:103
 *   `menuAction(…, ["Attack", "Skirmish", "Missile Rack"])` arm Skirmish — steps.ts (the command menu)
 *   `.tcm-tgt-banner` (`targetingBanner`)                 aim is armed    — TargetingMode.tsx
 *   `window.__combatBoardDebug.getAttackOverlayCount()`   aim is armed    — los-attack-area.e2e.ts:172
 *   `[role="dialog"][aria-label="resolution prompt"]`     PromptModal     — PromptModal.tsx:52
 *   `.pm-for` ("For Castor" / "For Pollux")               decider line    — PromptModal.tsx:53
 *   `[role="dialog"][aria-label="live decision"]`         DecisionCard    — DecisionCard.tsx:56
 *   buttons named "Brace" / "Decline"                     BRACE_OFFER     — reactionRegistry.ts:277-278
 *   `.combat-reactwait`, `.combat-reactwait-reason`,
 *     `.combat-reactwait-queue`                           wait banner     — ReactionWaitBanner.tsx:22,27,30
 *   `[aria-label="incoming damage"]` `.rs-tile` / `.rs-tile-accept`
 *     ("TAKE IT 4 EXP" / "BRACE 2 EXP")                   outcome tiles   — ReactionStakes.tsx
 *   `.comms-decision-unit` ("REACTION · Castor")          card header     — DecisionCard.tsx
 *   `loginAsPlayer` / `loginAsGm` / `waitForAppBoot`                      — steps.ts, harness.ts:822
 *
 * **The bare-cell fire gesture** (the one thing `brace-reaction.e2e.ts` does NOT do): with an AREA
 * weapon armed, a click on a bare board cell commits the attack AT that cell — the AoE origin —
 * instead of clearing the selection (`CombatStage.tsx:1153`'s `attackArea && !placing` intercept →
 * `CombatApp.tsx:538`'s `{ kind: "cell" }` target). The aimed cell (6,4) is EMPTY and sits Chebyshev
 * distance 1 from both caught mechs, so Blast 1 catches both and neither token can swallow the click.
 *
 * The attacker page uses a WIDE viewport (2400px) so the command menu docked at the canvas's
 * top-left can't occlude the aim cell it clicks. SKIPs cleanly on a browserless machine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, ExtraSlot } from "./harness";
import { bootStack, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { loginAsGm, loginAsPlayer, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_missile_rack";
/** The Missile Rack's compendium name: its command-menu Skirmish row reads it. */
const WEAPON_NAME = "Missile Rack";
const CELL = 40;

/** The slots: GM + the default player (pilot-1) owning BOTH caught mechs + a 2nd player as ATTACKER. */
const DEFENDER_SLOT = "pilot-1"; // the harness default player slot, named "Pilot One"
const DEFENDER_SLOT_NAME = "Pilot One";
const ATTACKER_SLOT = "pilot-2";
const ATTACKER_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: ATTACKER_SLOT, name: ATTACKER_SLOT_NAME, role: "player", token: "tok-attacker-area-brace" }];

const ENC = "area-brace-arena";

const ATK_NAME = "Attacker";
/** Distinct mech names, because naming the caught mech is how both this flow AND a real decider tell
 *  prompt 1 from prompt 2: the attacker's wait banner names it, and — as of the `.pm-for` decider
 *  line (foreman ruling, `area-attack-reaction-offers` 3.1) — so does the defender's own modal. The
 *  COMMS `DecisionCard` still does not (it names the ATTACKER, `DecisionCard.tsx`). A shared name
 *  would make the two halts indistinguishable on every surface. */
const D1_NAME = "Castor";
const D2_NAME = "Pollux";

/** Attacker well out of its own Blast; the aim cell is bare and both caught mechs flank it at range 1. */
const ATK = { x: 2, y: 4 };
const AIM = { x: 6, y: 4 };
const D1 = { x: 5, y: 4 };
const D2 = { x: 7, y: 4 };

/** See the module doc's MEASURED FIXTURE block — 4 real draws, the rest a re-draw tripwire. */
const DICE = [3, 1, 15, 16, 99, 99, 99, 99];
const FULL = 4;
const HALVED = 2;

/**
 * A level-2 Everest pilot owned by `owner` (⇒ the deployed mech's `controllerSlotId`), armed per
 * `mounts`. The pilot/mech ids are DERIVED from `mechName` rather than passed: both caught mechs
 * share one owner, so they need distinct pilot ids, and a fourth parameter trips `oxlint`'s
 * `max-params: 3` (tracker Gotchas — it reaches test helpers too, and lint runs in the pre-push hook).
 */
function everestPilot(owner: string, mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  const id = `p-${mechName.toLowerCase()}`;
  return {
    id,
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner,
  };
}

/**
 * A 14×10 square arena: the ARMED attacker (pilot-2) at (2,4) and TWO unarmed mechs BOTH owned by
 * pilot-1 at (5,4) and (7,4), flanking the bare aim cell (6,4). The attacker is ACTIVATED — the
 * reaction window's real gate is `turn.phase !== "acting"` (`reactionRegistry.ts:792`), NOT the
 * reaction slot, so without this every Brace offer is vacuously absent and the flow proves nothing.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Area Brace Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  const atk = deployMech({ actorId: "gm", pilot: everestPilot(ATTACKER_SLOT, ATK_NAME, [{ type: "Aux", slots: [{ weaponId: WEAPON_ID }] }]), mechIdx: 0, compendium, combatantId: "atk" });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  const d1 = deployMech({ actorId: "gm", pilot: everestPilot(DEFENDER_SLOT, D1_NAME, []), mechIdx: 0, compendium, combatantId: "def1" });
  if (!d1.ok) throw new Error(d1.error);
  s = unwrap(applyEncounter(s, d1.value)).state;
  const d2 = deployMech({ actorId: "gm", pilot: everestPilot(DEFENDER_SLOT, D2_NAME, []), mechIdx: 0, compendium, combatantId: "def2" });
  if (!d2.ok) throw new Error(d2.error);
  s = unwrap(applyEncounter(s, d2.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: ATK.x, y: ATK.y } })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "def1", to: { grid: "square", x: D1.x, y: D1.y } })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "def2", to: { grid: "square", x: D2.x, y: D2.y } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** A page bound to one client driving one encounter on `stack` — the context the canvas helpers thread. */
type Driver = { page: Page; stack: Stack; encounterId: string };

/** The screen pixel of a board cell on the freshly-centred board (the shared one-time centring math). */
async function cellPixel(d: Driver, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const wrap = await d.page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(d.stack.world.resolveEncounter(d.encounterId).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
}

/**
 * Arm the attacker's Skirmish from its command menu (Attack → Skirmish → the Missile Rack, which arms
 * at once: targeting mode), then click the BARE AIM CELL to fire the Blast at that cell. The arm half
 * is `brace-reaction.e2e.ts`'s `fireSkirmishAt`; the commit half is the bare-cell AoE-origin gesture
 * instead of a token click (see the module doc). No sheet window is opened: a sheet opens in the free lane beside the menu (`windowLane.ts`) and covers the board there.
 */
async function fireBlastAtCell(d: Driver): Promise<void> {
  await menuAction(d.page, "atk", ["Attack", "Skirmish", WEAPON_NAME]);
  await targetingBanner(d.page).waitFor({ timeout: 8000 });
  // The reach wash must actually be on the board before the cell click — otherwise the click falls
  // through to the plain deselect path and the whole flow times out downstream with no signal
  // (`los-attack-area.e2e.ts:172` establishes the same window before its own hover read).
  await d.page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) > 0, { timeout: 8000 });
  const aimPx = await cellPixel(d, AIM);
  await d.page.mouse.click(aimPx.x, aimPx.y);
}

/** The floating resolution PromptModal, located generically (it knows nothing about Brace). */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

/** The COMMS decision card (over `/ws/game`), embedded in CombatApp — one per LIVE decision. */
function decisionCard(page: Page) {
  return page.locator('[role="dialog"][aria-label="live decision"]');
}

/** The attacker's waiting banner — the only surface that NAMES the current decider. */
function waitBanner(page: Page) {
  return page.locator(".combat-reactwait");
}

describe.skipIf(chrome === null)("an area attack offers Brace to every caught mech (area-attack-reaction-offers 3.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      diceFor: () => scriptedDiceSource(DICE),
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 120000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("one Blast, two caught mechs: the defender is asked for each in turn, the attacker's banner names each, the GM never holds two cards, and the outcome is halved + full", async () => {
    const defender = await stack.newPage();
    const gm = await stack.newPage();
    const attacker = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1000 }); // WIDE: the docked command menu must not occlude the aim cell

    await loginAsPlayer(defender, stack.frontendUrl, DEFENDER_SLOT_NAME);
    await openCombat(defender, stack, ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, ENC);

    const hp0 = stack.world.resolveEncounter(ENC).state.combatants;
    const d1Hp0 = hp0["def1"]!.current.hp;
    const d2Hp0 = hp0["def2"]!.current.hp;

    // The attacker fires its Blast 1 Missile Rack at the BARE cell between the two mechs.
    await fireBlastAtCell({ page: attacker, stack, encounterId: ENC });

    // ── HALT 1, on Castor (def1) ──────────────────────────────────────────────────────────────────
    // The defender — who owns BOTH caught mechs — gets the floating modal; the GM gets the COMMS card
    // and NO floating window (the GM-bystander render gate); the attacker gets the banner and neither.
    await promptModal(defender).waitFor({ timeout: 20000 });
    await decisionCard(gm).waitFor({ timeout: 20000 });
    await waitBanner(attacker).waitFor({ timeout: 20000 });
    expect(await promptModal(gm).count()).toBe(0);
    expect(await promptModal(attacker).count()).toBe(0);
    expect(await promptModal(defender).getByRole("button", { name: "Brace" }).count()).toBe(1);
    // The modal's OWN decider line names the caught mech (`.pm-for`, "For Castor"). Without it the
    // Brace question and tiles are identical on both halts and the decider cannot tell which of their
    // two mechs is being asked about — the whole reason the line exists.
    expect(await promptModal(defender).locator(".pm-for").innerText()).toContain(D1_NAME);
    expect(await promptModal(defender).locator(".pm-for").innerText()).not.toContain(D2_NAME);

    // The rolled incoming damage is already on the prompt (Core p.73 — damage is rolled BEFORE the
    // reaction window opens, so the decider can weigh it): the two outcome tiles, TAKE IT 4 EXP /
    // BRACE 2 EXP.
    const stakes1 = promptModal(defender).locator('[aria-label="incoming damage"]');
    expect(await stakes1.locator(".rs-tile:not(.rs-tile-accept) .rs-tile-label").textContent()).toBe("TAKE IT");
    expect(await stakes1.locator(".rs-tile:not(.rs-tile-accept) .rs-tile-value").textContent()).toBe(`${FULL} EXP`);
    expect(await stakes1.locator(".rs-tile-accept .rs-tile-label").textContent()).toBe("BRACE");
    expect(await stakes1.locator(".rs-tile-accept .rs-tile-value").textContent()).toBe(`${HALVED} EXP`);
    // The GM's COMMS card names the caught mech in its header, as the modal's decider line does.
    expect(await decisionCard(gm).locator(".comms-decision-unit").textContent()).toBe(`REACTION · ${D1_NAME}`);

    // The banner NAMES the mech being asked — the only surface that distinguishes halt 1 from halt 2.
    expect((await waitBanner(attacker).locator(".combat-reactwait-reason").innerText())).toContain(D1_NAME);
    // D1's sequential shape, asserted inside a window the banner above already established: exactly
    // ONE decision is ever live, so the queue-depth chip (`outstanding > 1`) never renders. A batched
    // "everyone answer now" fan-out — the shape `decisions/0094` forbids — would render it.
    expect(await waitBanner(attacker).locator(".combat-reactwait-queue").count()).toBe(0);
    expect(await decisionCard(gm).count()).toBe(1);

    // Nothing has been applied yet: the WHOLE fan-out is halted, including def1's own damage.
    expect(stack.world.resolveEncounter(ENC).state.combatants["def1"]!.current.hp).toBe(d1Hp0);
    expect(stack.world.resolveEncounter(ENC).state.combatants["def2"]!.current.hp).toBe(d2Hp0);

    // ── ANSWER 1: Castor Braces ───────────────────────────────────────────────────────────────────
    await promptModal(defender).getByRole("button", { name: "Brace" }).click();

    // ── HALT 2, on Pollux (def2), on the SAME client ──────────────────────────────────────────────
    // The banner re-keying onto Pollux is the positive, server-driven witness that the room re-halted
    // — establish it FIRST, then read the surfaces that depend on it (an immediate read here would
    // race the second prompt's own round trip).
    await waitFor(
      async () => (await waitBanner(attacker).locator(".combat-reactwait-reason").innerText()).includes(D2_NAME),
      "the attacker's wait banner re-keys onto the SECOND caught mech (the room re-halted on def2)",
      { timeoutMs: 20000 },
    );
    // The modal is back on the defender's own client, for the second mech, with live options.
    await promptModal(defender).waitFor({ timeout: 20000 });
    // Its decider line must now name POLLUX, and this is the one place the flow cannot read the
    // surface immediately: the attacker's banner re-keying (above) is a DIFFERENT client's
    // round-trip from this client's second `encounter_prompt`, so a bare read here races it — and
    // the stale modal still carries "For Castor", which is exactly the failure the line prevents.
    await waitFor(
      async () =>
        (await promptModal(defender).locator(".pm-for").count()) > 0 &&
        (await promptModal(defender).locator(".pm-for").innerText()).includes(D2_NAME),
      "the defender's prompt modal re-keys its `.pm-for` decider line onto the SECOND caught mech",
      { timeoutMs: 20000 },
    );
    expect(await promptModal(defender).locator(".pm-for").innerText()).not.toContain(D1_NAME);
    expect(await promptModal(defender).getByRole("button", { name: "Decline" }).count()).toBe(1);
    // **D3 (Phase 2.1), the browser witness**: `COMMS.app` renders ONE card per LIVE decision
    // (`CommsApp.tsx:216`), so a GM holding TWO cards here is precisely the residue D3 removed —
    // bracer 1's answered card pinned at the table while bracer 2 is still being asked.
    expect(await decisionCard(gm).count()).toBe(1);
    // Still nothing committed — an answered first bracer is not a resolved attack.
    expect(stack.world.resolveEncounter(ENC).state.combatants["def1"]!.current.hp).toBe(d1Hp0);
    expect(stack.world.resolveEncounter(ENC).state.combatants["def2"]!.current.hp).toBe(d2Hp0);

    // A Brace offer is a prompt the table waits on (`decisions/0189` point 6): Esc leaves it open,
    // and nothing is answered.
    await defender.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await defender.keyboard.press("Escape");
    await defender.waitForTimeout(400);
    expect(await promptModal(defender).getByRole("button", { name: "Decline" }).count()).toBe(1);
    expect(stack.world.resolveEncounter(ENC).state.combatants["def2"]!.current.hp).toBe(d2Hp0);

    // ── ANSWER 2: Pollux declines → the whole fan-out commits ─────────────────────────────────────
    await promptModal(defender).getByRole("button", { name: "Decline" }).click();

    // Every surface clears off the one resolution broadcast, on every page.
    await promptModal(defender).waitFor({ state: "detached", timeout: 20000 });
    await waitBanner(attacker).waitFor({ state: "detached", timeout: 20000 });
    await decisionCard(gm).waitFor({ state: "detached", timeout: 20000 });
    await decisionCard(defender).waitFor({ state: "detached", timeout: 20000 });
    await decisionCard(attacker).waitFor({ state: "detached", timeout: 20000 });
    // Nothing lingers ANYWHERE — the absence reads inside the window the detach waits above established.
    expect(await promptModal(gm).count()).toBe(0);
    expect(await promptModal(attacker).count()).toBe(0);
    expect(await decisionCard(gm).count()).toBe(0);

    // The server-authoritative outcome (the teardown above is driven by the resolution broadcast, which
    // the room emits AFTER it applies the command — so the state read here is settled).
    const after = stack.world.resolveEncounter(ENC).state;
    expect(after.combatants["def1"]!.current.hp).toBe(d1Hp0 - HALVED);
    expect(after.combatants["def1"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(after.activation.reactionSlot["def1"]).toBe(0);
    expect(after.combatants["def2"]!.current.hp).toBe(d2Hp0 - FULL);
    expect(after.combatants["def2"]!.statuses.some((s) => s.name === "Braced")).toBe(false);
    // Declining spends no reaction (only Brace does) — the ledger stays at its unspent default.
    expect(after.activation.reactionSlot["def2"] ?? 1).not.toBe(0);

    await Promise.all([defender.close(), gm.close(), attacker.close()]);
  }, 120000);
});
