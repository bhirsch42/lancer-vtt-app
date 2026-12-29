/**
 * Flow #1 — the PILOT page's edit path:
 *   log in as a player → pick the owned pilot → the PILOT rail page opens on the VIEW
 *   tab (the pilot's-license card) → switch to the EDIT tab → allocate a HASE point
 *   through the kit → confirm it PERSISTS on the server and survives a reload → confirm
 *   UNDO reverses it.
 *
 * Real assertions: the allocation is read back off the **backend's authoritative
 * roster state** (not just the DOM), confirmed to survive a full page reload, then
 * confirmed reverted on the server after Undo. This exercises the genuine
 * `/ws/roster` round-trip + per-actor undo through the browser.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster, PLAYER_SLOT } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp } from "./steps";

const chrome = resolveChrome();
const SEED_PILOT = "seed-pilot-1";

describe.skipIf(chrome === null)("flow #1 — desktop edit view (allocate → persist → undo)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("HASE allocation persists on the server, survives reload, and undoes", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);

    // The seeded pilot is owned by the player slot → it shows as a tile in the picker.
    await page.getByRole("button", { name: "Select pilot Recon" }).click();

    // Open the PILOT page from the strip (its sheet, read-only); EDIT turns the sheet's controls on.
    await openApp(page, "PILOT");
    await page.getByRole("button", { name: "EDIT", exact: true }).click();

    // EDIT is live over /ws/roster. Wait for a control only EDIT mounts.
    await page.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 15000 });

    // Sanity: the seed pilot starts at hull 0 on the server.
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.mechSkills.hull).toBe(0);

    // Allocate one Hull point via the real "+" stepper in the HASE Hull cell.
    await page.getByRole("button", { name: "increment Hull" }).click();

    // It round-trips to the authoritative server roster (the real persistence proof).
    await waitFor(() => serverRoster(stack.world).pilots[SEED_PILOT]!.mechSkills.hull === 1);
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.mechSkills.hull).toBe(1);
    // The owner is still the verified player slot (server-stamped, not forged).
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.owner).toBe(PLAYER_SLOT);

    // UNDO reverses it on the server, in-session (per-actor undo over /ws/roster).
    // Undo stacks are memory-only by design (reset on reconnect), so this must be the
    // same live editing session that issued the command.
    const undoBtn = page.locator(".unit-sheet-editbar").getByRole("button", { name: "UNDO", exact: true });
    // The undo affordance enables once the server's roster_change carries undo-state
    // back (the command is on this actor's per-actor undo stack).
    await undoBtn.waitFor();
    await page.waitForFunction(
      () => {
        const b = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "UNDO");
        return b !== undefined && !(b as HTMLButtonElement).disabled;
      },
      { timeout: 15000 },
    );
    await undoBtn.click();
    await waitFor(() => serverRoster(stack.world).pilots[SEED_PILOT]!.mechSkills.hull === 0);
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.mechSkills.hull).toBe(0);

    // PERSISTENCE-ACROSS-RELOAD: re-allocate, then throw away the whole page and
    // rebuild it. The token auto-reclaims and the remembered pilot lands on the
    // desktop; the server-authoritative roster still holds the allocation (the DOM
    // was reconstructed from the server, not from any client cache).
    await page.getByRole("button", { name: "increment Hull" }).click();
    await waitFor(() => serverRoster(stack.world).pilots[SEED_PILOT]!.mechSkills.hull === 1);
    await page.reload({ waitUntil: "domcontentloaded" });
    // EDIT rides the URL (`/pilot/edit`), so the reload lands back on the sheet in EDIT.
    await page.getByRole("button", { name: "EDITING", exact: true, pressed: true }).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 15000 });
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.mechSkills.hull).toBe(1);
    // And the rebuilt DOM reflects the persisted value (the Hull stepper reads 1).
    const hullStepper = page.locator(".be-stepper", {
      has: page.getByRole("button", { name: "increment Hull" }),
    });
    expect((await hullStepper.locator(".be-stepval").innerText()).trim()).toBe("1");

    await page.close();
  }, 30000);

  // Adding pilot gear through the real picker renders the held row's own stat-grant caption
  // (`.unit-sheet-gear-grants`) — the browser proof that the DOM change actually reaches a user, not just
  // the headless component-render tier (`PilotSheetEdit.gearProfile.test.tsx`). Light
  // Hardsuit mixes additive (HP) and replace-mode (EVASION/E-DEF/SPEED) bonuses, so this also
  // proves the set-vs-add `=`/`+` distinction survives end to end through the real `/ws/roster`
  // round trip.
  test("adding pilot gear surfaces its stat-grant caption on the held row", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "PILOT");
    await page.getByRole("button", { name: "EDIT", exact: true }).click();
    await page.getByRole("button", { name: "Add armor" }).waitFor({ timeout: 15000 });

    // The seed pilot starts with no pilot gear.
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.gear).toEqual([]);

    await page.getByRole("button", { name: "Add armor" }).click();
    await page.getByRole("button", { name: "Light Hardsuit", exact: false }).first().click();
    await page.getByRole("button", { name: "ADD LIGHT HARDSUIT" }).click();

    // Round-trips to the authoritative server roster.
    await waitFor(() => (serverRoster(stack.world).pilots[SEED_PILOT]!.gear as string[]).includes("pg_light_hardsuit"));

    // The held row now carries its stat-grant caption, hand-transcribed from
    // `reference/lancer-data/lib/pilot_gear.json` exactly like the COMPENDIUM card's pin
    // (`compendiumData.test.ts`) — additive HP as `+3`, replace-mode EVASION/E-DEF/SPEED
    // as `=N`, never a naive `+N` that would misrepresent a SET as an ADD.
    const caption = page.locator(".unit-sheet-gear-grants");
    await caption.waitFor({ timeout: 10000 });
    expect((await caption.innerText()).trim()).toBe("GRANTS HP +3 · EVASION =10 · E-DEF =10 · SPEED =4");

    await page.close();
  }, 30000);
});

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
