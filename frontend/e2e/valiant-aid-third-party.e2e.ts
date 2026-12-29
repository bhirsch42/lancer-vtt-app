/**
 * Flow — **Valiant Aid, the browser tier.** Proves the two-hop claim the CLI proof
 * (`cli/proofs/valiant-aid.test.ts`) cannot: a real GM, at a real browser, marks a target through the
 * shipped `StatusEditor` source picker, and the resulting third-party reaction offer reaches a
 * SEPARATE client's screen mid-someone-ELSE's attack — answering it there resolves the halted
 * resolution back on the attacker's own screen. Valiant Aid is the subject because a status-carried
 * mark needs no bar-row or deploy dependency, so the browser proof carries none either.
 *
 * **The mark MUST be driven through the real GM affordance, never seeded server-side.** A
 * two-client e2e that seeds the mark via `world.applyEncounter(...)` would go green while a real
 * GM still cannot produce one. So the GM here is a real Chrome page: it flips to EDIT (`StatusEditor`
 * only authors statuses on the EDIT desktop — PLAY's `MechInspectorBody`/`NpcInspectorBody` render
 * statuses READ-ONLY), opens the target's own `EDIT · <name>` inspector by double-clicking its token,
 * types the real status name ("Exemplar's Mark") into the shared free-text `StatusEditor` add form,
 * and picks the Exemplar combatant from `<select aria-label="status source">`.
 *
 * **Pack content, staged for real.** "Exemplar's Mark" is a real `packs/core-rulebook/sidecar`
 * entry, not an engine `SEED_OVERLAY` intrinsic — both the server (`compileValiantAidOffers`'s
 * gather) and the browser (the GM's status-name text field, matched later by
 * `gatherStatusHandlers`) need the real sidecar loaded. Without it the GM's mark still visually
 * "applies" — `apply_status` doesn't validate against the overlay — but Valiant Aid is never
 * offered, and the flow hangs on a `waitFor` timeout with no diagnosable cause.
 *
 * **The chained two-prompt shape, not a single Brace-style halt.** RAW: "You gain the Valiant Aid
 * Reaction… An ally… misses, THEY may reroll." The reaction is the Exemplar's (spent on their own
 * accept); the reroll permission is the ally's (the attacker) — an ordinary SAME-actor prompt
 * chained after the Exemplar's genuinely cross-actor one. `compileValiantAidOffers` only appends
 * the second offer once the first is recorded "use" (`toHitReactionRegistry.ts`), so the ally's own
 * client must NOT show its own prompt until the Exemplar has answered. That absence is read inside
 * an established window — the ally's own waiting banner is awaited FIRST — because a bare "no
 * prompt yet" with nothing preceding it is a hollow negative that can never flake red.
 *
 * **Determinism.** Scripted stream `[5, 12, 5]`, drawn in the SAME order the attack spine draws them
 * (`resolve/toHit.ts`'s roll and reroll, then `resolve/damageApply.ts`'s damage):
 * the Shotgun's base d20 (5, a miss vs. the ENEMY's Evasion 9 + the Ally's own +1 attack bonus) →
 * the reroll's redrawn base d20 (12, a hit, not a crit) → the hit's own damage die (1d6 kinetic = 5,
 * unmitigated — `ENEMY_CLASS`'s armor is 0). `netAcc` is 0 here, so the Shotgun draws no
 * accuracy/difficulty pool either time and the bookkeeping stays at one base d20 per roll.
 *
 * **Viewports:** the ALLY (attacker) arms its Skirmish from its own command menu (docked at the
 * canvas's top-left; the acting unit's menu shows unasked) AND clicks the enemy token on canvas —
 * WIDE (2400px), so the menu can't occlude it. The GM and the EXEMPLAR
 * only ever click a form/button inside an already-open window, so a standard viewport is fine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource, type NpcClassBlock } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, ExtraSlot } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { deployMech, deployNpc } from "../src/lib/encounter/deploy";
import { firePanel, loginAsGm, loginAsPlayer, menuAction, openCombat, targetingBanner, setBoardMode } from "./steps";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_shotgun"; // 1d6 Kinetic, Range 5, no Reliable/AP tags — mirrors valiant-aid.test.ts's own choice
const CELL = 40;

/** The slots: the harness default player (pilot-1, "Pilot One") owns the EXEMPLAR (the third party,
 *  cross-actor decider — the structural role `brace-reaction.e2e.ts`'s defender plays); a 2nd
 *  player owns the ALLY (the attacker, who fires and later answers an ordinary same-actor prompt
 *  of their own). */
const EXEMPLAR_SLOT = "pilot-1";
const ALLY_SLOT = "pilot-2";
const ALLY_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: ALLY_SLOT, name: ALLY_SLOT_NAME, role: "player", token: "tok-ally-valiant-aid-e2e" }];

const ENC = "valiant-aid-arena";
const EXEMPLAR_NAME = "Exemplar";
const ALLY_NAME = "Ally";
const ENEMY_NAME = "Enemy";

/**
 * Synthetic NPC class (free/core data ships none). The ENEMY (the marked target) is an NPC
 * DELIBERATELY, not a second mech: a mech target is ALSO offered the built-in Brace
 * damage-mitigation reaction the moment the rerolled attack binds a hit (`reactionRegistry.ts` —
 * any mech with an open reaction slot), and answering a SECOND, unrelated reaction here would blur
 * what this flow is proving. Brace can never target an NPC, so an NPC leaves exactly one reaction
 * window in play. (`cli/proofs/valiant-aid.test.ts` can use a mech target because its one-shot driver
 * answers the extra Brace inline; a browser flow has no such escape hatch.)
 */
const ENEMY_CLASS: NpcClassBlock = {
  id: "npcc_valiant_aid_e2e",
  name: "Test Grunt",
  stats: { hp: [10, 14, 18], evasion: [9, 11, 13], edef: 8, armor: 0, speed: 4, size: 1, save: 10 },
};

/** A level-2 Everest pilot owned by `owner` (⇒ the deployed mech's controllerSlotId), armed per `mounts`. */
function everestPilot(owner: string, mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  return {
    id: `p-${owner}-${mechName}`,
    callsign: mechName.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `m-${owner}-${mechName}`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner,
  };
}

/**
 * A 12×12 square encounter: EXEMPLAR (owned by pilot-1) at (8,4), the ARMED ALLY (owned by
 * pilot-2) at (4,4), the ENEMY (owned by "gm" — nobody else needs to control it) adjacent at
 * (5,4), with the ALLY ACTIVATED (`turn.phase === "acting"`) so the attack outcome's reactions are
 * live for its incoming attack. The Exemplar's own position is deliberately NOT adjacent to
 * anything — `compileValiantAidOffers` has no range/LoS gate (unlike the turret's), so this
 * encounter shape is itself a small honesty check: nothing here accidentally depends on spatial
 * proximity between the Exemplar and the fight.
 */
function seededEncounter(id: string): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, "Valiant Aid Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const exemplar = deployMech({ actorId: "gm", pilot: everestPilot(EXEMPLAR_SLOT, EXEMPLAR_NAME, []), mechIdx: 0, compendium, combatantId: "exemplar" });
  if (!exemplar.ok) throw new Error(exemplar.error);
  s = unwrap(applyEncounter(s, exemplar.value)).state;
  const ally = deployMech({ actorId: "gm", pilot: everestPilot(ALLY_SLOT, ALLY_NAME, [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }]), mechIdx: 0, compendium, combatantId: "ally" });
  if (!ally.ok) throw new Error(ally.error);
  s = unwrap(applyEncounter(s, ally.value)).state;
  // The ENEMY is an NPC (tier 1: HP 10, Evasion 9) — see `ENEMY_CLASS`'s own doc for why not a
  // second mech. `deployNpc` names it off `npcClass.name`; rename it to the display name the rest
  // of this flow (and the GM's EDIT-inspector title) keys on.
  const enemy = deployNpc({ actorId: "gm", npcClass: ENEMY_CLASS, tier: 1, compendium, combatantId: "enemy" });
  if (!enemy.ok) throw new Error(enemy.error);
  s = unwrap(applyEncounter(s, enemy.value)).state;
  s = unwrap(applyEncounter(s, { type: "set_combatant_name", actorId: "gm", combatantId: "enemy", name: ENEMY_NAME })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "exemplar", to: { grid: "square", x: 8, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "ally", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "enemy", to: { grid: "square", x: 5, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "ally" })).state;
  return s;
}

/** The board's one-time centring offset (`CombatStage.tsx`'s `centered.current` freeze — it
 *  computes `view.x`/`view.y` ONCE against whatever `size` the wrap first measured, and never
 *  recomputes it again for the life of the mount). */
type Anchor = { x: number; y: number };

/**
 * Capture the frozen centring anchor for a page — **must be called right after `openCombat`,
 * before any mode flip.** EDIT mode renders an extra Tools row that shrinks the wrap's available
 * height, and `CombatStage` freezes its centring at whatever size it first measured, so reading the
 * anchor fresh AFTER flipping to EDIT computes against the wrong height and every subsequent click
 * lands off-token — presenting as an opaque canvas-click timeout.
 */
async function captureAnchor(page: Page, stack: Stack, encounterId: string): Promise<Anchor> {
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
  return { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
}

/** The screen pixel of a board cell, given a frozen `anchor` (from {@link captureAnchor}) — the
 *  wrap's own on-screen position is re-read each call (cheap, and correct if the page scrolled),
 *  only the centring offset itself is the frozen part. */
async function cellPixel(page: Page, anchor: Anchor, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  return { x: wrap.x + anchor.x + cell[0] * CELL + CELL / 2, y: wrap.y + anchor.y + cell[1] * CELL + CELL / 2 };
}

/**
 * Arm the attacker's Skirmish from its command menu (its one mount arms its only weapon at once:
 * targeting mode), then click the target token to fire.
 */
async function fireSkirmishAt(page: Page, anchor: Anchor, opts: { attackerId: string; targetCell: [number, number] }): Promise<void> {
  await menuAction(page, opts.attackerId, ["Attack", "Skirmish", "mount:0"]);
  await targetingBanner(page).waitFor({ timeout: 8000 });
  await firePanel(page).locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 8000 });
  const targetPx = await cellPixel(page, anchor, opts.targetCell);
  await page.mouse.click(targetPx.x, targetPx.y);
}

/** The generic resolution prompt window (`PromptModal`), located the same way `brace-reaction.e2e.ts` does. */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

describe.skipIf(chrome === null)("Valiant Aid — the browser tier (third-party-reactions Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      encounters: { [ENC]: { snapshot: { state: seededEncounter(ENC) } } },
      // The one attack in this fight draws [base d20 miss, rerolled base d20 hit, damage d6] —
      // netAcc is 0 throughout (no accuracy tags on the Shotgun), so no accuracy/difficulty pool
      // is drawn either time.
      diceFor: () => scriptedDiceSource([5, 12, 5]),
      // The REAL core-rulebook sidecar — "Exemplar's Mark" is pack content, not an engine
      // SEED_OVERLAY intrinsic (see the header's "pack content, staged for real" note).
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture. It is staged because the harness mirrors production, which
      // carries this pack — NOT because omitting it would blank the sidecar. Since
      // `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is skipped BY ITSELF
      // and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting the fixture would
      // now cost only those entries, not the whole pack. Keep staging it: these flows assert on
      // content that needs it (main-e2e-standing-reds-2026-09 item 8; harness.ts's npcPack doc).
      packs: [npcPack()],
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("GM marks the Enemy with Exemplar's Mark (source picker) → the Ally attacks, misses, and the Exemplar is offered Valiant Aid mid-resolution on a SEPARATE client → the Exemplar accepts → the Ally's own client (not the Exemplar's) is then asked to reroll → accepting resolves the halted attack as a HIT", async () => {
    const combatants = () => stack.world.resolveEncounter(ENC).state.combatants;
    const enemyId = Object.values(combatants()).find((c) => c.name === ENEMY_NAME)!.id;
    const exemplarId = Object.values(combatants()).find((c) => c.name === EXEMPLAR_NAME)!.id;

    // ── 1. THE GM APPLIES THE MARK — through the real EDIT-inspector StatusEditor source picker,
    // never a seeded command. Statuses are authored ONLY on the EDIT desktop (PLAY's
    // MechInspectorBody renders them read-only), so the GM must flip to EDIT first.
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, ENC);
    // Capture the anchor BEFORE flipping to EDIT — EDIT mode renders an extra Tools row that
    // shrinks the wrap's available height, but `CombatStage`'s centring already froze against the
    // pre-flip (taller) measurement; reading it fresh after the flip would compute the wrong offset.
    const gmAnchor = await captureAnchor(gm, stack, ENC);

    await setBoardMode(gm, "edit");
    const enemyPx = await cellPixel(gm, gmAnchor, [5, 4]);
    await gm.mouse.dblclick(enemyPx.x, enemyPx.y);
    const editWindow = gm.locator(".gms-window").filter({ hasText: `EDIT · ${ENEMY_NAME}` });
    await editWindow.first().waitFor({ timeout: 10000 });

    const statusField = editWindow.getByPlaceholder("add status…");
    await statusField.fill("Exemplar's Mark");
    // The affordance under test: the source picker over every OTHER combatant. Select by VALUE
    // (the option's value IS the combatant id, `StatusEditor.tsx`) rather than by label text —
    // more direct, and then POLL the select's own committed value before submitting: a bare
    // `selectOption` immediately followed by a click is a settle race (a) — React's `onChange`
    // state update isn't guaranteed to have committed before Playwright's next actionability check
    // fires the click, so an unguarded submit can occasionally race a still-default `source`.
    const sourceSelect = editWindow.locator('select[aria-label="status source"]');
    await sourceSelect.selectOption({ value: exemplarId });
    await waitFor(async () => (await sourceSelect.inputValue()) === exemplarId, "GM's source picker registers the Exemplar as the picked source");
    await editWindow.locator(".cw-status-form button.cw-btn").click();

    // The GM's OWN client rendered the applied mark (not just server truth) — the chip is the
    // client-side witness that the picker's gesture actually did something, not just that the
    // command shape was right.
    await editWindow.locator(".cw-status-chip", { hasText: "Exemplar's Mark" }).waitFor({ timeout: 10000 });
    // Server-authoritative: the mark is real, sourced to the real Exemplar combatant id.
    expect(
      combatants()[enemyId]!.statuses.some((s) => s.name === "Exemplar's Mark" && s.source === exemplarId),
    ).toBe(true);
    await gm.close();

    // ── 2. THE ALLY FIRES — a SEPARATE client, logged in as the OTHER player slot.
    const exemplar = await stack.newPage();
    const ally = await stack.newPage();
    await exemplar.setViewportSize({ width: 1440, height: 900 });
    await ally.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the docked command menu must not occlude the enemy token

    await loginAsPlayer(exemplar, stack.frontendUrl, "Pilot One");
    await openCombat(exemplar, stack, ENC);
    await loginAsPlayer(ally, stack.frontendUrl, ALLY_SLOT_NAME);
    await openCombat(ally, stack, ENC);
    const allyAnchor = await captureAnchor(ally, stack, ENC);

    const enemyHp0 = combatants()[enemyId]!.current.hp;

    await fireSkirmishAt(ally, allyAnchor, { attackerId: "ally", targetCell: [5, 4] });

    // ── 3. THE CROSS-ACTOR HALT — the Exemplar (neither attacker nor target) sees the prompt on
    // THEIR OWN screen, mid the Ally's attack resolution, while the Ally's client is the one left
    // waiting on someone else's answer.
    await promptModal(exemplar).waitFor({ timeout: 15000 });
    // The positive witness just above (the Exemplar's own prompt having rendered) proves the
    // resolution has genuinely halted, so asserting a waiting affordance on the Ally's client here
    // is not a hollow read. The waiting affordance must render for an NPC-targeted third-party
    // reaction too — a `target?.kind === "mech"` gate on `CombatApp.tsx`'s `awaitReaction` call
    // sites would leave the Ally with no affordance at all. The banner must name the actual
    // decider — the Exemplar — never the enemy/target.
    await ally.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    expect((await ally.locator(".combat-reactwait-reason").innerText()).toLowerCase()).toContain(EXEMPLAR_NAME.toLowerCase());
    expect(await promptModal(exemplar).getByRole("button", { name: "Use" }).count()).toBe(1);
    expect((await promptModal(exemplar).locator(".pm-prompt").innerText()).toLowerCase()).toContain("valiant aid");
    // HOLLOW-NEGATIVE-SAFE: the witness just above (the Exemplar's OWN prompt having rendered)
    // establishes that the resolution has genuinely reached its halt — the Ally's OWN prompt must
    // NOT exist YET, because the reroll offer is only appended once the Exemplar's offer is
    // recorded "use". Reading this negative with nothing preceding it would prove nothing;
    // `unit-ai-advisor.e2e.ts` is the worked model for the shape.
    expect(await promptModal(ally).count()).toBe(0);

    // ── 4. THE EXEMPLAR ACCEPTS — spends their named "valiant_aid" reaction, unconditionally, on
    // their own accept, before the ally has even been asked.
    await promptModal(exemplar).getByRole("button", { name: "Use" }).click();
    await promptModal(exemplar).waitFor({ state: "detached", timeout: 15000 });

    // ── 5. THE CHAINED SAME-ACTOR PROMPT — NOW the Ally's own client gets ITS OWN prompt, asking
    // whether to reroll the missed attack.
    await promptModal(ally).waitFor({ timeout: 15000 });
    expect(await promptModal(ally).getByRole("button", { name: "Reroll" }).count()).toBe(1);
    // The Exemplar's own window is already gone and stays gone — this second prompt is a plain
    // same-actor round-trip (`who = ctx.attacker.id`), never routed back to the Exemplar.
    expect(await promptModal(exemplar).count()).toBe(0);

    // ── 6. THE ALLY ACCEPTS THE REROLL — the SAME attack redraws its base d20 and rerolls a
    // 12, which hits (not a crit, vs. the ENEMY's Evasion 9 + the Ally's +1 bonus). The bound
    // result is the reroll's, not the discarded original miss.
    await ally.getByRole("button", { name: "Reroll" }).click();
    await promptModal(ally).waitFor({ state: "detached", timeout: 15000 });

    // ── 7. SERVER-AUTHORITATIVE OUTCOME — read only now, after every prompt has torn down (so the
    // resolution broadcast that drove those teardowns has already landed): the rerolled attack HIT
    // for the Shotgun's 5 Kinetic, the Exemplar's reaction is spent, and the mark itself survives
    // (only the reaction was consumed, not the status).
    const after = combatants();
    expect(after[enemyId]!.current.hp).toBe(enemyHp0 - 5);
    expect(stack.world.resolveEncounter(ENC).state.activation.reactionUses[exemplarId]?.["valiant_aid"]).toBe(1);
    expect(after[enemyId]!.statuses.some((s) => s.name === "Exemplar's Mark")).toBe(true);

    // The clear half of the waiting-affordance pin. The positive witness at step 6
    // (`promptModal(ally).waitFor({ state: "detached" })`, itself following the Ally's own reroll
    // click) already proves the Ally's resolution round-trip has landed, so this absence read sits
    // inside an established window rather than being a bare "nothing here" check: once the halted
    // resolution completes, the waiting banner must clear.
    await ally.locator(".combat-reactwait").waitFor({ state: "detached", timeout: 15000 });

    await Promise.all([exemplar.close(), ally.close()]);
  }, 90000);
});
