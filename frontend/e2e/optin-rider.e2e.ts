/**
 * Flow — the **pre-target opt-in rider checkbox**: a RAW "you **may**…" effect is never applied
 * automatically. It is a checkbox the player ticks (or unticks) *before* firing, and the engine
 * applies it only when the attack's intent carries the recorded answer.
 *
 * The concrete carrier is `t_stormbringer:1` ("1/round, when you successfully attack with a
 * Launcher and consume Lock On, you **may** also knock your target Prone") — the same entry the
 * engine gate (`packages/rules/.../optIn.test.ts`), the entry test, and the CLI proof
 * (`cli/proofs/stormbringer-opt-in.test.ts`) all drive. It is talent-borne overlay content, not part of
 * `SEED_OVERLAY`'s hand-modeled intrinsics, so this flow loads the REAL `packs/core-rulebook`
 * entry and injects it as a world-level fixture sidecar — mirroring `ammo-preselect.e2e.ts`'s
 * own Walking Armory precedent, never touching `packs/core-rulebook` itself.
 *
 * **What only the browser tier can prove here.** The engine gate and the projection are both pinned
 * below the browser. What is NOT provable below it is the seam most easily gotten wrong: **the
 * checkbox renders TICKED from the clause's authored `optInDefault: true`, and a ticked box must
 * actually put `"true"` on the wire.** The engine is fail-closed — a missing `optIn:` answer
 * DECLINES — and there is no live mid-resolve fallback prompt for an opt-in the way the ammo family
 * has one, so a box that rendered ticked but sent nothing would silently not fire the rider, with
 * every unit test still green and the UI quietly lying to the player.
 *
 *   - **`optin-default-on`** — arm Skirmish from the attacker's command menu (Attack → Skirmish →
 *     the Launcher, which arms at once; the rider checkbox sits in the menu's fire card), confirm the rider checkbox is visible PRE-TARGET
 *     (before any board click) and already CHECKED off the authored default, **touch nothing**,
 *     fire, and assert Prone landed on the target and the 1/round cap was spent.
 *   - **`optin-unticked`** — same board, but UNTICK the box before firing: Prone must NOT land and
 *     the cap must NOT be spent, because the opt-in gate sits ABOVE the cap check so declining
 *     costs nothing.
 *
 * **The negative case carries its own positive control, deliberately.** "No Prone" is a hollow
 * negative on its own — it would pass just as happily if the attack never resolved, the token click
 * missed, or the clause site was never reached at all. So the untick test waits on **Lock On being
 * consumed** before asserting Prone's absence. Lock On's consume-on-hit is an INDEPENDENT,
 * always-on mechanism (`resolve/weaponConsume.ts`, strictly before the on-hit trigger bus), so it fires on this
 * attack whether or not the rider was accepted — which makes it the exact witness that establishes
 * the window: the attack really landed, on the real target, and execution really did reach the
 * point where the rider would have applied. Only then is "and Prone is absent" a claim about the
 * opt-in gate rather than about nothing. The entry's own entry test pins the same pairing at the engine
 * tier.
 *
 * Assertions read the **authoritative server state** (`stack.world.resolveEncounter`), not feed
 * text — the statuses and the resource ledger are the real outcome; a COMMS card is a rendering of
 * it. Combat resolves with scripted dice (a guaranteed to-hit under the crit threshold), never a
 * real-dice hit/miss assertion.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, resourceCapKey, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor, exportSidecar, parseOverlayEntry, scriptedDiceSource, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { firePanel, gotoStage, loginAsGm, menuAction, openCommandMenu, targetingBanner } from "./steps";

const chrome = resolveChrome();

const DEFAULT_ON_ENC = "optin-default-on";
const UNTICKED_ENC = "optin-unticked";
const MECH_NAME = "Stormcaller";
const SB_ID = "t_stormbringer:1";
/**
 * The clause's `consumeResourceOnApply` key — the 1/round cap, spent ONLY when the rider actually
 * applies. Capped-resource counters are namespaced under `consume_cap:` before landing in
 * `current.resources` (`packages/domain/src/encounter/types.ts`'s `resourceCapKey` /
 * `RESOURCE_CAP_PREFIX`, so an unbounded number of capped clauses can coexist on one combatant and
 * still be swept by one `startsWith` scan on reset) — the write (`resolve/attack.ts`'s
 * `resource_delta` step) and every gate check agree on this, so reading the bare raw key here would
 * always read `undefined`/0 even when the spend genuinely landed.
 */
const CAP_KEY = resourceCapKey(SB_ID);

/** Load the REAL `t_stormbringer:1` entry (never a hand-rolled mirror) and validate it through the same schema gate the entry's own entry test and the backend projection test use. */
function loadStormbringer(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_stormbringer-1.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`${SB_ID} entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** The world-level fixture sidecar carrying the real Stormbringer entry — test-only injection, never a `packs/core-rulebook` edit. */
const SB_SIDECAR_FILES = exportSidecar([loadStormbringer()], { id: "test-stormbringer-optin-e2e", enriches: "core-rulebook" });

/** The clause is `weaponType: "Launcher"`-gated, so the frozen weapon must carry `type: "Launcher"` (mirrors the entry's own entry test `LAUNCHER_WEAPON`). */
const LAUNCHER: WeaponProfile = {
  id: "mw_launcher_e2e",
  name: "Plain Launcher",
  type: "Launcher",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  range: [{ kind: "range", val: 15 }],
  ap: false,
  overkill: false,
  reliable: 0,
} as WeaponProfile;

/** A literal (non-`deployMech`) Stormbringer-carrying mech with one frozen Launcher. */
function attacker(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: MECH_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [LAUNCHER],
      pilotEffectIds: [SB_ID],
      // A literal fixture (not `deployMech`) needs the action bar's frozen composite list stamped
      // explicitly, or Skirmish never renders.
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * The target, carrying **Lock On** — the clause's `condition` reads `has_status(target, "Lock On")`,
 * so without it the rider never qualifies and BOTH tests would pass vacuously.
 *
 * NPC-kind is deliberate, not incidental: Brace (the defender's reactive-defense offer) is gated
 * `target.kind === "mech"` (`reactionRegistry.ts`), so an NPC target sidesteps the unrelated
 * defender-side round-trip by construction rather than by pre-declining it. Zero evasion so the
 * scripted d20 always hits.
 */
function target(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "npc",
    name: "Target Drone",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } as const }],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter: the Stormbringer mech at (4,4), the Locked-On NPC target adjacent at (5,4), attacker pre-ACTIVATED (so the flow never needs an extra ACTIVATE TURN click). */
function seededEncounter(id: string, title: string): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("atk", 4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("tgt", 5, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** The generic resolution PROMPT window (`PromptModal`), located the same way `ammo-preselect.e2e.ts` / `brace-reaction.e2e.ts` do. */
function promptModal(page: Awaited<ReturnType<Stack["newPage"]>>) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

describe.skipIf(chrome === null)("COMBAT.app pre-target opt-in rider checkbox (optional-effect-prompts Phase 2)", () => {
  let stack: Stack;

  // Authoritative-state readers. Declared in here (rather than at module scope taking `stack` as a
  // parameter) to stay under the repo's `max-params-3` gate — they close over the `stack` the
  // `beforeAll` assigns, and are only ever called from inside a test.
  const hasStatus = (enc: string, who: string, name: string): boolean =>
    (stack.world.resolveEncounter(enc).state.combatants[who]?.statuses ?? []).some((s) => s.name === name);

  const capSpent = (enc: string): number =>
    stack.world.resolveEncounter(enc).state.combatants["atk"]?.current.resources?.[CAP_KEY] ?? 0;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // First value = the to-hit d20. **Not just `attackBonus 2 + evasion 0`** — the target carries
      // Lock On, which contributes +1 accuracy (`accuracyContributions`), and any net accuracy draws
      // its own d6 (the second value below). So `total = d20 + bonus(2) + accuracyDie(3)`. d20=10 ⇒
      // total 15, a comfortable hit (this engine crits on `total >= 20`, not just a natural 20 — a
      // crit draws MORE dice than a hit and would change the budget below). The remaining values
      // cover the damage draw plus inert spares.
      //
      // **The count here is empirically derived, not guessed.** Running a real `resolve()` against
      // these exact fixtures (with `SEED_OVERLAY` merged in — Lock On's consume-on-hit is otherwise
      // absent and the measurement is wrong) needs a minimum of 3 draws at d20=10: the d20, the
      // Lock On accuracy d6, and the 1d6 damage die. `scriptedDiceSource` throws "exhausted after N
      // draw(s)" below that. The two spare values are inert padding — under-scripting throws,
      // over-scripting is never read. If you change the weapon, the target, or the accuracy,
      // re-derive this rather than assuming.
      diceFor: () => scriptedDiceSource([10, 3, 4, 5, 6]),
      encounters: {
        [DEFAULT_ON_ENC]: { snapshot: { state: seededEncounter(DEFAULT_ON_ENC, "OptIn Default On") } },
        [UNTICKED_ENC]: { snapshot: { state: seededEncounter(UNTICKED_ENC, "OptIn Unticked") } },
      },
      sidecars: [{ name: "test-stormbringer-optin-e2e", files: SB_SIDECAR_FILES }],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface as the GM and arm the pre-activated mech's Skirmish from its command
   * menu: the one frozen Launcher arms with the row (targeting mode), and the fire card carries the
   * armed shot's controls (the opt-in rider checkbox, the chooser's own markup). No sheet window is
   * opened (it would cover the board beside the menu); the wide viewport keeps the centred board clear of the docked menu.
   */
  async function openArmedSkirmish(encounterId: string, boardTitle: string) {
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
    const menu = await openCommandMenu(page, "atk");
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("YOUR TURN");

    // Arm the one frozen weapon: the Skirmish row's weapon arms at once.
    await menuAction(page, "atk", ["Attack", "Skirmish", LAUNCHER.name]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    expect(await panel.locator(".tcm-row.is-selected").count()).toBe(1);

    return { page, panel, cellCenter };
  }

  test("the rider checkbox is visible pre-target and PRE-TICKED from the authored default; firing untouched applies Prone and spends the 1/round cap", async () => {
    const { page, panel, cellCenter } = await openArmedSkirmish(DEFAULT_ON_ENC, "OptIn Default On");

    // PRE-TARGET: the rider group is already up, before any board click — enumerated off the armed
    // weapon by the server projection (`optInRiders`, `weaponInstanceKey`-keyed on both ends).
    const riders = panel.locator(".skirmish-hud-optin");
    await riders.waitFor({ timeout: 8000 });
    const box = riders.locator('input[type="checkbox"]').first();
    await box.waitFor({ timeout: 5000 });

    // THE LOAD-BEARING ASSERTION: it starts TICKED, off the clause's authored `optInDefault: true`
    // — not off any client-side guess, and not off a remembered previous shot (there is none).
    expect(await box.isChecked()).toBe(true);

    // Fire WITHOUT touching the checkbox. This is the case that catches a lying UI: the box says
    // "this will happen", so `"true"` must actually reach the wire, or the fail-closed engine
    // declines and Prone silently never lands.
    const t = cellCenter(5, 4);
    await page.mouse.click(t.x, t.y);

    // The always-on Lock On "consume?" choice (`resolve/weaponConsume.ts`) fires on ANY hit against a
    // Locked-On target — independent of, and unrelated to, the opt-in rider under test. In
    // interactive mode (what the backend always runs) an unanswered choice halts resolution as a
    // live PromptModal; it renders on the ATTACKER's own page (`who: "atk"`), which is the GM here
    // since the GM drives "atk" — same-actor prompts are never suppressed for the GM. Answer it
    // before waiting on anything downstream, or both tests stall at their `waitFor` below.
    await promptModal(page).getByRole("button", { name: "Consume Lock On" }).click();

    // Lock On's consume is independent + always-on, so it is the witness that the attack really
    // landed on the real target and execution reached the rider's own site.
    await waitFor(() => !hasStatus(DEFAULT_ON_ENC, "tgt", "Lock On"), "Lock On consumed on the hit", { timeoutMs: 15000 });

    // The rider applied.
    await waitFor(() => hasStatus(DEFAULT_ON_ENC, "tgt", "Prone"), "Prone applied by the accepted rider", { timeoutMs: 10000 });
    // …and, because it applied, the 1/round cap was spent (the gate sits ABOVE the cap check).
    expect(capSpent(DEFAULT_ON_ENC)).toBe(1);

    await page.close();
  }, 45000);

  test("unticking the rider before firing: Prone does NOT land and the 1/round cap is NOT spent (declining costs nothing)", async () => {
    const { page, panel, cellCenter } = await openArmedSkirmish(UNTICKED_ENC, "OptIn Unticked");

    const riders = panel.locator(".skirmish-hud-optin");
    await riders.waitFor({ timeout: 8000 });
    const box = riders.locator('input[type="checkbox"]').first();
    await box.waitFor({ timeout: 5000 });
    expect(await box.isChecked()).toBe(true); // starts ticked, same authored default

    // Untick it — the deliberate per-shot deviation.
    await box.uncheck();
    expect(await box.isChecked()).toBe(false);

    const t = cellCenter(5, 4);
    await page.mouse.click(t.x, t.y);

    // Same always-on Lock On "consume?" choice as the other test — it fires on this hit regardless
    // of the (declined) rider, and must be answered or resolution never completes.
    await promptModal(page).getByRole("button", { name: "Consume Lock On" }).click();

    // ESTABLISH THE WINDOW before asserting any absence. Lock On consumes on ANY hit, independent of
    // the rider, so this proves the attack resolved against the real target and reached the point
    // where an accepted rider would have applied. Without this wait, "no Prone" would also be true
    // one millisecond after the click, before anything had happened at all — a hollow negative that
    // could never fail.
    await waitFor(() => !hasStatus(UNTICKED_ENC, "tgt", "Lock On"), "Lock On consumed on the hit (the window for the absence claim)", { timeoutMs: 15000 });

    // Inside that window, both halves: no Prone, and no cap spend.
    expect(hasStatus(UNTICKED_ENC, "tgt", "Prone")).toBe(false);
    expect(capSpent(UNTICKED_ENC)).toBe(0);

    await page.close();
  }, 45000);
});
