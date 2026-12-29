/**
 * Flow — the COMMS.app result card shows a player WHICH modifier changed their SAVE, not just a
 * bare signed number. `narrate.golden.test.ts` already covers the pure-function text, so this
 * flow's only job is the "did it actually reach the DOM" half — a headless string is blind to
 * whether the itemization is visible on the real card.
 *
 * **Rewritten for `resolution-narration` 3.1** and again for `comms-attack-reaction-cards` Phase 3:
 * the resolution lands as a COMMS attack card (`AttackCard.tsx`), and the SAVE row lives in its
 * breakdown grid (`.ac-row` → `.ac-cell-label` / `.ac-cell-detail` / `.ac-cell-value`), opened with
 * `openResultCard` the way a player does. The save's provenance sub-row labels itself with the
 * net (`DIFF 1`) and names each source as an `.ac-source` chip.
 *
 * **The fixture-realism note this header carried is now HISTORY, not a live caveat**
 * (`resolution-narration` 3.4, 2026-09-17). Through 3.1–3.3b a REAL `mw_concussion_missiles` shot
 * did NOT narrate: the shipped weapon carries a `tg_knockback val:2` tag whose on-hit clause emits
 * a `forced_move`, an op outside the narrator's allowlist, while THIS flow's attacker is a
 * HAND-BUILT combatant whose frozen weapon carries no tags at all, so no knockback rode along and
 * the resolution narrated. 3.4 admitted the displacement group with a real `DISPLACED` row, so both
 * shapes narrate now and the two no longer diverge. **No selector, fixture or assertion in this
 * flow moves for 3.4** — this flow's resolution has no `forced_move` in it either way, so the card
 * it renders is byte-identical to the one the 2026-09-17 browser run went green on. This header
 * paragraph is the only edit, and it was made statically; the flow was NOT re-run.
 *
 * The fixture is the real save-forcing producer: a mech firing `mw_concussion_missiles` (whose
 * shipped sidecar entry carries the on-hit `force_save` clause, injected here — the e2e fixture does
 * not auto-load the core-rulebook sidecar) at an NPC carrying a real seeded save modifier. Two
 * encounters, paired positive and negative:
 *
 *   - **`save-attribution-impaired`** — the target carries **Impaired** (`saveCheckBonus: -1`),
 *     so its forced HULL save draws a difficulty die and the card must name the source in the
 *     SAVE row's own provenance sub-row: labelled `DIFF 1`, with an `Impaired −1` chip (unicode minus — the
 *     narrator's `signedTight`), beside the rolled magnitude `− 4 Difficulty die`, which is a
 *     DIFFERENT number in the same row.
 *   - **`save-attribution-clean`** — the SAME weapon, the SAME attacker, an otherwise
 *     identical target carrying NO save modifier. The step omits its contributions field
 *     entirely, so the card emits no provenance sub-row at all. That negative is what proves
 *     the itemization is conditional on a real fold rather than always-on chrome.
 *
 * The negative's window is genuinely established rather than hollow (`CLAUDE.md`'s
 * assertion-races (c)): it does not merely assert an absence on an empty page — it first
 * waits for THIS fire's own SAVE row to exist and read as a save, and only then asserts that no
 * provenance sub-row accompanies it. A card that never rendered would fail the wait, not pass
 * the absence.
 *
 * The GM arms the Skirmish from the attacker's command menu (`menuAction`; the literal attacker
 * freezes no mounts, so its weapon is its own row) and clicks the target.
 *
 * Scripted dice throughout (`diceFor`) — every total is deterministic arithmetic, never a live-dice
 * pass/fail assertion.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, exportSidecar, parseOverlayEntry, scriptedDiceSource, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { firePanel, gotoStage, loginAsGm, menuAction, openCommandMenu, openResultCard, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const IMPAIRED_ENC = "save-attribution-impaired";
const CLEAN_ENC = "save-attribution-clean";
const WEAPON_ID = "mw_concussion_missiles";
const CARD_SHOT = `${shotDir()}/save-attribution-impaired.png`;

/** Load the shipped `mw_concussion_missiles` overlay entry (the real on-hit `force_save`
 * producer), the same way `accuracy-attribution-hud.e2e.ts` injects Spotter. */
function loadConcussionMissiles(): OverlayEntry {
  const path = join(import.meta.dir, `../../packs/core-rulebook/sidecar/overlay/${WEAPON_ID}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`${WEAPON_ID} sidecar entry failed the schema gate: ${gated.error}`);
  return gated.data;
}
const SIDECAR_FILES = exportSidecar([loadConcussionMissiles()], { id: "test-save-attribution-e2e", enriches: "core-rulebook" });

/** The attacker: one frozen `mw_concussion_missiles` mount. `saveTarget: 13` is the DC its
 * forced save is checked against (`interpretForceSaveRoll`'s `ctx.defaultSaveDc`). */
function attacker(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: "Bombardier",
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [{ id: WEAPON_ID, name: "Concussion Missiles", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A weaponless NPC-kind target — sidesteps Brace's `target.kind === "mech"` reactive-defense
 * round-trip. Low evasion so the scripted to-hit always LANDS (the save only fires on a hit).
 * `saveBonus: 10` is its flat save bonus; `impaired` seeds the one real save modifier under test. */
function target(args: { id: string; x: number; y: number; impaired: boolean }): Combatant {
  const { id, x, y, impaired } = args;
  return {
    id,
    kind: "npc",
    name: "Target Drone",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveBonus: 10, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: impaired ? [{ name: "Impaired", expiry: { kind: "until_removed" } }] : [],
    pos: squareCell(x, y),
  };
}

/** A 14×12 square encounter — attacker at (4,4) pre-ACTIVATED, target at (8,4) in range. */
function saveEncounter(id: string, title: string, impaired: boolean): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("atk", 4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target({ id: "tgt", x: 8, y: 4, impaired }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

describe.skipIf(chrome === null)("COMMS.app save attribution (save-source-attribution Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: (encounterId) => {
        if (encounterId === IMPAIRED_ENC) {
          // to-hit d20 15 (vs evasion 8 ⇒ HIT, no accuracy die: Impaired is a CARRIER-side
          // attack modifier and the target isn't attacking, so nothing folds on the to-hit) →
          // damage 1d6 face 3 → the forced HULL save's d20 10 → Impaired's -1 count draws ONE
          // difficulty d6, face 4, subtracted. 10 + 10 save − 4 = 16 vs DC 13 ⇒ PASS, so the
          // clause's `on_fail` (add Impaired) never runs and the card stays a clean save line.
          return scriptedDiceSource([15, 3, 10, 4]);
        }
        // The clean control: identical up to the save, but net accuracy 0 draws NO extra die.
        // 10 + 10 = 20 vs DC 13 ⇒ PASS. A stray draw would exhaust the source and throw.
        return scriptedDiceSource([15, 3, 10]);
      },
      encounters: {
        [IMPAIRED_ENC]: { snapshot: { state: saveEncounter(IMPAIRED_ENC, "Save Attribution Impaired", true) } },
        [CLEAN_ENC]: { snapshot: { state: saveEncounter(CLEAN_ENC, "Save Attribution Clean", false) } },
      },
      sidecars: [{ name: "test-save-attribution-e2e", files: SIDECAR_FILES }],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive to `encounterId`, arm the sole weapon from the attacker's command menu, fire at the target,
   * and return this fire's own COMMS.app result card plus its `save` line text. */
  async function fireAndReadSaveLine(encounterId: string, boardTitle: string) {
    const page = await stack.newPage();
    const CELL = 40;
    // Wide viewport — the command menu docks at the canvas's top-left and this flow clicks a board
    // token while it shows, so a narrow viewport lets the menu occlude the token.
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
    const cellCenter = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });

    // Pre-ACTIVATED in the seed, so the attacker's command menu shows unasked and reads YOUR TURN.
    const menu = await openCommandMenu(page, "atk");
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim()).toBe("YOUR TURN");

    // Arm the sole weapon: a literal fixture freezes no mounts, so the weapon is its own row on the
    // Skirmish card and arms at once (targeting mode; the fire card lists it selected).
    await menuAction(page, "atk", ["Attack", "Skirmish", "Concussion Missiles"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await firePanel(page).locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 8000 });

    // COMMS.app's feed is a persistent, game-wide system feed shared across this flow's two
    // resolutions, so cards APPEND. Record the count BEFORE firing and wait for the entry at
    // that exact index — otherwise `.last()` can resolve against the PREVIOUS test's card that
    // is already attached.
    const feed = page.locator(".comms-feed");
    const countBefore = await feed.locator(".comms-line-resolution").count();

    const t = cellCenter(8, 4);
    await page.mouse.click(t.x, t.y);

    // The attack card's breakdown: a `SAVE`-labelled `.ac-row` carrying the roll, and — only when
    // something folded — an `.ac-row-sub` right after it carrying the per-source itemization (label
    // = the net, sources = chips). Open the card, wait for the SAVE row itself (the window), then
    // read its explanation cell; the provenance row is returned separately because the
    // discriminating negative asserts on its ABSENCE.
    const card = await openResultCard(feed, countBefore);
    const grid = card.locator(".ac-grid");
    const saveRow = grid.locator(".ac-row").filter({ has: page.locator(".ac-cell-label", { hasText: /^SAVE$/ }) });
    await saveRow.waitFor({ timeout: 10000 });
    const text = await saveRow.locator(".ac-cell-detail").innerText();
    // Sub rows are the unlabelled continuations (`.ac-row-sub`); the SAVE row's own is the last one
    // in the grid for these two fixtures, since nothing follows the save. Count them rather than
    // index blindly, so the negative can assert zero rather than assert against whatever happened
    // to be last.
    const subRows = grid.locator(".ac-row-sub");
    const subCount = await subRows.count();
    const subLabel = subCount > 0 ? await subRows.last().locator(".ac-cell-label").innerText() : "";
    const subSources = subCount > 0 ? await subRows.last().locator(".ac-source").allInnerTexts() : [];

    return { page, card, text, subCount, subLabel, subSources };
  }

  test("a forced save on an Impaired target names its source on the card — an itemized `Impaired −1`, not a bare signed number", async () => {
    const { page, card, text, subLabel, subSources } = await fireAndReadSaveLine(IMPAIRED_ENC, "Save Attribution Impaired");

    // The SAVE row's own clauses: who rolled, the raw die, the flat save bonus, and the difficulty
    // die's MAGNITUDE. `signedSpaced` puts a space after the sign and spells the word out, and the
    // minus is the unicode `−` — an ASCII "-4" would silently never match and pass for the wrong
    // reason (`CLAUDE.md`'s assertion-races (c)).
    expect(text).toContain("Target Drone Hull save");
    expect(text).toContain("d20 10");
    expect(text).toContain("− 4 Difficulty die");
    // The per-source itemization, in the sub-row below: `-1` is the COUNT that drew that −4
    // magnitude, deliberately a different number so neither restates the other.
    expect(subLabel).toBe("DIFF 1");
    expect(subSources).toContain("Impaired −1");
    // The row still carries its own verdict — the attack's outcome is on the story line, but a
    // save's is good or bad for the other combatant, so it is said here.
    expect(text).toContain("beats DC 13");
    expect(text).toContain("PASS");

    await card.screenshot({ path: CARD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[save-attribution] impaired card screenshot → ${CARD_SHOT}`);

    await page.close();
  }, 45000);

  test("discriminating negative: the SAME weapon against a target with NO save modifier renders no provenance sub-row at all", async () => {
    const { page, text, subCount } = await fireAndReadSaveLine(CLEAN_ENC, "Save Attribution Clean");

    // The window is established by the wait inside the helper (this fire's own SAVE row exists
    // and is labelled SAVE), so the absence below is measured against a real rendered row.
    expect(text).toContain("Target Drone Hull save");
    expect(text).toContain("d20 10");
    expect(text).toContain("beats DC 13");
    expect(text).toContain("PASS");
    // No modifier folded ⇒ the step omits its contributions field ⇒ no sub-row and no die clause.
    expect(subCount).toBe(0);
    expect(text).not.toContain("Difficulty");
    expect(text).not.toContain("Impaired");

    await page.close();
  }, 45000);
});
