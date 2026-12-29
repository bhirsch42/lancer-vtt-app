/**
 * Flow — **a fielded talent's reaction prompt, end to end: Gunslinger 2's Return Fire**
 * (`ll1-granted-reactions` 11.1). Whiz carries `t_gunslinger:2` and an Auxiliary pistol; Ronin rifles
 * Whiz on Ronin's turn.
 *
 *   1. The GM drives Ronin's Skirmish from its command menu and clicks Whiz.
 *   2. The hit's damage window asks Whiz's side (the GM, as no player holds Whiz). Brace is declined
 *      when it is asked; Return Fire's prompt lists the pistol by its instance key, plus Decline.
 *   3. Picking the pistol resolves Whiz's attack on Ronin in the same resolution (Ronin's own Brace
 *      prompt for it is declined): Ronin takes the pistol's 2, and Whiz's reaction is spent under
 *      `t_gunslinger:2`.
 *
 * Damage is flat (no dice), so the only draws are the two d20s, one spare so an extra draw fails
 * loud. The real core-rulebook sidecar is staged, as production carries it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, targetingBanner, tokenPoint } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "return-fire";
const WHIZ = "whiz";
const RONIN = "ronin";
const RETURN_FIRE = "t_gunslinger:2";

const weapon = ({ id, name, mount, bonus }: { id: string; name: string; mount: string; bonus: number }): WeaponProfile => ({
  id,
  name,
  mount,
  damage: { count: 0, sides: 6, bonus, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
});
const PISTOL = weapon({ id: "pistol", name: "Pistol", mount: "Auxiliary", bonus: 2 });
const RIFLE = weapon({ id: "rifle", name: "Rifle", mount: "Main", bonus: 4 });

function mech(args: { id: string; name: string; x: number; allegiance: "pc" | "npc"; weapons: WeaponProfile[]; pilotEffectIds?: string[] }): Combatant {
  const { id, name, x, allegiance, weapons, pilotEffectIds } = args;
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      sensors: 10, maxStructure: 4, maxStress: 4, weapons, allegiance, coreActionIds: coreActionIdsFor("mech"),
      ...(pilotEffectIds ? { pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, 4),
  };
}

/** Whiz has taken its turn; Ronin is acting. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Return Fire", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  for (const c of [
    mech({ id: WHIZ, name: "Whiz", x: 4, allegiance: "pc", weapons: [PISTOL], pilotEffectIds: [RETURN_FIRE] }),
    mech({ id: RONIN, name: "Ronin", x: 9, allegiance: "npc", weapons: [RIFLE] }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: WHIZ })).state;
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: WHIZ })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: RONIN })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — Gunslinger 2's Return Fire prompt, end to end (ll1-granted-reactions 11.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([15, 15, 15]),
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;

  test("Ronin hits Whiz; Whiz returns fire with its pistol from the prompt", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // 1. Ronin rifles Whiz.
    await menuAction(page, RONIN, ["Attack", "Skirmish", "Rifle"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const at = await tokenPoint(page, WHIZ);
    await page.mouse.click(at.x, at.y);

    // 2. The damage window asks Whiz's side. Brace, if it asks first, is declined; Return Fire's
    //    options are the pistol and Decline.
    const prompt = page.locator('[role="dialog"][aria-label="resolution prompt"]');
    const pistol = prompt.getByRole("button", { name: /pistol/i });
    for (let asked = 0; asked < 3 && (await pistol.count()) === 0; asked++) {
      await prompt.waitFor({ timeout: 10000 });
      const text = await prompt.innerText();
      if (/brace/i.test(text) && !/pistol/i.test(text)) await prompt.getByRole("button", { name: "Decline", exact: true }).click();
      await waitFor(async () => (await pistol.count()) > 0 || (await prompt.count()) === 0 || !/brace/i.test(await prompt.innerText().catch(() => "")), "the next prompt arrives", { timeoutMs: 10000 });
    }
    await pistol.waitFor({ timeout: 10000 });
    expect(await prompt.innerText()).toMatch(/return fire/i);
    expect(await prompt.getByRole("button", { name: "Decline", exact: true }).count()).toBe(1);

    // 3. The pistol answers: Ronin takes its 2, after Whiz took the rifle's 4.
    await pistol.click();
    // The pistol's hit asks Ronin's side (the GM) about Brace in turn; decline it.
    await waitFor(async () => /for ronin/i.test(await prompt.innerText().catch(() => "")), "Ronin's Brace prompt for the pistol's hit", { timeoutMs: 10000 });
    await prompt.getByRole("button", { name: "Decline", exact: true }).click();
    await waitFor(async () => server().combatants[RONIN]!.current.hp === 18, "Whiz's pistol hits Ronin for 2", { timeoutMs: 10000 });
    const after = server();
    expect(after.combatants[WHIZ]!.current.hp).toBe(16);
    expect(after.activation.reactionUses[WHIZ]).toMatchObject({ [RETURN_FIRE]: 1 });

    await page.close();
  }, 60000);
});
