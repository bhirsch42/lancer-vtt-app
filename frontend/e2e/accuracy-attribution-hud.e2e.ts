/**
 * Flow — the COMMS.app result card (`ResultCard.tsx`'s `case "to_hit"`) actually shows a player
 * WHICH modifier changed their roll, and WHETHER they rolled with advantage. `ResultCard.test.tsx`
 * covers the pure-function text; this flow is the "did it reach the DOM" half.
 *
 *   - **`accuracy-breakdown`** — a literal attacker fires a weapon carrying `tg_accurate` (val 1,
 *     the synthetic-`val` convention every Accurate unit test uses; the real-compendium proof that
 *     the shipped tag resolves to +1 is `tgAccurateRealSpawn.test.ts`), the attacker carries
 *     Impaired, the target carries Lock On — the same three-source combination
 *     `accuracyContributionsRealSpawn.test.ts` fires (tg_accurate/Impaired both attacker-side
 *     netting 0, Lock On target-side netting 1). Asserts the card names all three sources by a
 *     READABLE title ("Accurate", not the raw `tg_accurate` id) with their signed values, alongside
 *     the aggregate `+N acc`.
 *   - **`spotter-advantage`** / **`spotter-no-lockon`** — a REAL Spotter (`t_spotter:1`, loaded off
 *     the actual `packs/core-rulebook` entry — never a hand-rolled mirror) adjacent to an
 *     attacking ally, target Lock-On'd: the same fixture shape as
 *     `resolve.p4Primitives.test.ts`'s `PARTICULARIZE` proof, but through real content and a real
 *     browser. Target evasion is set absurdly high (50) so the attack always MISSES — that
 *     sidesteps a damage-dice draw entirely, and this flow only cares about the to-hit line's text.
 *     The paired positive/negative is the point: WITH Lock On the card names the dropped second d20
 *     ("rolled twice, dropped N" — the narrator's phrasing; this said "advantage, dropped N" when
 *     the old ledger rendered it); WITHOUT it (same Spotter, same adjacency) the same ally's attack
 *     shows a plain `d20 N` — so the callout is conditional on Particularize actually firing, not
 *     always-on chrome.
 *
 * Scripted dice throughout (`diceFor`) — never a live-dice hit/miss assertion (house rule); every
 * total is deterministic arithmetic.
 *
 * The GM fires each attack from the attacker's docked token command menu (`menuAction` → Attack →
 * Skirmish → the weapon, which arms at once) and a click on the target token.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 *
 * **Reads the COMMS attack card** (`comms-attack-reaction-cards` Phase 3, `AttackCard.tsx`). All
 * three fixtures here are plain single-target weapon attacks, so each lands as one attack card: a
 * collapsed glance (the HIT/MISS `.ac-stamp`, `<weapon> · 19 vs EVA 50` in `.ac-sub`) that is one
 * `.ac-toggle` button over the breakdown — the narrator's story line and its receipt as a
 * label / explanation / number grid (`.ac-row` → `.ac-cell-label` / `.ac-cell-detail` /
 * `.ac-cell-value`). The accuracy-provenance row's label is the net (`ACC +1` / `DIFF 2`) and each
 * named source is its own `.ac-source` chip. The flow opens the card (`openResultCard`) the way a
 * player does before reading it.
 *
 * The expected substrings track `narrate.ts`'s actual string-building: `signedTight`/`signedSpaced`
 * spacing, the unicode minus `−` (U+2212, so "Impaired −1" — NOT an ASCII "-1"), "rolled twice,
 * dropped N" for an advantage roll, and "+ 3 Accuracy die". The TO HIT row's running total sits in
 * its own value cell, so the baked column gaps (`= 19   vs Evasion 50`) are no longer on screen;
 * the flow asserts the cells instead. If you change a narrator string, this flow is one of the two
 * places that will catch it — the entry tests are the other, and they run without a browser.
 *
 * **Verified green in a browser** (3 pass / 0 fail, 13 assertions) at the `resolution-narration`
 * Phase 1 close-out, after being written statically against the shipped markup while the e2e
 * window was held by another lane.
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

const BREAKDOWN_ENC = "accuracy-breakdown";
const SPOTTER_ENC = "spotter-advantage";
const NO_LOCKON_ENC = "spotter-no-lockon";
const WEAPON_ID = "mw_rifle_e2e";
const SPOTTER_TALENT = "t_spotter:1";
const CARD_SHOT = `${shotDir()}/accuracy-attribution-breakdown.png`;

/** Load the REAL Spotter rank-1 entry (never a hand-rolled mirror). */
function loadSpotter(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_spotter-1.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`t_spotter:1 entry failed the schema gate: ${gated.error}`);
  return gated.data;
}
const SPOTTER_SIDECAR_FILES = exportSidecar([loadSpotter()], { id: "test-spotter-e2e", enriches: "core-rulebook" });

/** A literal (non-`deployMech`) mech carrying `tg_accurate` (val 1) on its one frozen weapon, plus Impaired. */
function accuracyAttacker(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: "Bombardier",
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [{ id: WEAPON_ID, name: "Accurate Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0, tags: [{ id: "tg_accurate", val: 1 }] }],
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [{ name: "Impaired", expiry: { kind: "until_removed" } }],
    pos: squareCell(x, y),
  };
}

/** A weaponless NPC-kind target — sidesteps Brace's `target.kind === "mech"` reactive-defense round-trip. Evasion tuned so the scripted total always MISSES (no damage-dice draw needed). */
function target(args: { id: string; x: number; y: number; lockOn: boolean }): Combatant {
  const { id, x, y, lockOn } = args;
  return {
    id,
    kind: "npc",
    name: "Target Drone",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 50, edef: 50, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: lockOn ? [{ name: "Lock On", expiry: { kind: "until_removed" } }] : [],
    pos: squareCell(x, y),
  };
}

/** A GMS-side mech carrying NO weapons — the Spotter, adjacent to the attacking ally, granting Particularize's advantage. */
function spotter(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: "Warbler",
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [],
      pilotEffectIds: [SPOTTER_TALENT],
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** The ally attacker adjacent to the Spotter, carrying one frozen ranged weapon. */
function ally(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: "Ranger",
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [{ id: WEAPON_ID, name: "Long Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 14×12 square encounter — the attacker at (4,4), pre-ACTIVATED, target at `tgtX` (in range). */
function accuracyBreakdownEncounter(id: string, title: string): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: accuracyAttacker("atk", 4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target({ id: "tgt", x: 8, y: 4, lockOn: true }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** Spotter (adjacent to the attacker) + attacking ally + target, attacker pre-ACTIVATED. */
function spotterEncounter(id: string, title: string, lockOn: boolean): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: spotter("spotter", 4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: ally("ally", 5, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target({ id: "tgt", x: 9, y: 4, lockOn }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "ally" })).state;
  return s;
}

describe.skipIf(chrome === null)("COMMS.app accuracy attribution + advantage (session-one-combat-readiness Phase 2.2/2.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: (encounterId) => {
        if (encounterId === BREAKDOWN_ENC) {
          // d20 10, then ONE accuracy d6 (net accuracy = tg_accurate(+1) + Impaired(-1) attacker
          // side + Lock On(+1) target side = net +1 point ⇒ one extra d6, scripted to face 3 so
          // the total is easy to eyeball: 10 + 0 bonus + 3 accMod = 13, vs the target's evasion 50
          // ⇒ a clean MISS, no damage-dice draw needed).
          return scriptedDiceSource([10, 3]);
        }
        // Spotter encounters: two d20s for advantage (10 low / 18 high — the kept/dropped pair
        // `resolve.p4Primitives.test.ts`'s own engine proof uses) + one accuracy d6 for Lock On's
        // real +1 (scripted to face 1, mirroring that same engine test's arithmetic — irrelevant
        // on the no-Lock-On encounter, where the net accuracy is 0 and this value is simply unused).
        return scriptedDiceSource([10, 18, 1]);
      },
      encounters: {
        [BREAKDOWN_ENC]: { snapshot: { state: accuracyBreakdownEncounter(BREAKDOWN_ENC, "Accuracy Breakdown") } },
        [SPOTTER_ENC]: { snapshot: { state: spotterEncounter(SPOTTER_ENC, "Spotter Advantage", true) } },
        [NO_LOCKON_ENC]: { snapshot: { state: spotterEncounter(NO_LOCKON_ENC, "Spotter No Lock On", false) } },
      },
      sidecars: [{ name: "test-spotter-e2e", files: SPOTTER_SIDECAR_FILES }],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to `encounterId` as the GM, arm `unitId`'s Skirmish from its command menu (the one weapon
   * arms with the row: targeting mode, its fire card showing it selected), fire at (tx,ty), and
   * return the new COMMS.app result card and its text. No sheet window is opened (it would cover the
   * menu); the wide viewport keeps the centred board clear of the docked menu.
   *
   * `consumeLockOn` answers the pre-roll Lock On consume/keep prompt (`settleConsumeChoice`), which
   * halts any attack on a Locked-On target until answered. It renders on the attacker's page, the
   * GM's here. Consuming is what buys Lock On's +1 and, for Spotter, Particularize's advantage.
   */
  async function fireAndReadCard(args: { encounterId: string; boardTitle: string; unitId: string; weaponName: string; tx: number; ty: number; consumeLockOn?: boolean }) {
    const { encounterId, boardTitle, unitId, weaponName, tx, ty, consumeLockOn } = args;
    const page = await stack.newPage();
    const CELL = 40;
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

    // Already ACTIVATED by the seed — the menu agrees (YOUR TURN, not READY) before arming.
    const menu = await openCommandMenu(page, unitId);
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("YOUR TURN");

    await menuAction(page, unitId, ["Attack", "Skirmish", weaponName]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    expect(await panel.locator(".tcm-row.is-selected").count()).toBe(1);

    // COMMS.app's feed is a persistent, game-wide system feed, not encounter-scoped, so across
    // this flow's THREE resolutions in one shared `stack` cards APPEND after older ones. Reading
    // `.last()` right after firing can resolve against an OLDER card that's already attached
    // before the new one lands — a settle race that silently re-reads the previous test's card.
    // Record the count BEFORE firing, then wait for the entry at that exact index: it can only
    // exist once THIS fire's card has appended.
    const feed = page.locator(".comms-feed");
    const countBefore = await feed.locator(".comms-line-resolution").count();

    const t = cellCenter(tx, ty);
    await page.mouse.click(t.x, t.y);
    if (consumeLockOn) {
      await page.locator('[role="dialog"][aria-label="resolution prompt"]').getByRole("button", { name: "Consume Lock On" }).click();
    }

    // Open the card's breakdown the way a player does; the story line, receipt grid and source
    // chips are all inside it. Read the WHOLE card's text as one block so a `toContain` check can
    // land on whichever cell carries the fact.
    const card = await openResultCard(feed, countBefore);
    const text = await card.innerText();

    return { page, card, text };
  }

  test("2.2 — a three-source accuracy contribution (tg_accurate, Impaired, Lock On) reads as named, signed modifiers on the result card, not a bare aggregate", async () => {
    const { page, card, text } = await fireAndReadCard({
      encounterId: BREAKDOWN_ENC,
      boardTitle: "Accuracy Breakdown",
      unitId: "atk",
      weaponName: "Accurate Rifle",
      tx: 8,
      ty: 4,
      consumeLockOn: true,
    });

    // The TO HIT row's own accuracy-die clause — narrate.ts's
    // `signedSpaced` puts a space after the sign ("+ 3", not "+3") and spells out "Accuracy die"
    // rather than the old ledger's abbreviated "acc".
    expect(text).toContain("+ 3 Accuracy die"); // scripted accuracy d6 face (net accuracy magnitude, not the point count)
    // The per-source breakdown lives in a separate sub-row below TO HIT (narrate.ts's
    // `accuracyProvenanceRow`), labelled with the net (`ACC +1`) and carrying each named source as
    // its own unbreakable `.ac-source` chip — raw ids still read as titles (`displaySourceName`),
    // statuses still pass through as-is, and a NEGATIVE value prints the unicode minus `−`
    // (`signedTight`), not an ASCII hyphen — so "Impaired -1" (ASCII) would silently never match
    // and pass for the wrong reason (a check that can't fail is worse than no check).
    const sources = await card.locator(".ac-row-acc .ac-source").allInnerTexts();
    expect(sources).toContain("Accurate +1");
    expect(sources).toContain("Impaired −1"); // note: unicode minus (U+2212), not a hyphen
    expect(sources).toContain("Lock On +1");
    expect(text).not.toContain("tg_accurate");
    expect(await card.locator(".ac-row-acc .ac-cell-label").innerText()).toBe("ACC +1"); // +1 −1 +1

    await card.screenshot({ path: CARD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[accuracy-attribution-hud] breakdown card screenshot → ${CARD_SHOT}`);

    await page.close();
  }, 45000);

  test("2.3 — a real adjacent Spotter confers advantage onto an attacking ally vs a Lock-On'd target: the card names the dropped second d20", async () => {
    const { page, card, text } = await fireAndReadCard({
      encounterId: SPOTTER_ENC,
      boardTitle: "Spotter Advantage",
      unitId: "ally",
      weaponName: "Long Rifle",
      tx: 9,
      ty: 4,
      consumeLockOn: true,
    });

    // narrate.ts's `toHitRow` phrases a kept-vs-dropped advantage roll
    // as "(rolled twice, dropped N)", not the old ledger's "(advantage, dropped N)" — read
    // directly off `toHitRow`'s `d20Part` construction, not inferred.
    expect(text).toContain("d20 18 (rolled twice, dropped 10)");
    expect(text).toContain("+ 1 Accuracy die"); // Lock On's real accuracy die, scripted to face 1 — signedSpaced, not the old "+1 acc"
    expect(await card.locator(".ac-row-acc .ac-source").allInnerTexts()).toContain("Lock On +1"); // the accuracy-provenance chip
    // The TO HIT row: the running total in its value cell, the defense it was rolled against in the
    // explanation — and the same pair on the collapsed glance, which is what the table reads.
    const toHitRow = card.locator(".ac-row").filter({ has: page.locator(".ac-cell-label", { hasText: /^TO HIT$/ }) });
    expect(await toHitRow.locator(".ac-cell-value").innerText()).toBe("19");
    expect(await toHitRow.locator(".ac-cell-detail").innerText()).toContain("short of Evasion 50");
    expect(await card.locator(".ac-toggle .ac-sub").innerText()).toContain("19 short of EVA 50");
    expect(await card.locator(".ac-toggle .ac-stamp").innerText()).toBe("MISS");

    await page.close();
  }, 45000);

  test("2.3 negative — the SAME Spotter and ally, target WITHOUT Lock On: no Particularize condition, no advantage, a plain single d20", async () => {
    const { page, card, text } = await fireAndReadCard({
      encounterId: NO_LOCKON_ENC,
      boardTitle: "Spotter No Lock On",
      unitId: "ally",
      weaponName: "Long Rifle",
      tx: 9,
      ty: 4,
    });

    // Unaffected by the narrator switch, checked deliberately rather
    // than left alone by omission: no accuracy modifier fires here (net 0, nothing to name), so
    // narrate.ts's `accuracyProvenanceRow` suppression (this project's own fix B) means there is
    // no accuracy row at all — the plain "d20 10 vs Evasion 50" TO HIT row still contains
    // "d20 10", and the narrator never emits the word "advantage" anywhere (`toHitRow`'s phrasing
    // is "rolled twice, dropped N", checked in the sibling test above) — both negatives hold under
    // either ledger.
    expect(text).toContain("d20 10");
    expect(text).not.toContain("advantage");
    expect(text).not.toContain("dropped");
    expect(await card.locator(".ac-row-acc").count()).toBe(0);

    await page.close();
  }, 45000);
});
