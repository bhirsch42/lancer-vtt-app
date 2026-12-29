/**
 * Flow — **the Bondmate designation gesture**. A real GM, in a real browser, bonds two pilots through
 * the shipped `StatusEditor` partner picker (`<select aria-label="status partner">`) — and the bonded
 * pilot's next save shows the +1 on the COMMS.app result card.
 *
 * `packages/rules/src/encounter/bondmateReachability.test.ts` covers all four arms —
 * self/confer, each with its adjacent/non-adjacent discriminating pair — over a real `spawnMech` +
 * the real `apply_status`-with-`partner` command. What that tier cannot cover is whether a GM can
 * PRODUCE the designation from the browser at all, and whether the resulting bonus is VISIBLE on the
 * card a player actually reads. The designation here is driven through the real EDIT-inspector form
 * (statuses are authored ONLY on the EDIT desktop) — never a seeded command, because seeding it
 * server-side would go green while a real GM still couldn't bond anyone.
 *
 * **The save-forcing means** is `ace-flight-reachability.e2e.ts`'s shape: a separate real on-foot
 * Grenadier pilot (`spawnPilot` via `deployPilot`, carrying `pg_frag_grenades` — a mech carries no
 * pilot-gear row) throws at the carrier's cell. The Bondmate partner stands
 * ADJACENT to the carrier (the bonus's own gate), which puts it inside the grenade's Blast 1 disk
 * — deliberately: ONE throw forces BOTH saves, so a single card witnesses BOTH halves of the bond
 * (the carrier's own +1 AND the conferred +1 on the talent-less partner), each as a 4th signed
 * term on its save line (`saveCheckBonus` draws an accuracy die — `SaveStep.accuracy`, rendered
 * beside the d20 and the flat save bonus; the engine tier pins that mapping).
 *
 * **The discriminating pair is across the two tests**: identical encounter shape, identical throw
 * gesture, the ONLY difference is whether the GM's designation gesture happened — the undesignated
 * encounter's save lines carry exactly 3 terms (no accuracy die is even drawn: its dice script
 * would exhaust on a 4th draw). So a 4-term line in test 1 is attributable to the gesture, not to
 * adjacency or anything ambient. (The engine tier owns the finer non-adjacent negatives.)
 *
 * **Save-line shape**: a real spawned Everest's flat save bonus is never hardcoded — the assertion
 * is the TERM COUNT (3 vs 4), plus the scripted accuracy face for the positive.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { Page } from "playwright-core";
import { deployMech, deployPilot } from "../src/lib/encounter/deploy";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { loginAsGm, menuAction, narratedSaveRows, openCombat, openResultCard, targetingBanner, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const BONDED_TALENT = "t_bonded";
const FRAG_GRENADES = "pg_frag_grenades";
const CELL = 40;

const CARRIER_ID = "carrier";
const CARRIER_NAME = "Huckleberry"; // the t_bonded:1 holder
const PARTNER_ID = "mate";
const PARTNER_NAME = "Sidekick"; // holds NO talent — the confer half's whole point
const GRENADIER_ID = "grenadier";
const GRENADIER_NAME = "Grenadier";

const BOND_ENC = "bondmate-designation";
const NOBOND_ENC = "bondmate-designation-undesignated";

/** Carrier + adjacent partner far from the origin so the UNIT panel (fixed top-left) can't occlude
 *  the throw's target click. Partner adjacent to carrier — the bonus's own adjacency gate AND inside
 *  the Blast 1 disk of a throw at the carrier's cell (deliberate, see header). Grenadier 2 cells
 *  away — outside the disk. */
const CARRIER_POS = { x: 14, y: 4 };
const PARTNER_POS = { x: 14, y: 5 };
const GRENADIER_POS = { x: 12, y: 4 };

/** A real level-2 GMS Everest pilot; `bonded` ⇒ really took `t_bonded:1` on the sheet. */
function everestPilot(id: string, mechName: string, opts: { bonded?: boolean } = {}): PilotData {
  const { bonded = false } = opts;
  return {
    id,
    callsign: mechName.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: bonded ? { [BONDED_TALENT]: 1 } : {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "gm",
  };
}

/** A real on-foot pilot carrying `pg_frag_grenades` — the save-forcing means (see header). */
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

/**
 * Carrier (t_bonded:1) + adjacent talent-less partner + an ACTIVATED grenadier two cells off.
 * NO Bondmate status anywhere — producing it is the browser gesture under test (`BOND_ENC`), or
 * deliberately never produced (`NOBOND_ENC`, the discriminating pair's negative).
 */
function seededEncounter(id: string, title: string): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 10 })).state;
  const carrier = deployMech({ actorId: "gm", pilot: everestPilot("p-carrier", CARRIER_NAME, { bonded: true }), mechIdx: 0, compendium, combatantId: CARRIER_ID });
  if (!carrier.ok) throw new Error(carrier.error);
  s = unwrap(applyEncounter(s, carrier.value)).state;
  const partner = deployMech({ actorId: "gm", pilot: everestPilot("p-mate", PARTNER_NAME), mechIdx: 0, compendium, combatantId: PARTNER_ID });
  if (!partner.ok) throw new Error(partner.error);
  s = unwrap(applyEncounter(s, partner.value)).state;
  const g = deployPilot({ actorId: "gm", pilot: grenadierPilot("p-grenadier"), compendium, combatantId: GRENADIER_ID });
  if (!g.ok) throw new Error(g.error);
  s = unwrap(applyEncounter(s, g.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: CARRIER_ID, to: { grid: "square", ...CARRIER_POS } })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: PARTNER_ID, to: { grid: "square", ...PARTNER_POS } })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: GRENADIER_ID, to: { grid: "square", ...GRENADIER_POS } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: GRENADIER_ID })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app — the Bondmate designation gesture (session-one-combat-readiness Phase 5.2 browser tier)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: (encounterId) => {
        // BOND_ENC: TWO agility saves (carrier + blast-caught adjacent partner), each drawing
        // d20 then ONE accuracy d6 (the +1 saveCheckBonus each side of the bond folds) — the
        // stream is deliberately symmetric so save ordering can't matter.
        if (encounterId === BOND_ENC) return scriptedDiceSource([15, 4, 15, 4]);
        // NOBOND_ENC: the SAME two saves, but nobody is designated — no accuracy die is drawn at
        // all (acc === 0 draws exactly one d20 per save). A 4th draw would exhaust the script —
        // itself a witness that no bonus folded.
        return scriptedDiceSource([15, 15]);
      },
      encounters: {
        [BOND_ENC]: { snapshot: { state: seededEncounter(BOND_ENC, "Bondmate Designation") } },
        [NOBOND_ENC]: { snapshot: { state: seededEncounter(NOBOND_ENC, "Bondmate Undesignated") } },
      },
      // The real shipped core-rulebook sidecar — see readCoreRulebookSidecar's own doc.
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

  /** The board's one-time centring anchor — capture right after the board mounts, BEFORE any
   *  EDIT flip: EDIT's extra Tools row shrinks the wrap AFTER the centring froze, so an anchor
   *  captured post-flip puts every click in the wrong place. */
  async function captureAnchor(page: Page, encounterId: string): Promise<{ x: number; y: number }> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
    return { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  }

  async function cellPixel(page: Page, anchor: { x: number; y: number }, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    return { x: wrap.x + anchor.x + cell.x * CELL + CELL / 2, y: wrap.y + anchor.y + cell.y * CELL + CELL / 2 };
  }

  /** Drive the grenadier's real Frag Grenade throw at the carrier's cell and return the NEW
   *  resolution card once it lands (the same gesture `ace-flight-reachability.e2e.ts` proved). */
  async function throwGrenadeAtCarrier(page: Page, encounterId: string) {
    const anchor = await captureAnchor(page, encounterId);
    const feed = page.locator(".comms-feed");
    const countBefore = await feed.locator(".comms-line-resolution").count();
    // The grenadier is pre-ACTIVATED in the seed; Gear → Use Frag Grenade on its command menu arms the cell throw.
    await menuAction(page, GRENADIER_ID, ["Gear", "Use Frag Grenade"]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    const site = await cellPixel(page, anchor, CARRIER_POS);
    await page.mouse.click(site.x, site.y);
    const card = feed.locator(".comms-line-resolution").nth(countBefore);
    await card.waitFor({ timeout: 15000 });
    return card;
  }

  test("a GM bonds two pilots through the real EDIT-inspector partner picker, and BOTH sides' save lines show the +1 accuracy term on the card", async () => {
    // ── 1. THE DESIGNATION GESTURE — the real StatusEditor partner picker, never a seeded command.
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, BOND_ENC);
    const anchor = await captureAnchor(gm, BOND_ENC); // BEFORE the EDIT flip — see captureAnchor's doc

    await setBoardMode(gm, "edit");
    const carrierPx = await cellPixel(gm, anchor, CARRIER_POS);
    await gm.mouse.dblclick(carrierPx.x, carrierPx.y);
    const editWindow = gm.locator(".gms-window").filter({ hasText: `EDIT · ${CARRIER_NAME}` });
    await editWindow.first().waitFor({ timeout: 10000 });

    await editWindow.getByPlaceholder("add status…").fill("Bondmate");
    // Select by VALUE (the option's value IS the combatant id), then POLL the committed value
    // before submitting — a settle-race guard the sibling source picker needs too.
    const partnerSelect = editWindow.locator('select[aria-label="status partner"]');
    await partnerSelect.selectOption({ value: PARTNER_ID });
    await waitFor(async () => (await partnerSelect.inputValue()) === PARTNER_ID, "GM's partner picker registers the Bondmate pick");
    await editWindow.locator(".cw-status-form button.cw-btn").click();

    // Client-side witness: the GM's own window rendered the applied designation.
    await editWindow.locator(".cw-status-chip", { hasText: "Bondmate" }).waitFor({ timeout: 10000 });
    // Server-authoritative witness: the designation is real AND carries the real partner id — the
    // exact shape the engine tier's four arms key on.
    await waitFor(
      () => stack.world.resolveEncounter(BOND_ENC).state.combatants[CARRIER_ID]!.statuses.some((s) => s.name === "Bondmate" && s.partner === PARTNER_ID),
      "authoritative carrier state carries the partner-bearing Bondmate designation",
    );
    await gm.close();

    // ── 2. THE VISIBLE CONSEQUENCE — one real throw forces both saves; each line shows 4 terms
    // (d20, face, flat bonus, the bond's accuracy die), the 4th being the scripted face 4.
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await openCombat(page, stack, BOND_ENC);
    const card = await throwGrenadeAtCarrier(page, BOND_ENC);

    const saves = await narratedSaveRows(await openResultCard(card));
    expect(saves).toHaveLength(2); // carrier + the blast-caught adjacent partner

    // Split the two rows by WHOSE save each is, rather than asserting a shape over both
    // indifferently — the two halves of the bond render differently (see the credit assertions
    // below), so which row is which is load-bearing. Each row opens with the roller's name.
    const carrier = saves.find((r) => r.text.startsWith(`${CARRIER_NAME} `));
    const partner = saves.find((r) => r.text.startsWith(`${PARTNER_NAME} `));
    if (!carrier || !partner) throw new Error(`expected one SAVE row per bonded pilot, got: ${JSON.stringify(saves)}`);

    // Each row carries the d20, the flat bonus, and the bond's accuracy die — the scripted face 4,
    // which only the bond draws here.
    for (const row of [carrier, partner]) expect(row.text).toMatch(/Agility save d20 \d+ [+−] \d+ bonus \+ 4 Accuracy die (?:beats|meets|short of) DC \d+ — (PASS|FAIL)$/);

    // The named source, asserted rather than stepped over. The carrier holds `t_bonded:1` itself,
    // so its credit is unqualified; the partner holds NO talent, so the SAME +1 on its row must be
    // credited back to the carrier by name. That asymmetry is what distinguishes "the bond
    // conferred a boon" from "both pilots happened to get a bonus."
    expect(carrier.sources).toEqual(["Bonded I +1"]);
    expect(partner.sources).toEqual([`Bonded I +1 via ${CARRIER_NAME}`]);

    await card.screenshot({ path: `${shotDir()}/bondmate-designation-card.png` });
    await page.close();
  }, 60000);

  test("discriminating negative: the SAME pair, SAME throw, but the GM never designated — both save lines carry exactly 3 terms", async () => {
    // Positive witness first: the pair is really adjacent and really undesignated — what makes the
    // absent 4th term meaningful (nobody bonded them; not a card bug, not a geometry accident).
    const s = stack.world.resolveEncounter(NOBOND_ENC).state;
    expect(s.combatants[CARRIER_ID]!.statuses.some((st) => st.name === "Bondmate")).toBe(false);

    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await openCombat(page, stack, NOBOND_ENC);
    const card = await throwGrenadeAtCarrier(page, NOBOND_ENC);

    const saves = await narratedSaveRows(await openResultCard(card));
    expect(saves).toHaveLength(2);
    for (const row of saves) {
      expect(row.text).toMatch(/Agility save d20 \d+ [+−] \d+ bonus (?:beats|meets|short of) DC \d+ — (PASS|FAIL)$/); // no accuracy term at all — nothing was designated
      // The negative half of the attribution assertion above: with no modifier folded, the step
      // omits its contributions entirely and no sub-row names one — so the positive's
      // `Bonded I +1` is attributable to the designation gesture, not ambient on every save.
      expect(row.sources).toEqual([]);
    }

    await page.close();
  }, 60000);
});
