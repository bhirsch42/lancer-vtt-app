/**
 * Flow — the **carrier-ownership anti-forgery wall** at the browser tier. The server-side wall
 * (`isActivateActionLegal`, rung referee-side in `refereeIntent.ts`) rejects any `request_activate`
 * naming an action the actor does not carry. Two halves, mirroring `gm-slots-gate.e2e.ts`'s
 * affordance-vs-wall split:
 *
 *   - **The affordance half.** A player's mech's token command menu mints granted rows only from
 *     the one shared derivation the wall consumes (`carriedGrantedActionIds`; bar ⊆ wall is pinned
 *     both-directions in `carrierOwnershipDerivation.test.ts`, and this flow witnesses the browser
 *     actually rendering that set). The seeded carrier equips `ms_type_i_flight_system`,
 *     deliberately an id whose composite action id is NEVER frozen into `base.affordances` — it
 *     exists only via the enumerate-time overlay mint — so the row appearing at all exercises the
 *     union path a naive frozen-list-only wall would break. The menu's Use Equipment card (where a
 *     system grant sits) shows that row and (window established by it) no "Patch" row; nor does
 *     the Mech System card (where frame / talent grants sit), windowed by its own Stabilize row.
 *
 *   - **The wall half (this carries the weight).** The affordance proves nothing about enforcement,
 *     so the flow reaches into the page's OWN live, already-authenticated `/ws/encounter` socket
 *     (recorded via `addInitScript`) and hand-sends a forged
 *     `encounter_intent { request_activate, action: "pg_patch" }` — an action the mech structurally
 *     cannot carry (pilot-only gear; the pilot's `gear` is `[]` anyway). The server's wall refuses
 *     it BEFORE any dice as category `"illegal"`, the rejection relays to this same socket, and
 *     COMBAT.app surfaces it as the visible categorized toast (`RejectionToast.tsx`) — delivery AND
 *     playback proven on the same page whose state is asserted. The board is unchanged.
 *
 * **The positive control (identical mechanism, same socket, same window).** A rejection alone is
 * ambiguous — a typo'd frame shape, a malformed intent, or an unbound socket would all "reject"
 * too. So the SAME raw-send mechanism then fires the action the actor GENUINELY carries
 * (`ms_type_i_flight_system:0`, composite — the id the bar row itself would fire) and that one must
 * land authoritatively: the server's own state gains the Flying status. The wall demonstrably
 * discriminates; it doesn't blanket-reject raw frames.
 *
 * Timing is deterministic: the seeded encounter pre-activates the carrier (its turn, start-of-turn
 * — the flight system's Protocol window is open), the forged reject applies nothing (so it cannot
 * consume that window), and neither leg draws dice.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, PLAYER_SLOT, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { seedRoster } from "./seed";
import { joinLiveCombat, loginAsPlayer, menuAction, menuCard, menuRow } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "carrier-wall";
const SHOT = `${shotDir()}/carrier-ownership-wall-toast.png`;
const BAR_SHOT = `${shotDir()}/carrier-ownership-wall-bar.png`;

const EVEREST = "mf_standard_pattern_i_everest";
/** The genuinely-carried system — the overlay-mint-only id (see module doc). */
const FLIGHT_SYS = "ms_type_i_flight_system";
const FLIGHT_ROW_NAME = "Type-I Flight System"; // enumerate's overlay-only mint names the row off the compendium item
/** The forged id — pilot-only gear the mech structurally never carries (and this pilot never took). */
const FORGED_ACTION = "pg_patch";
const MECH_NAME = "Hero";

const HERO = { x: 3, y: 3 };

/** A PLAYER-owned Everest pilot whose mech equips the flight system and whose `gear` is `[]` —
 *  `deployMech` freezes `controllerSlotId` off `owner`, so the spawned combatant is genuinely
 *  player-controlled and genuinely Patch-less. */
function heroPilot(): PilotData {
  return {
    id: "hero-pilot",
    callsign: "HERO",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "hero-m", name: MECH_NAME, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [FLIGHT_SYS] }] }],
    owner: PLAYER_SLOT,
  };
}

/** A 12×6 square encounter: the player's carrier placed and PRE-ACTIVATED (its turn, start-of-turn
 *  — the Protocol window the positive control needs is open, and the forged activate cannot be
 *  confused with an out-of-turn economy reject). */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Carrier Wall", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 6 })).state;
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: heroPilot(), mechIdx: 0, compendium, combatantId: "hero" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "hero", to: { grid: "square", x: HERO.x, y: HERO.y } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "hero" })).state;
  return s;
}

/**
 * Record every `/ws/encounter` socket the page opens, BEFORE any page script runs — so the test
 * can later `.send()` a hand-built frame on the app's OWN authenticated connection (what a
 * modified/malicious client would do), never a second connection the test opens itself.
 */
async function armEncounterSocketRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    const w = window as unknown as { __encSockets: WebSocket[]; __encFrameTypes: string[] };
    w.__encSockets = [];
    w.__encFrameTypes = [];
    class RecordedWebSocket extends NativeWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (typeof url === "string" && url.includes("/ws/encounter")) {
          w.__encSockets.push(this);
          this.addEventListener("message", (ev) => {
            try {
              const msg = JSON.parse(String((ev as MessageEvent).data)) as { type?: unknown };
              if (typeof msg.type === "string") w.__encFrameTypes.push(msg.type);
            } catch {
              /* not JSON — ignore */
            }
          });
        }
      }
    }
    window.WebSocket = RecordedWebSocket as unknown as typeof WebSocket;
  });
}

/** Send a raw frame on the page's own newest recorded `/ws/encounter` socket. */
async function sendRawOnEncounterSocket(page: Page, frame: unknown): Promise<void> {
  await page.evaluate((frameJson) => {
    const w = window as unknown as { __encSockets: WebSocket[] };
    const ws = w.__encSockets[w.__encSockets.length - 1];
    if (ws === undefined) throw new Error("no recorded /ws/encounter socket found on this page");
    ws.send(frameJson);
  }, JSON.stringify(frame));
}

/** The recorded server→client frame TYPES seen so far on the page's `/ws/encounter` socket(s). */
async function recordedEncFrameTypes(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __encFrameTypes: string[] }).__encFrameTypes.slice());
}

const resolutionCount = (stack: Stack): number =>
  stack.world.resolveEncounter(ENC).retainedLog().filter((e) => e.tier === "resolution").length;

const hpOf = (stack: Stack, id: string): number => stack.world.resolveEncounter(ENC).state.combatants[id]!.current.hp;

const statusNamesOf = (stack: Stack, id: string): string[] =>
  (stack.world.resolveEncounter(ENC).state.combatants[id]!.statuses ?? []).map((st) => st.name);

describe.skipIf(chrome === null)("the carrier-ownership wall at the browser tier (granted-action-carrier-ownership Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
      // The real shipped sidecar — the server's overlay must genuinely resolve BOTH ids (see helper doc).
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture. It is staged because the harness mirrors production, which
      // carries this pack — NOT because omitting it would blank the sidecar. Since
      // `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is skipped BY ITSELF
      // and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting the fixture would
      // now cost only those entries, not the whole pack. Keep staging it: these flows assert on
      // content that needs it (main-e2e-standing-reds-2026-09 item 8; harness.ts's npcPack doc).
      packs: [npcPack()],
    });
    // The player reaches the combat surface through the real COMBAT-tab gate (joinLiveCombat),
    // which needs the GM's active-encounter pointer set — the real game command, server-side.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the command menu shows the carried set; a forged request_activate on the same authenticated socket is refused with a visible toast; the carried action fired the same way lands", async () => {
    const page = await stack.newPage();
    await armEncounterSocketRecorder(page);
    // Wide viewport: the command menu docks at the canvas's top-left; a wide stage centers the
    // board to its right.
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(page);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // ── The affordance half ─────────────────────────────────────────────────────────
    // The player's own mech is the acting unit, so its command menu shows unasked. The carried
    // granted row renders on the Use Equipment card — this is the WINDOW for the absence check
    // below: granted rows are suppressed until the overlay settles (`loadingOverlay`), so this row
    // appearing proves the granted enumeration ran, and only then does "no Patch row" mean
    // anything (hollow-negative rule). It is also the landmine witness: this row exists ONLY via
    // the enumerate-time overlay mint (never frozen into base.affordances).
    let menu = await menuAction(page, "hero", ["Use Equipment"]);
    const equipment = menuCard(menu, "equipment");
    const flightRow = equipment.locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: FLIGHT_ROW_NAME }) });
    await flightRow.first().waitFor({ timeout: 15000 });
    expect(await flightRow.count()).toBe(1);
    // The forged action's row is genuinely absent (exact row-label match — "Patch" as a substring
    // could collide with unrelated copy).
    const patchLabel = /^\s*Patch\s*$/;
    expect(await equipment.locator(".tcm-label").filter({ hasText: patchLabel }).count()).toBe(0);

    // Screenshot the menu with the carried granted row (a human eyeball on it).
    await page.screenshot({ path: BAR_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[carrier-ownership-wall] carried-row command menu → ${BAR_SHOT}`);

    // Nor on the Mech System card (frame / talent grants), windowed by its own Stabilize row.
    menu = await menuAction(page, "hero", ["Mech System"]);
    await menuRow(menu, "system", "stabilize").waitFor({ timeout: 8000 });
    expect(await menuCard(menu, "system").locator(".tcm-label").filter({ hasText: patchLabel }).count()).toBe(0);

    // ── Baseline, read before the forged frame ──────────────────────────────────────
    expect(resolutionCount(stack)).toBe(0);
    const hpBefore = hpOf(stack, "hero");
    expect(statusNamesOf(stack, "hero")).not.toContain("Flying");
    expect(await page.locator(".combat-rejection-toast").count()).toBe(0);

    // ── The wall half: the forged frame, on the page's OWN authenticated socket ─────
    await sendRawOnEncounterSocket(page, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "hero", action: FORGED_ACTION },
    });

    // The visible rejection: the categorized toast, carrying the wall's own reason (the exact
    // "does not carry" text attributes the reject to the carrier wall, not to budget/status/
    // resolution failures) and the `illegal`-category eyebrow.
    const toast = page.locator(".combat-rejection-toast[role='alert']");
    await toast.waitFor({ timeout: 8000 });
    const toastText = (await toast.textContent()) ?? "";
    expect(toastText).toContain(`does not carry "${FORGED_ACTION}"`);
    expect(toastText).toContain("Illegal action"); // RejectionToast's `illegal` category label

    // Screenshot the surfaced toast for a human eyeball on the styling.
    await page.screenshot({ path: SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[carrier-ownership-wall] forged-activate rejection toast → ${SHOT}`);

    // The toast (the rejection's own round-trip) established the window: the server processed the
    // forged frame, and its authoritative state is untouched — no dice, no resolution, no heal.
    expect(resolutionCount(stack)).toBe(0);
    expect(hpOf(stack, "hero")).toBe(hpBefore);
    expect(statusNamesOf(stack, "hero")).not.toContain("Flying");
    expect(await recordedEncFrameTypes(page)).toContain("encounter_command_rejected");

    // ── The positive control: identical mechanism, the CARRIED action ───────────────
    // Same socket, same frame shape, only the action id differs — the composite id the bar row
    // itself fires. This one must LAND (the wall discriminates; it doesn't blanket-reject raw
    // frames): the server's own state gains the Protocol's Flying status.
    await sendRawOnEncounterSocket(page, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "hero", action: `${FLIGHT_SYS}:0` },
    });
    await waitFor(
      () => statusNamesOf(stack, "hero").includes("Flying"),
      "the carried Type-I Flight activation to land server-side (Flying status on the carrier)",
      { timeoutMs: 8000 },
    );
    // Flying is a status grant, not a heal — HP stays put, which keeps the two legs' observables disjoint.
    expect(hpOf(stack, "hero")).toBe(hpBefore);

    await page.close();
  }, 45000);
});
