/**
 * Flow — the **multi-activation tally** for the ELITE/ULTRA extra-activation engine (the token draws it
 * as peak pips since `combat-surface-polish` Phase 6; "badge" below is the chrome's `used/max` record). The gated-entry
 * engine is covered by reducer unit tests and the CLI's `act <used>/<max>` badge
 * (`cli/proofs/npc-multi-activation.test.ts`); this flow is the same proof one tier up — a real browser
 * reading the board's own record of each token's chrome (`__combatBoardDebug.getTokenChrome`, fed by
 * `tokenChromeFor` from the SAME `maxActivations` + `activationsUsed` domain helpers the CLI reads,
 * never re-derived) and the round header's per-side counts. Until `turn-state-on-the-map` Phase 4 it
 * drove the TURN rail, which is retired.
 *
 * It seeds ONE encounter — two ordinary PC mechs (`p1`, `p2`, deployed Everests, no weapons needed) and
 * one ELITE NPC (`n1`, `deployNpc` → `spawnNpc` with `templateIds: ["npct_elite"]` against the real v3
 * NPC fixture pack — the production path, and the same `--npc ace --tier 1 --template elite` the CLI
 * proof drives) — with a fresh activation (players open first). It logs in as the GM and drives
 * the WHOLE fight through real gestures (no `set_activation` fiat anywhere), over the
 * sequence p1 → n1(turn 1, partial) → p2 → n1(turn 2, done):
 *
 *   - **the badge appears** — n1's token carries `0/2` from the first render (fresh activation,
 *     nobody's acted), while p1/p2 carry none: the badge is additive-only, so an ordinary
 *     `maxActivations === 1` unit shows no `1/1` noise.
 *   - **n1's first (partial) activation** — n1's command menu's Boost row folds its activation (the GM
 *     is a GM-owned unit's pre-activation controller) and its END TURN drives the real `end_turn`;
 *     `activationsUsed[n1]` reaches 1 server-side, the badge updates to `1/2`, and — the gated-entry
 *     model's signature behavior — n1 does NOT read `activated` (it falls back to `on_deck`, since
 *     the active side flips to PC because p2 is still un-acted: real RAW alternation, not two NPC
 *     turns back-to-back).
 *   - **n1's LEGAL SECOND activation** — after p2's turn flips the side back to NPC, n1 is `ready` AGAIN
 *     (still un-acted — the gate never wrote it into `activated` after turn 1) and the same gesture
 *     drives a genuine second activation for the SAME combatant, asserted against the server's
 *     authoritative `activeActor(activation) === "n1"`. Ending that turn brings `activationsUsed[n1]`
 *     to 2 == `maxActivations`, the badge reads `2/2`, n1 finally enters `activated`, and the round
 *     completes: p1, n1×2, p2 all fully acted, and the GM's NEXT ROUND lights.
 *
 * The PCs take their turns with the inspector's PASS. Each sheet is closed after use so it never
 * covers a token a later click targets.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  activeActor,
  applyEncounter,
  emptyEncounter,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech, deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { endTurn, gotoStage, loginAsGm, menuAction, nextRoundTab, passFromSheet, roundReadout, tokenState } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "elite-fight";

const NPC_PACK_PATH = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");
const NPC_TIER = 1 as const;
/** The v3 fixture's first sorted NPC class — the same one `npc-inspector.e2e.ts` deploys. */
const EXPECTED_NPC_NAME = "Ace";

/** The real NPC content pack (33 `npc_class` entries incl. Ace + the ELITE template), served over world-packs. */
function npcPack(): WorldPackBytes {
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(NPC_PACK_PATH)) };
}

/** A GM-flown, weaponless Everest pilot — distinctly named so each deployed `mech` combatant reads apart. */
function pilot(idx: number): PilotData {
  return {
    id: `p${idx}`,
    callsign: `PC-${idx}`,
    name: `Pilot ${idx}`,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: `m${idx}`,
        name: `Lancer ${idx}`,
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "gm",
  };
}

/**
 * Two PC mechs (`p1`, `p2`) + one ELITE NPC (`n1`, `npct_elite` applied to Ace) with a fresh activation
 * (players open first), placed on the board's right side so the sheets (which open at the top-left)
 * never cover a token the flow double-clicks.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);
  const option = npcDeployOptions(compendium)[0];
  if (!option) throw new Error("v3 fixture resolved zero npc_class entries");
  if (option.name !== EXPECTED_NPC_NAME) {
    throw new Error(`fixture drift: expected first NPC "${EXPECTED_NPC_NAME}", got "${option.name}"`);
  }

  let s = emptyEncounter(ENCOUNTER_ID, "Elite Fight", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;

  const p1 = deployMech({ actorId: "gm", pilot: pilot(1), mechIdx: 0, compendium, combatantId: "p1" });
  if (!p1.ok) throw new Error(p1.error);
  s = unwrap(applyEncounter(s, p1.value)).state;

  const p2 = deployMech({ actorId: "gm", pilot: pilot(2), mechIdx: 0, compendium, combatantId: "p2" });
  if (!p2.ok) throw new Error(p2.error);
  s = unwrap(applyEncounter(s, p2.value)).state;

  const n1 = deployNpc({
    actorId: "gm",
    npcClass: option.npcClass,
    tier: NPC_TIER,
    compendium,
    templateIds: ["npct_elite"],
    combatantId: "n1",
  });
  if (!n1.ok) throw new Error(n1.error);
  s = unwrap(applyEncounter(s, n1.value)).state;
  for (const [id, x, y] of [["p1", 9, 2], ["p2", 9, 5], ["n1", 9, 8]] as const) {
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: { grid: "square", x, y } })).state;
  }
  if (s.combatants["n1"]?.base.extraActivations !== 1) {
    throw new Error("fixture drift: expected the deployed ELITE to freeze base.extraActivations === 1");
  }
  return s;
}

/** The server's authoritative activation frame for the seeded encounter (the real source of truth). */
function activation(stack: Stack): EncounterState["activation"] {
  return stack.world.resolveEncounter(ENCOUNTER_ID).state.activation;
}

async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("COMBAT.app multi-activation badge on the token (npc-multi-activation Phase 4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      packs: [npcPack()],
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("an ELITE's token carries the 0/2 → 1/2 → 2/2 badge and takes a legal second turn through real inspector gestures", async () => {
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1600, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 15000 });
      await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });
      await waitFor(async () => (await tokenState(page, "p1")) !== null && (await tokenState(page, "p2")) !== null && (await tokenState(page, "n1")) !== null, 15000);

      // The round header's per-side counts: `turnRailLabel` over the domain `activationCountsOnSide`
      // selector, never counted off the board (`projects/activation-count-readouts.md`).
      const count = (side: "pc" | "npc") => page.getByTestId(`round-header-${side}`).locator(".combat-roundheader-count").innerText();

      const expectState = async (id: string, expected: string) => {
        let last: string | null = null;
        await waitFor(async () => (last = await tokenState(page, id)) === expected).catch(() => {
          throw new Error(`expected ${id} drawn "${expected}", got "${last}"`);
        });
      };

      // The badge is the board's record of the chrome it drew n1 with. `end_turn` rides the
      // `request_end_turn` INTENT (`decisions/0164` D2) and is not applied optimistically, so the
      // badge only updates once the server's broadcast round-trips back: poll the value itself.
      const tokenBadge = async (id: string) => {
        const a = await page.evaluate((i) => window.__combatBoardDebug?.getTokenChrome(i)?.activations ?? null, id);
        return a ? `${a.used}/${a.max}` : null;
      };
      const expectBadge = async (expected: string) => {
        let last: string | null = null;
        await waitFor(async () => (last = await tokenBadge("n1")) === expected).catch(() => {
          throw new Error(`expected n1's badge "${expected}", got "${last}"`);
        });
      };

      /** n1's turn through its command menu (the NPC sheet has no QUICK / FULL rows since
       *  `npc-command-menu` 3.2): Boost folds its activation (GM-owned: the GM is its
       *  pre-activation controller), and the menu's END TURN ends it. */
      const takeN1Turn = async () => {
        await menuAction(page, "n1", ["Maneuver", "Boost"]);
        await waitFor(() => activeActor(activation(stack)) === "n1");
        await expectState("n1", "active");
        // END TURN sits on the root card; the menu lands on Maneuver after Boost, so back out first.
        await endTurn(await menuAction(page, "n1", []), { gone: false });
      };

      // ── the badge appears, fresh: n1 (ELITE) reads 0/2; p1/p2 (ordinary) carry none ──────────────
      await expectBadge("0/2");
      expect(await tokenBadge("p1")).toBeNull();
      expect(await tokenBadge("p2")).toBeNull();
      // Fresh: HOSTILES reads 0/2 (n1's own remaining, an activation count not a unit count);
      // LANCERS reads 0/2 too (two un-acted single-activation PCs) — consistent shape, different cause.
      expect(await count("npc")).toBe("0/2");
      expect(await count("pc")).toBe("0/2");

      // ── p1 takes its turn (PASS: the hard-enforced activate_unit → end_turn, no fiat) ─────────────
      await passFromSheet(page, "p1");
      await waitFor(() => activation(stack).activated.includes("p1"));
      await waitFor(() => activation(stack).activeSide === "npc");

      // ── n1's FIRST (partial) activation ─────────────────────────────────────────────────────────
      await expectState("n1", "ready");
      await takeN1Turn();
      await waitFor(() => (activation(stack).activationsUsed["n1"] ?? 0) === 1);

      // The gated-entry model's signature behavior: activationsUsed=1 but n1 is NOT `activated` yet, and
      // real alternation flips the side to PC (p2 is still un-acted) rather than looping back to n1.
      expect(activation(stack).activated).not.toContain("n1");
      expect(activation(stack).activeSide).toBe("pc");
      await expectBadge("1/2");
      await expectState("n1", "on_deck");
      // HOSTILES reads 1/2 (used=1, one owed activation remains — the badge and the header agree).
      // LANCERS also reads 1/2 (p1 acted, p2 hasn't).
      await waitFor(async () => (await count("npc")) === "1/2");
      expect(await count("pc")).toBe("1/2");

      // ── p2 takes its turn — the PC side is now fully acted, flipping back to NPC ──────────────────
      await passFromSheet(page, "p2");
      await waitFor(() => activation(stack).activeSide === "npc");

      // ── n1's LEGAL SECOND activation: still un-acted (partial), so `ready` again ──────────────────
      await expectState("n1", "ready");
      await takeN1Turn();
      await waitFor(() => (activation(stack).activationsUsed["n1"] ?? 0) === 2);
      expect(activation(stack).activated).toContain("n1");
      await expectBadge("2/2");
      await expectState("n1", "activated");
      // Round-complete: both sides read used/used — HOSTILES 2/2 (n1's two activations), LANCERS 2/2.
      await waitFor(async () => (await count("npc")) === "2/2");
      expect(await count("pc")).toBe("2/2");

      // ── round 1 is genuinely complete: p1, n1×2, p2 all fully acted, and NEXT ROUND lights ─────────
      const next = nextRoundTab(page);
      await waitFor(async () => (await next.innerText()).includes("NEXT ROUND"));
      expect(await next.isEnabled()).toBe(true);
    } finally {
      await page.close();
    }
  }, 60000);
});
