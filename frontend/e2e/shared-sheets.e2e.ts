/**
 * Flow — **SQUAD: a player reads another player's pilot sheet.** The browser-tier proof of the
 * ONE claim only two real clients can express: "Alice sees Bob's sheet, live, without touching what
 * Alice herself drives into combat." A single-client test structurally cannot prove this — it would
 * read its own roster state and prove nothing about the cross-actor seam.
 *
 * **What this flow does NOT prove, and why that's fine.** Step 5 below asserts NO EDIT affordance
 * renders inside the SQUAD page subtree. That is a **render-tier** claim: no writer is even mounted
 * for a viewed pilot (the sheets get `edit={null}`: no `dispatch`). It is NOT the enforcement proof — a
 * browser assertion that a button is absent says nothing about whether a *forged* command against
 * another player's pilot would be refused. That is a **command-boundary** claim, proven over a real
 * websocket by `backend/src/ownershipGate.integration.test.ts` (Alice's forged edit of Bob's pilot
 * is denied, Bob's state unchanged) and, at the pure-predicate altitude, in
 * `packages/domain/src/permissions.test.ts`. Three tiers, three separate proofs; this flow owns one.
 *
 * Setup: two real player slots (the harness default `pilot-1` "Pilot One" = Alice, plus a second
 * slot `pilot-2` "Pilot Two" = Bob, wired via `extraSlots`) sharing one seeded roster — Alice's
 * `ALICE-ONE` (level 1) and Bob's `RAVEN-BOB` (level 3, a deliberately distinguishing stat so a
 * value read off Alice's SQUAD view can only have come from Bob's real pilot, not a coincidence).
 * Two live `stack.newPage()` clients drive it.
 *
 * **Alice reads Bob's MECH loadout, not just his pilot license.** Bob's seeded roster gets a real
 * mech — an Everest frame, an equipped Assault Rifle, a Custom Paint Job system — built through the
 * same `RosterHistory.applyCommand` discipline as the rest of the fixture
 * (`select_frame`/`equip_weapon`/`equip_system`, real compendium ids). Step 2 opens BOB's own
 * MECH page (its EDIT mode) first and proves the editor's write affordances are
 * real on THIS fixture — the same hollow-negative discipline the pilot editor gets. Step 4 then
 * reads Bob's active mech in the right-hand column of Alice's already-open SQUAD view and cross-checks the rendered
 * frame/weapon/system against `serverRoster(stack.world)`, never Alice's own local state. Step 5's
 * absence check is widened to the mech affordances, scoped to the SQUAD page, while Bob's mech
 * sheet is the thing actually open in it.
 *
 * **Notes are editable in VIEW, and shown read-only to another player.** Both
 * `PilotBuildSheet` and `MechBuildSheet` carry a NOTES section gated behind a required
 * `onCommitNotes` prop: non-null renders a writable `textarea`, null renders the value (if any)
 * read-only via `UserText`. The owner's own PILOT.app VIEW and MECH.app VIEW wire a real callback;
 * SQUAD wires `null` at both call sites (`SquadApp.tsx`). Notes are classified "shown" — another
 * player CAN read them, just not write them — so this proves two separate claims on the SAME
 * fixture: Bob's seeded `BOB_PILOT_NOTES`/`BOB_MECH_NOTES` reach Alice's read of his sheet (steps
 * 3b/4b), and no writer for notes mounts there (step 5's widened absence block). Alice's own
 * PILOT.app VIEW additionally proves the round-trip through the authoritative server (step 1c) —
 * the one thing the seed alone can't demonstrate, since Bob's notes arrive pre-seeded rather than
 * typed live.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyRoster, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { ExtraSlot, Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster, waitFor, PLAYER_SLOT } from "./harness";
import { loginAsPlayer, openApp, stripApp } from "./steps";

/**
 * One rail page by its header title. Scoped to the page frame, not the persistent `.shell-panel`:
 * during a page swap the outgoing page lingers in the same panel for its exit frame, so a
 * panel-scoped locator can resolve inside both pages.
 */
function railFrame(page: Page, title: string): Locator {
  return page.locator(".shell-panel-frame").filter({ has: page.locator(".shell-panel-file", { hasText: title }) });
}


const chrome = resolveChrome();

const BOB_SLOT = "pilot-2";
const BOB_SLOT_NAME = "Pilot Two";
const ALICE_PILOT = "sheet-pilot-alice";
const BOB_PILOT = "sheet-pilot-bob";
const ALICE_CALLSIGN = "ALICE-ONE";
const BOB_CALLSIGN = "RAVEN-BOB";
const BOB_LEVEL = 3; // deliberately ≠ Alice's (0, create_pilot's default) — a distinguishing stat.

// Bob's mech — real compendium ids lifted from `packages/domain/src/reducer.test.ts`'s own Everest
// fixtures, not guessed: all three are GMS/license-free, so seeding them onto BOB_PILOT needs no
// extra `set_license_rank` commands.
const BOB_MECH = "sheet-mech-bob";
const BOB_LOADOUT = "sheet-loadout-bob";
const BOB_MECH_NAME = "Bob's Everest";
const EVEREST_FRAME = "mf_standard_pattern_i_everest";
const BOB_WEAPON_ID = "mw_assault_rifle"; // size Main — mounts into Everest's mount 0 / slot 0.
const BOB_WEAPON_NAME = "Assault Rifle"; // compendium `.name` for BOB_WEAPON_ID — read off loadCoreCompendium(), not guessed.
const BOB_SYSTEM_ID = "ms_custom_paint_job"; // GMS, license-free, sp 1.
const BOB_SYSTEM_NAME = "Custom Paint Job"; // compendium `.name` for BOB_SYSTEM_ID — read off loadCoreCompendium(), not guessed.

// Distinctive text that could not appear on screen by coincidence, so a match on Alice's SQUAD read
// of Bob is attributable to the real "shown" disclosure path, not to a stray substring. Bob's two
// are SEEDED (below); Alice's is typed live through
// her own PILOT.app VIEW textarea (step 1c) to prove the round-trip through the authoritative
// server — it never needs to be distinctive since it's checked against `serverRoster`, never
// screen text.
const ALICE_PILOT_NOTES = "Reminder to self: refill coolant before the next sortie.";
const BOB_PILOT_NOTES = "Do not trust the Union rep — ask Kess about the Karrakin contract.";
const BOB_MECH_NOTES = "Venting takes a full turn — call it BEFORE popping the reactor.";

const EXTRA_SLOTS: ExtraSlot[] = [{ id: BOB_SLOT, name: BOB_SLOT_NAME, role: "player", token: "tok-p2-e2e" }];

/** Two owned pilots, one per slot, built through the real `applyRoster` reducer (`seed.ts`'s
 *  discipline: structurally identical to what the app itself would create). Bob additionally gets
 *  a real mech loadout — a frame, a mounted weapon, an installed system — so there is something for
 *  Alice's SQUAD view to actually read, plus seeded pilot and mech NOTES. Every mech/notes command is
 *  `unwrap`ped: a wrong mount/slot index or a license-gated id would otherwise silently leave
 *  BOB_PILOT half-built, and the browser flow would fail as an opaque selector timeout instead of a
 *  clear seed-time error. */
function seededRoster(): RosterState {
  const compendium = loadCoreCompendium();
  const history = new RosterHistory(emptyRoster(), compendium);
  history.applyCommand(
    { type: "create_pilot", actorId: PLAYER_SLOT, pilotId: ALICE_PILOT, callsign: ALICE_CALLSIGN, name: "Alice Operator", owner: PLAYER_SLOT },
    PLAYER_SLOT,
  );
  history.applyCommand(
    { type: "create_pilot", actorId: BOB_SLOT, pilotId: BOB_PILOT, callsign: BOB_CALLSIGN, name: "Bob Operator", owner: BOB_SLOT },
    BOB_SLOT,
  );
  history.applyCommand({ type: "set_level", actorId: BOB_SLOT, pilotId: BOB_PILOT, level: BOB_LEVEL }, BOB_SLOT);
  unwrap(history.applyCommand(
    { type: "create_mech", actorId: BOB_SLOT, pilotId: BOB_PILOT, mechId: BOB_MECH, loadoutId: BOB_LOADOUT, name: BOB_MECH_NAME },
    BOB_SLOT,
  ));
  unwrap(history.applyCommand(
    { type: "select_frame", actorId: BOB_SLOT, pilotId: BOB_PILOT, mechId: BOB_MECH, frameId: EVEREST_FRAME },
    BOB_SLOT,
  ));
  unwrap(history.applyCommand(
    {
      type: "equip_weapon", actorId: BOB_SLOT, pilotId: BOB_PILOT, mechId: BOB_MECH, loadoutId: BOB_LOADOUT,
      mountIdx: 0, slotIdx: 0, weaponId: BOB_WEAPON_ID,
    },
    BOB_SLOT,
  ));
  unwrap(history.applyCommand(
    { type: "equip_system", actorId: BOB_SLOT, pilotId: BOB_PILOT, mechId: BOB_MECH, loadoutId: BOB_LOADOUT, systemId: BOB_SYSTEM_ID },
    BOB_SLOT,
  ));
  unwrap(history.applyCommand(
    { type: "set_pilot_text", actorId: BOB_SLOT, pilotId: BOB_PILOT, field: "notes", value: BOB_PILOT_NOTES },
    BOB_SLOT,
  ));
  unwrap(history.applyCommand(
    { type: "set_mech_notes", actorId: BOB_SLOT, pilotId: BOB_PILOT, mechId: BOB_MECH, notes: BOB_MECH_NOTES },
    BOB_SLOT,
  ));
  return history.state;
}

/** The HASE Hull cell's numeric value, read off a PILOT sheet (`PilotBuildSheet`) subtree. */
async function hullValue(scope: Locator): Promise<string> {
  const cell = scope.locator(".unit-sheet-build.is-pilot .unit-sheet-stats.is-hase .unit-sheet-stat", { hasText: "HULL" }).first();
  return (await cell.locator(".unit-sheet-stat-value").innerText()).trim();
}

describe.skipIf(chrome === null)("SQUAD — a player reads another player's pilot sheet (shared-character-sheets)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seededRoster(), { extraSlots: EXTRA_SLOTS });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("Alice reads Bob's live sheet, structurally read-only, with no retarget of her own pilot", async () => {
    const alice = await stack.newPage();
    const bob = await stack.newPage();

    await loginAsPlayer(alice, stack.frontendUrl, "Pilot One");
    await alice.getByRole("button", { name: `Select pilot ${ALICE_CALLSIGN}` }).click();
    await loginAsPlayer(bob, stack.frontendUrl, BOB_SLOT_NAME);
    await bob.getByRole("button", { name: `Select pilot ${BOB_CALLSIGN}` }).click();

    // ---- 1. POSITIVE WITNESS — establish the EDIT selector finds a real control on THIS
    // fixture, on Alice's OWN pilot, before claiming its absence means anything elsewhere
    // (the hollow-negative rule: an absence assertion with nothing establishing the
    // selector is real just passes because the selector never matched anything, anywhere).
    await openApp(alice, "PILOT");
    const alicePilotWin = railFrame(alice, "PILOT —");
    await alicePilotWin.waitFor({ timeout: 15000 });
    // The sheet's EDIT switch (`sheetEdit.tsx`), mounted because the PILOT page passes `edit`.
    expect(await alicePilotWin.getByRole("button", { name: "EDIT", exact: true }).count()).toBe(1);

    // Second positive witness, for a SEPARATE selector step 3 also claims absent: the HASE
    // stepper controls a mounted WRITER (EDIT on the sheet, `PilotSheetEdit.tsx`) actually renders —
    // not the EDIT switch above, but `brutalistRows.tsx`'s `aria-label={`increment ${label}`}`.
    // Turn EDIT on for Alice's OWN pilot, confirm the stepper is real on this fixture, then press
    // DONE — out of EDIT the sheet is read-only EXCEPT the notes control proved next (no
    // dispatch fires from THIS block — it only reads `count()`/`waitFor`, never clicks the stepper).
    await alicePilotWin.getByRole("button", { name: "EDIT", exact: true }).click();
    await alicePilotWin.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 10000 });
    await alicePilotWin.getByRole("button", { name: "DONE", exact: true }).click();
    await alicePilotWin.getByRole("button", { name: "increment Hull" }).waitFor({ state: "detached", timeout: 10000 });

    // ---- 1b. POSITIVE WITNESS — the pilot NOTES textarea, the one writable control on the
    // otherwise read-only VIEW sheet, is real on Alice's
    // OWN pilot, in VIEW — before step 5 (below) claims its absence on Bob's sheet means
    // anything. This doubles as the browser-tier proof of the headline claim itself: "editable
    // in VIEW — the only thing you can edit in view mode."
    const alicePilotNotesBox = alicePilotWin.locator('textarea[aria-label="Pilot notes"]');
    expect(await alicePilotNotesBox.count()).toBe(1);

    // ---- 1c. ROUND-TRIP — Alice types into that VIEW textarea. THE
    // RACE: `useDraftText` commits on blur OR a 500ms idle debounce, whichever fires first — a
    // bare read right after `fill()` reads before the command is even emitted, let alone
    // round-tripped. Blur explicitly, then `waitFor` the AUTHORITATIVE server roster, never a
    // sleep, never a bare read.
    await alicePilotNotesBox.fill(ALICE_PILOT_NOTES);
    await alicePilotNotesBox.blur();
    await waitFor(
      async () => serverRoster(stack.world).pilots[ALICE_PILOT]!.notes === ALICE_PILOT_NOTES,
      "Alice's VIEW-typed pilot notes to round-trip through the authoritative server",
      { timeoutMs: 15000 },
    );

    // ---- 2. POSITIVE WITNESS (task 2.4) — before claiming any mech write affordance is absent
    // from Alice's SQUAD view, open BOB's OWN MECH.app and confirm the seeded loadout's controls
    // are genuinely real on this fixture — the same hollow-negative discipline as step 1, applied
    // to the MECH sheet's EDIT controls instead of the PILOT sheet's. It is Bob's only mech, so `resolveActiveMechId`
    // falls back to it and the MECH page opens on it. This fixture equips ONE weapon into ONE mount
    // and installs ONE system, with no mod attached — so only `unequip <weapon>`, `uninstall
    // <system>`, `Add system`, `Mech name`, and `Upload mech portrait image` are asserted present;
    // `detach mod` is deliberately NOT claimed here, because this fixture never produces one.
    await openApp(bob, "MECH");
    const bobMechWin = railFrame(bob, "MECH —");
    await bobMechWin.waitFor({ timeout: 15000 });
    // The MECH page opens on the sheet; its EDIT turns the edit controls on in place.
    await bobMechWin.locator(".unit-sheet-build.is-mech").getByRole("button", { name: "EDIT", exact: true }).click();
    await bobMechWin.getByRole("button", { name: "Add system", exact: true }).waitFor({ timeout: 15000 });
    expect(await bobMechWin.getByRole("button", { name: `unequip ${BOB_WEAPON_NAME}`, exact: true }).count()).toBe(1);
    expect(await bobMechWin.getByRole("button", { name: `uninstall ${BOB_SYSTEM_NAME}`, exact: true }).count()).toBe(1);
    expect(await bobMechWin.getByRole("button", { name: "Add system", exact: true }).count()).toBe(1);
    expect(await bobMechWin.getByLabel("Mech name", { exact: true }).count()).toBe(1);
    expect(await bobMechWin.locator('input[aria-label="Upload mech portrait image"]').count()).toBe(1);

    // ---- 2b. POSITIVE WITNESS — the mech NOTES textarea is real on
    // Bob's OWN mech, on the MECH page's sheet. The assertions just above are the EDIT-side write
    // affordances, so press DONE now to return the same `MechBuildSheet` to read-only, the
    // component SQUAD mounts with `edit={null}` later (step 5). Nothing after this point re-enters `bobMechWin`, so
    // leaving it on VIEW doesn't strand a later step. The fixture SEEDS this value rather than
    // typing it live (unlike Alice's pilot notes above), so also check the rendered content is
    // the seeded BOB_MECH_NOTES — cheap extra confidence the textarea isn't just present but
    // actually hydrated from the real mech.
    await bobMechWin.getByRole("button", { name: "DONE", exact: true }).click();
    await bobMechWin.locator(".unit-sheet-editbar").waitFor({ state: "detached", timeout: 10000 });
    const bobMechNotesBox = bobMechWin.locator('textarea[aria-label="Mech notes"]');
    await bobMechNotesBox.waitFor({ timeout: 10000 });
    expect(await bobMechNotesBox.count()).toBe(1);
    expect(await bobMechNotesBox.inputValue()).toBe(BOB_MECH_NOTES);

    // ---- 3. CROSS-CLIENT VALUE MATCH — Alice opens SQUAD and selects Bob's pilot; the
    // rendered license shows BOB's callsign and BOB's level (the distinguishing stat), cross-
    // checked against the SECOND source `serverRoster(stack.world)` — never Alice's own local
    // state, which is what makes this a claim about the cross-actor seam and not a tautology.
    await openApp(alice, "SQUAD");
    const aliceSquad = railFrame(alice, "SQUAD —");
    await aliceSquad.waitFor({ timeout: 15000 });
    // The board: a card per lancer. Opening Bob's selects his tab.
    await aliceSquad.locator(".squad-card", { hasText: BOB_CALLSIGN }).click();
    await aliceSquad.locator('[role="tab"][aria-selected="true"]', { hasText: BOB_CALLSIGN }).waitFor({ timeout: 15000 });
    const bobLicense = aliceSquad.locator(".squad-col--pilot .unit-sheet-build.is-pilot");
    await bobLicense.waitFor({ timeout: 15000 });
    // Read the whole rendered license once and pull both facts out of the SAME snapshot —
    // avoids Playwright strict-mode ambiguity from matching text against nested wrapper divs.
    const licenseText = await bobLicense.innerText();
    expect(licenseText).toContain(BOB_CALLSIGN);
    const stampMatch = (await bobLicense.locator(".unit-sheet-level").innerText()).match(/LL (\d+)/);
    if (stampMatch === null) throw new Error("SQUAD view: no LL badge found on Bob's rendered sheet");
    const shownLevel = Number(stampMatch[1]);
    const serverBob = serverRoster(stack.world).pilots[BOB_PILOT]!;
    expect(serverBob.callsign).toBe(BOB_CALLSIGN);
    expect(serverBob.level).toBe(BOB_LEVEL);
    expect(shownLevel).toBe(serverBob.level);

    // ---- 3b. "SHOWN" DISCLOSURE — Bob's
    // PILOT notes reach Alice's read-only SQUAD view of him, cross-checked against the SECOND
    // source `serverRoster` — never Alice's own local state, the same non-tautology discipline
    // as the callsign/level checks just above. `BOB_PILOT_NOTES` is distinctive enough that a
    // match can only have come from the real seeded value, not a coincidence.
    expect(serverBob.notes).toBe(BOB_PILOT_NOTES);
    expect(licenseText).toContain(BOB_PILOT_NOTES);

    // ---- 4. CROSS-CLIENT VALUE MATCH (task 2.4) — Bob's active mech fills the right-hand column
    // beside his pilot sheet (still open from step 3). Cross-check the rendered `MechBuildSheet`
    // against the SECOND source `serverRoster(stack.world)` — never Bob's page, never Alice's own
    // local state — the same non-tautology discipline as step 3. Bob has one mech, so no switcher.
    const bobMechSheet = aliceSquad.locator(".squad-col--mech .unit-sheet-build.is-mech");
    await bobMechSheet.waitFor({ timeout: 15000 });
    expect(await bobMechSheet.locator(".unit-sheet-name").textContent()).toBe(BOB_MECH_NAME);
    expect(await aliceSquad.locator(".squad-mech-chip").count()).toBe(0);
    const serverMech = serverRoster(stack.world).pilots[BOB_PILOT]!.mechs[0]!;
    expect(serverMech.frameId).toBe(EVEREST_FRAME);
    expect(serverMech.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(BOB_WEAPON_ID);
    expect(serverMech.loadouts[0]!.systems).toContain(BOB_SYSTEM_ID);
    // Compare CASE-INSENSITIVELY. The rendered casing is a CSS presentation choice, not data:
    // the kind line and some row labels are uppercased by CSS while others render in their source
    // case. `innerText` reflects text-transform, so an exact-case check
    // reads a styling decision as a data mismatch. The claim under test is that BOB's frame /
    // weapon / system reach ALICE's screen, and that claim is casing-agnostic.
    const mechSheetText = (await bobMechSheet.innerText()).toUpperCase();
    expect(mechSheetText).toContain("EVEREST");
    expect(mechSheetText).toContain(BOB_WEAPON_NAME.toUpperCase());
    expect(mechSheetText).toContain(BOB_SYSTEM_NAME.toUpperCase());

    // ---- 4b. "SHOWN" DISCLOSURE, mech half — same claim as 3b, Bob's
    // MECH notes. Reuses the already-uppercased `mechSheetText` snapshot above (the
    // frame/weapon/system checks explain why it's uppercased).
    expect(serverMech.notes).toBe(BOB_MECH_NOTES);
    expect(mechSheetText).toContain(BOB_MECH_NOTES.toUpperCase());

    // ---- 5. ABSENCE, SCOPED TO THE SQUAD PAGE — no EDIT affordance anywhere in the SQUAD
    // subtree. Scoped to the page, not the whole screen: the rail shows one page at a time
    // today, but a screen-wide check would false-red the moment any other surface carried the
    // EDIT tab step 1 proved is real.
    expect(await aliceSquad.getByRole("button", { name: "EDIT", exact: true }).count()).toBe(0);
    expect(await aliceSquad.getByRole("button", { name: /edit/i }).count()).toBe(0);

    // These two checks alone only prove no EDIT switch is bolted onto SQUAD —
    // the actual writer (EDIT on the sheet) renders controls named EDIT and EDITING, but a writer
    // mounted by mistake without its switch would render none.
    // So they'd stay green even if a whole writer got mounted here by mistake. Assert the
    // absence of the affordance a MOUNTED WRITER actually produces instead: the HASE stepper
    // buttons (`brutalistRows.tsx:38`, `aria-label={`increment ${label}`}` /
    // `decrement ${label}`). This negative isn't hollow — the `increment Hull` selector is
    // witnessed real on THIS fixture twice: step 1 (above) proves it renders in Alice's own
    // PILOT.app EDIT view, and step 6 (below) has Bob click the byte-identical selector on his
    // own page — so the absence here is attributable to SQUAD genuinely mounting no writer,
    // not to the selector never matching anything anywhere.
    expect(await aliceSquad.getByRole("button", { name: /^(increment|decrement) /i }).count()).toBe(0);
    expect(await aliceSquad.getByRole("button", { name: "increment Hull" }).count()).toBe(0);

    // Mech write-affordance absence (task 2.4) — Bob's mech sheet is the thing actually open in
    // this window right now (step 4, above). Every one of these selectors is witnessed real on
    // THIS fixture in step 2, on Bob's own MECH.app — so, same as the HASE stepper above, their
    // absence here is attributable to `MechBuildSheet` genuinely mounting no writer, not to a
    // selector that never matched anything anywhere. `detach mod` is deliberately excluded: this
    // fixture attaches no mod, so step 2 never witnessed that one as real, and asserting its
    // absence here would be exactly the hollow negative this discipline exists to avoid. As with
    // the checks above, this is a RENDER-tier claim only — it says no writer is MOUNTED for a
    // viewed pilot's mech, nothing about whether a *forged* command targeting Bob's mech would be
    // refused. That's a command-boundary claim, proven over a real websocket by
    // `backend/src/ownershipGate.integration.test.ts` — a different tier from this one.
    expect(await aliceSquad.getByRole("button", { name: `unequip ${BOB_WEAPON_NAME}`, exact: true }).count()).toBe(0);
    expect(await aliceSquad.getByRole("button", { name: `uninstall ${BOB_SYSTEM_NAME}`, exact: true }).count()).toBe(0);
    expect(await aliceSquad.getByRole("button", { name: "Add system", exact: true }).count()).toBe(0);
    expect(await aliceSquad.getByLabel("Mech name", { exact: true }).count()).toBe(0);
    expect(await aliceSquad.locator('input[aria-label="Upload mech portrait image"]').count()).toBe(0);

    // Notes write-affordance absence — still scoped to `aliceSquad`.
    // Non-hollow: the pilot notes textarea is witnessed real on THIS fixture at step 1b (Alice's
    // own PILOT.app VIEW) and the mech notes textarea at step 2b (Bob's own MECH.app VIEW) — and
    // step 3b/4b just proved the very TEXT those controls hold reaches this exact window,
    // read-only. So this absence is attributable to SQUAD genuinely mounting
    // `onCommitNotes={null}` at both call sites (`SquadApp.tsx`), not to a selector that never
    // matched anything anywhere, and not to notes being hidden rather than merely read-only.
    expect(await aliceSquad.locator('textarea[aria-label="Pilot notes"]').count()).toBe(0);
    expect(await aliceSquad.locator('textarea[aria-label="Mech notes"]').count()).toBe(0);

    // ---- 6. LIVE UPDATE (settle-race-correct) — Bob edits a value on HIS OWN page; Alice's
    // already-open SQUAD view (still showing Bob's license from step 3) must pick it up off
    // the live, unprojected roster room — the shell's roster room is live, not a
    // snapshot. Poll for it (`waitFor`); never a bare read right after the click, never a sleep.
    expect(await hullValue(aliceSquad)).toBe("0");
    await openApp(bob, "PILOT");
    // Scope the EDIT click to Bob's PILOT page, never the screen (the same scoping rule the
    // absence assertions above follow).
    const bobPilotWin = railFrame(bob, "PILOT —");
    await bobPilotWin.waitFor({ timeout: 15000 });
    await bobPilotWin.getByRole("button", { name: "EDIT", exact: true }).click();
    await bobPilotWin.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 15000 });
    await bobPilotWin.getByRole("button", { name: "increment Hull" }).click();
    await waitFor(
      async () => serverRoster(stack.world).pilots[BOB_PILOT]!.mechSkills.hull === 1,
      "Bob's Hull increment to land on the server roster",
      { timeoutMs: 15000 },
    );
    await waitFor(
      async () => (await hullValue(aliceSquad)) === "1",
      "Alice's already-open SQUAD view of Bob to show his live Hull increment",
      { timeoutMs: 15000 },
    );

    // ---- 7. THE RETARGET TRAP — after viewing Bob, Alice is still in HER OWN shell, driving HER
    // OWN pilot. If SQUAD had (wrongly) routed the view through `session.selectPilot`, it
    // would resolve to `null` (Bob isn't in Alice's owned pilots) and bounce her to the picker
    // — the shell would vanish, replaced by PilotPicker's "SELECT PILOT" heading. Neither
    // happened, and her PILOT page still names HER callsign.
    await stripApp(alice, "PILOT").waitFor({ state: "visible", timeout: 5000 });
    expect(await alice.getByRole("heading", { name: "SELECT PILOT" }).count()).toBe(0);
    await openApp(alice, "PILOT");
    await railFrame(alice, `PILOT — ${ALICE_CALLSIGN.toUpperCase()}`).waitFor({ timeout: 5000 });

    await Promise.all([alice.close(), bob.close()]);
  }, 60000);
});
