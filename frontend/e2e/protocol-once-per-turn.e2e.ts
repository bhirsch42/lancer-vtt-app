/**
 * Flow — a Protocol row greys itself once used this turn (`projects/protocol-ledger-raw-gaps.md`
 * Phase 1, RAW Core p.62). The descriptor's `usedUp` reads the protocol-safe ledger, and this flow
 * checks the command menu actually renders it. A descriptor test cannot see a render site that
 * ignores the field, and that shape has shipped broken twice.
 *
 * Active Camouflage is the subject because its clause carries no condition. Power Up would grey
 * after one press anyway (its `not has_status "Power Up"` gate makes the row condition-unmet), so it
 * could not tell this fix apart from that one.
 *
 * Sequence: GM login → the pre-activated Everest's command menu → the Active Camouflage row is live
 * → press it → the server records one Protocol use and lands Invisible → the row reads
 * `aria-disabled`, and the server's budget spent nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, menuAction, menuCard } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "protocol-once";
const MECH_ID = "ghost";
const CAMO = "ms_active_camouflage";
const CAMO_ROW = `${CAMO}:0`;

function camoPilot(): PilotData {
  return {
    id: "p1",
    callsign: "GHOST",
    name: "Test Pilot",
    level: 6,
    mechSkills: { hull: 2, agi: 2, sys: 2, eng: 2 },
    skills: {},
    talents: {},
    licenses: [{ id: "metalmark", rank: 3 }],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Wraith", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [CAMO] }] }],
    owner: "gm",
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Protocol Once", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: camoPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: MECH_ID });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: MECH_ID, to: { grid: "square", x: 5, y: 5 } })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MECH_ID })).state;
}

const turnBudget = (stack: Stack) => {
  const turn = stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.turn;
  return turn.phase === "acting" ? turn.budget : undefined;
};

describe.skipIf(chrome === null)("a Protocol row greys once used this turn (RAW Core p.62)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
    });
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("Active Camouflage is live, fires once, then reads disabled", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 2400, height: 1000 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

      const menu = await menuAction(page, MECH_ID, ["Use Equipment"]);
      const row = menuCard(menu).locator(`.tcm-row[data-row-id='${CAMO_ROW}']`);
      await row.waitFor({ timeout: 8000 });
      expect(await row.getAttribute("aria-disabled")).toBeNull();

      await menuAction(page, MECH_ID, ["Use Equipment", CAMO_ROW]);
      await waitFor(
        () => stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants[MECH_ID]!.statuses.some((st) => st.name === "Invisible"),
        "Active Camouflage lands Invisible server-side",
        { timeoutMs: 10000 },
      );
      expect(turnBudget(stack)?.protocolUses).toEqual({ [CAMO_ROW]: 1 });
      expect(turnBudget(stack)?.actions).toBe(2);

      const after = menuCard(await menuAction(page, MECH_ID, ["Use Equipment"])).locator(`.tcm-row[data-row-id='${CAMO_ROW}']`);
      await waitFor(async () => (await after.getAttribute("aria-disabled")) === "true", "the spent Protocol row reads disabled", { timeoutMs: 10000 });
    } finally {
      await page.close();
    }
  }, 45000);
});
