/**
 * Flow — PILOT.app's unspent-allocation flags:
 *
 *   log in as a player → turn on the PILOT sheet's EDIT for the **incomplete** pilot (Recon, LL0,
 *   one rank-I talent) → assert the build line and each section head's own flag →
 *   allocate the two LL0 mech-skill points through the real steppers → assert the Mech
 *   Skills flag clears and the header counts down, *after* the allocation has landed on
 *   the authoritative server → **assert no section moved a pixel while it cleared** → switch to
 *   the **fully-built** pilot (Vanguard) → assert the line reads `BUILD COMPLETE` with no flag
 *   anywhere on the sheet.
 *
 * This is the browser half of the property: **the flags and the header hit zero exactly
 * when the build is finished.** The headless component test
 * (`src/routes/home/PilotSheetEdit.render.test.tsx`) pins the same signals
 * against a hand-transcribed p.19 chart; what only the browser can show is (a) that the
 * marks survive the real `/ws/roster` round-trip — the DOM the player actually reads is
 * rebuilt from the server's authoritative roster, not from an optimistic local guess — and
 * (b) the **no-reflow** property, which is a layout fact no happy-dom tier can observe at
 * all: a mark appearing or disappearing mid-edit must not shift the form being edited.
 *
 * Expected counts are **hand-transcribed from the printed LEVEL CHART**, never re-derived
 * from `buildSignals` inside the test (that would assert the model against itself and pass
 * at any value). Recon at LL0 holds one rank-I talent, so six tasks are open: 2 mech-skill
 * points, 4 skill-trigger ranks + their 4-distinct shape, 2 remaining talent ranks + the
 * 3-distinct shape, and 6 pilot-gear slots. Licenses (budget `level` = 0) and Core Bonuses
 * (`floor(level/3)` = 0) have nothing open at LL0 and must stay silent.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster } from "./harness";
import { seedForgeRoster, RECON_ID } from "./seed-forge";
import { closeRailPage, loginAsPlayer, openApp } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const BADGES_SHOT = `${shotDir()}/pilot-build-badges.png`;

describe.skipIf(chrome === null)("PILOT.app — unspent-allocation flags + build header", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedForgeRoster().state);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("every allocation row flags its own unspent count, the header aggregates it, both clear on a finished build, and clearing one shifts nothing", async () => {
    const page = await stack.browser.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);

    // ── Recon — the incomplete LL0 build ────────────────────────────────────────────
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openPilotEditor(page);

    // The header aggregate. Six open tasks (transcribed above), all `todo` — no INVALID chip.
    expect(await headerChips(page)).toEqual(["6 UNSPENT"]);

    // Per-section. Each unfinished section head wears an `is-flag-*` mark and carries every
    // signal the advisor emitted for it, verbatim, as the head's hover text — the
    // Σ-budget one and, at LL0, the distinct-key *shape* one, deliberately kept as two
    // lines because they say different things (a rank-III talent satisfies the first and
    // fails the second).
    expect(await rowFlag(page, "MECH SKILLS")).toEqual(["todo", "▲ 2 unspent mech-skill points"]);
    expect(await rowFlag(page, "SKILL")).toEqual([
      "todo",
      "▲ 4 unspent skill-trigger ranks",
      "▲ needs 4 distinct skill triggers at LL0 (0 held)",
    ]);
    expect(await rowFlag(page, "TALENTS")).toEqual([
      "todo",
      "▲ 2 unspent talent ranks",
      "▲ needs 3 distinct talents at LL0 (1 held)",
    ]);
    // Pilot gear's one flag rides its first section, WEAPONS.
    expect(await rowFlag(page, "WEAPONS")).toEqual(["todo", "▲ 6 pilot-gear slots open"]);
    expect(await rowFlag(page, "LICENSES")).toEqual([]);
    expect(await rowFlag(page, "CORE")).toEqual([]);

    // The flag really is painted, never laid out: an unfinished section must own no extra box.
    // Every section's layout is captured HERE, in the all-flagged state, and re-read
    // below once the HASE flag has cleared — the two must be identical to the pixel.
    const layoutFlagged = await rowLayout(page);

    // The developer's aesthetic reference — the loud header strip above an editor whose rows
    // are all flagged (the "unfinished build announces itself at a glance" state).
    await page.screenshot({ path: BADGES_SHOT, fullPage: false });

    // ── Spend the LL0 mech-skill budget through the real steppers ───────────────────
    // Assert the AUTHORITATIVE server state first, not the DOM: the flag must be re-rendered
    // off a roster the server actually holds, so the read below can't be an optimistic guess
    // that a reconcile would later take back.
    expect(serverRoster(stack.world).pilots[RECON_ID]!.mechSkills.hull).toBe(0);
    await page.getByRole("button", { name: "increment Hull" }).click();
    await page.getByRole("button", { name: "increment Agility" }).click();
    await waitFor(() => {
      const skills = serverRoster(stack.world).pilots[RECON_ID]!.mechSkills;
      return skills.hull === 1 && skills.agi === 1;
    }, "the two HASE allocations to land on the server");

    // Σ is now 2/2 — the section is finished, so its flag is DARK and the header counts down
    // by exactly one. (The reducer wall agrees: the "+" is disabled at budget.)
    await page.waitForFunction(
      () => document.querySelectorAll(".unit-sheet-buildbar .unit-sheet-buildchip").length === 1
        && document.querySelector(".unit-sheet-buildbar .unit-sheet-buildchip")?.textContent?.trim() === "5 UNSPENT",
      { timeout: 15000 },
    );
    expect(await rowFlag(page, "MECH SKILLS")).toEqual([]);
    expect(await headerChips(page)).toEqual(["5 UNSPENT"]);
    // Everything else is untouched — the countdown is attributed to its own section.
    expect(await rowFlag(page, "TALENTS")).toEqual([
      "todo",
      "▲ 2 unspent talent ranks",
      "▲ needs 3 distinct talents at LL0 (1 held)",
    ]);

    // ── THE NO-REFLOW PROPERTY ──────────────────────────────────────────────────────
    // The reason the chip became a margin flag: completing an allocation mid-edit must not
    // move the sheet under the player's cursor. Every section's box — the build line included
    // — must be byte-identical to the all-flagged capture above. This assertion is NOT a
    // hollow negative: the reads bracketing it prove the HASE flag was lit before and is
    // dark after, so the window in which "nothing moved" is meaningful is established by
    // the very state change under test. (Only the browser can see this at all: happy-dom
    // does no layout, so the component tier is structurally blind to it.)
    expect(await rowLayout(page)).toEqual(layoutFlagged);

    // ── Vanguard — the finished LL0 build ───────────────────────────────────────────
    // (The RAW starting shape: 2 HASE, four distinct rank-I triggers, three distinct rank-I
    // talents, every pilot-gear slot filled. Built through the real reducer in `seed-forge.ts`.)
    await closeRailPage(page);
    await page.locator(".shell-strip").getByRole("button", { name: /^Switch pilot — / }).click();
    await page.getByRole("button", { name: "Select pilot Vanguard" }).click();
    await openPilotEditor(page);

    expect(await headerChips(page)).toEqual(["BUILD COMPLETE"]);
    // Zero flags anywhere on the sheet — the "hits zero exactly when the build is legal"
    // half of the property. Its counterpart (a complete build losing one talent rank revives
    // both the row flag and the header) is the component test's defeat control.
    expect(await page.locator(".unit-sheet-build.is-pilot .is-flag-todo, .unit-sheet-build.is-pilot .is-flag-warn").count()).toBe(0);

    await page.close();
  }, 60000);
});

/** Open the PILOT page from the strip and turn EDIT on; resolves once the build line is live. */
async function openPilotEditor(page: Page): Promise<void> {
  await openApp(page, "PILOT");
  await page.getByRole("button", { name: "EDIT", exact: true }).click();
  // Waiting on the build line (rather than a stepper) also establishes that the flag model
  // rendered at all before anything is read.
  await page.locator(".unit-sheet-build.is-pilot .unit-sheet-buildbar").waitFor({ timeout: 15000 });
}

/** The build line's chips, trimmed, in render order. */
async function headerChips(page: Page): Promise<string[]> {
  const raw = await page.locator(".unit-sheet-buildbar .unit-sheet-buildchip").allTextContents();
  return raw.map((t) => t.trim());
}

/**
 * The build flag on the PILOT sheet's section head whose title starts with `titlePrefix`, as
 * `["<severity>", ...verbatim reason lines]` — or `[]` when the section is finished. The severity
 * is the head's `is-flag-*` modifier (the mark is an inset rule and a `::before` glyph with no box
 * of its own — that is exactly why it costs no layout) and the reasons are the head's hover title.
 */
async function rowFlag(page: Page, titlePrefix: string): Promise<string[]> {
  return await page.evaluate((prefix) => {
    const head = [...document.querySelectorAll(".unit-sheet-build.is-pilot .unit-sheet-lgroup-head")].find((h) =>
      (h.querySelector(".unit-sheet-lgroup-title")?.textContent ?? "").startsWith(prefix),
    );
    if (!head) throw new Error(`no section head whose title starts with "${prefix}"`);
    const severity = head.classList.contains("is-flag-warn") ? "warn" : head.classList.contains("is-flag-todo") ? "todo" : null;
    const title = head.getAttribute("title") ?? "";
    if (severity === null) return title === "" ? [] : ["UNFLAGGED HEAD WITH LEFTOVER TITLE", title];
    return [severity, ...title.split("\n")];
  }, titlePrefix);
}

/**
 * Every section's LAYOUT geometry, in document order (the build line, then each section head and
 * row). `offsetTop`/`offsetHeight` rather than `getBoundingClientRect()` deliberately: those are
 * layout metrics, so a scroll position that happens to differ between two reads cannot perturb
 * them, and any real reflow still shows up as a moved `top` or a changed `height`.
 *
 * **`await document.fonts.ready` is load-bearing, not defensive.** The sheet pulls Archivo +
 * JetBrains Mono from Google Fonts over the real network, and a face that swaps in between the two
 * captures reflows the entire document, which this assertion would (correctly, but uselessly)
 * report as a layout shift. Settling fonts before each read is what makes the comparison
 * attributable to the flag and nothing else.
 */
async function rowLayout(page: Page): Promise<{ i: number; top: number; height: number }[]> {
  return await page.evaluate(async () => {
    await document.fonts.ready;
    const sel = ".unit-sheet-buildbar, .unit-sheet-lgroup-head, .unit-sheet-lrow, .unit-sheet-section";
    const els = [...document.querySelectorAll(`.unit-sheet-build.is-pilot :is(${sel})`)] as HTMLElement[];
    return els.map((el, i) => ({ i, top: el.offsetTop, height: el.offsetHeight }));
  });
}

/** Poll a predicate (ws settling) instead of a fixed sleep. `label` names what timed out. */
async function waitFor(pred: () => boolean, label: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
