/**
 * Flow — **Map setup's Environment section**: the real-browser proof of the GM-facing
 * `set_environment` control (the effects DSL's `scene_environment` predicate is dead without a
 * GM-facing way to set the fact it reads). The command path itself (dispatch → reducer → undo →
 * reconcile to a second client) is proven headlessly by `encounterEnvironment.flow.test.ts`; this
 * flow guards the one thing that can't: the actual UI wiring — the None/Zero-G/Underwater chips
 * render in Map setup, clicking one issues `set_environment` over the real ws, the
 * server-authoritative state changes, and the pressed chip reflects it (`aria-pressed`).
 *
 * Screenshot: `ENVIRONMENT_TAG_SHOT`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { gotoStage, loginAsGm, openMapSetup } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "env-tag";
const SHOT_DIR = shotDir();
const ENVIRONMENT_TAG_SHOT = process.env.ENVIRONMENT_TAG_SHOT ?? `${SHOT_DIR}/environment-tag-edit.png`;

/** A bare square encounter — the Environment section needs only a board to author on. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Hazard Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 14 })).state;
  return s;
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("COMBAT.app Map setup Environment section (LL0 DSL Primitives III, P6)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The server's authoritative encounter state, live (the real source of truth — never the DOM). */
  function encounterState(): EncounterState {
    return stack.world.resolveEncounter(ENCOUNTER_ID).state;
  }

  test("None/Zero-G/Underwater chips set and clear the encounter's environment tag over the real ws", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

      // Open Map setup: the strip's narrow page (`website-shell` 4.1).
      await openMapSetup(page);
      await page.getByText("Environment").first().waitFor({ timeout: 10000 });

      // Fresh encounter: no environment set — "None" starts pressed, server state confirms.
      expect(encounterState().environment).toBeUndefined();
      expect(await page.getByRole("button", { name: "None", exact: true }).getAttribute("aria-pressed")).toBe("true");

      // Click "Zero-G" — issues set_environment over the real ws; server state flips.
      await page.getByRole("button", { name: "Zero-G", exact: true }).click();
      await waitFor(() => encounterState().environment === "zero_g");
      expect(await page.getByRole("button", { name: "Zero-G", exact: true }).getAttribute("aria-pressed")).toBe("true");
      expect(await page.getByRole("button", { name: "None", exact: true }).getAttribute("aria-pressed")).toBe("false");

      await page.waitForTimeout(200);
      await page.screenshot({ path: ENVIRONMENT_TAG_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[environment-tag] EDIT screenshot (Zero-G set) → ${ENVIRONMENT_TAG_SHOT}`);

      // Click "Underwater" — changes the tag (not additive; a closed one-of-three picker).
      await page.getByRole("button", { name: "Underwater", exact: true }).click();
      await waitFor(() => encounterState().environment === "underwater");
      expect(await page.getByRole("button", { name: "Underwater", exact: true }).getAttribute("aria-pressed")).toBe("true");
      expect(await page.getByRole("button", { name: "Zero-G", exact: true }).getAttribute("aria-pressed")).toBe("false");

      // Click "None" — clears back to no environment.
      await page.getByRole("button", { name: "None", exact: true }).click();
      await waitFor(() => encounterState().environment === undefined);
      expect(await page.getByRole("button", { name: "None", exact: true }).getAttribute("aria-pressed")).toBe("true");
    } finally {
      await page.close();
    }
  }, 60000);
});
