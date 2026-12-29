/**
 * Flow — **board token art** (`projects/token-art.md`): every rung of `tokenImageFor`'s ladder reaches
 * the real Pixi board in a real browser, the GM-set image arrives live over the command broadcast, and
 * a masked hostile shows a player nothing its mask hides.
 *
 * The seed puts one unit on the board per rung, all resolved against the live roster the way the
 * table sees them:
 *
 * | unit          | what it is                                   | expected tier    | url                          |
 * | ------------- | -------------------------------------------- | ---------------- | ---------------------------- |
 * | `t-upload`    | a Vlad whose roster mech has an uploaded image | `mech-upload`  | the upload                   |
 * | `t-chassis`   | a Blackbeard, no upload                      | `chassis-token`  | `/tokens/mf_blackbeard.png`  |
 * | `t-boxart`    | an Atlas (no chassis token in the set)       | `box-art`        | `/frames/mf_atlas.png`       |
 * | `t-everest`   | an Everest (substitute box art, `mechArt.ts`) | `box-art`       | `/frames/mf_standard_pattern_i_everest.png` |
 * | `t-pilot`     | the pilot on foot, portrait uploaded         | `pilot-portrait` | the portrait upload          |
 * | `t-npc`       | a hostile NPC, no GM image yet               | `generic`        | `null`                       |
 * | `t-masked`    | a hostile NPC WITH a GM-set image, masked    | `gm-set` (GM)    | the GM-set upload            |
 * | `t-shown`     | a hostile NPC with a GM-set image, `full`    | `gm-set`         | the GM-set upload            |
 *
 * The uploads are real files in the world's `uploads/` dir (copied from vendored art), so an image
 * tier's `loaded` flag means real bytes decoded onto the board. Every image-tier read POLLS until
 * `loaded` is true (the e2e harness serves `/frames/*` and `/tokens/*` with no cache headers, so every
 * mount refetches; decode timing is never asserted instantly).
 *
 * Case 2 issues `set_token_image` on `t-npc` through the room (the same command the EDIT inspector's
 * Token image control dispatches, render-tested in `tokenImageControl.render.test.tsx`) and waits for
 * the GM's open board to repaint it at the `gm-set` tier.
 *
 * Case 3 logs a PLAYER in: `t-masked` must read `masked` with a `null` url (the GM-set image never
 * reaches a player through a mask), while `t-shown`, the same kind of unit fully disclosed, shows its
 * GM-set image — the pair that makes the absence mean something.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`). Not run by its author; the
 * Chrome/e2e token is serialized.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Page } from "playwright-core";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, emptyRoster, squareCell, type Combatant, type EncounterState, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { uploadFilePath } from "../../backend/src/uploads";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer } from "./steps";

const chrome = resolveChrome();
const ENC = "token-art";
const ENC_NAME = "Token Art Range";
const CALLSIGN = "KESTREL";

const MECH_UPLOAD = "/api/uploads/mech-portraits/e2e-vlad.png?v=1";
const PILOT_UPLOAD = "/api/uploads/pilot-portraits/e2e-pilot.png?v=1";
const GM_SET = "/api/uploads/token-images/token-art--t-masked.png?v=1";
const GM_SET_LIVE = "/api/uploads/token-images/token-art--t-npc.png?v=1";

/** The uploads the seed points at, and the vendored art copied in as their bytes. */
const UPLOAD_FILES: { category: string; id: string; from: string }[] = [
  { category: "mech-portraits", id: "e2e-vlad", from: "../public/frames/mf_zheng.png" },
  { category: "pilot-portraits", id: "e2e-pilot", from: "../public/tokens/pilot.png" },
  { category: "token-images", id: "token-art--t-masked", from: "../public/frames/mf_lich.png" },
  { category: "token-images", id: "token-art--t-npc", from: "../public/frames/mf_kobold.png" },
];

type Art = { tier: string; url: string | null; loaded: boolean };

/** The player's pilot: one mech per mech rung, deployed from the real spawn adapter. */
function pilot(): PilotData {
  const mech = (id: string, frameId: string, image?: string) => ({
    id,
    name: id,
    frameId,
    activeLoadoutIndex: 0,
    loadouts: [{ id: `${id}-l`, name: "Default", mounts: [] }],
    ...(image ? { image } : {}),
  });
  return {
    id: "p1",
    callsign: CALLSIGN,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    image: PILOT_UPLOAD,
    mechs: [
      mech("m-vlad", "mf_vlad", MECH_UPLOAD),
      mech("m-blackbeard", "mf_blackbeard"),
      mech("m-atlas", "mf_atlas"),
      mech("m-everest", "mf_standard_pattern_i_everest"),
    ],
    owner: PLAYER_SLOT,
  };
}

function roster(): RosterState {
  const r = emptyRoster();
  const p = pilot();
  return { ...r, pilots: { [p.id]: p } };
}

/** A bare placed unit — the pilot on foot and the hostile NPCs, which need no spawn adapter to render. */
function bare(c: { id: string; kind: "pilot" | "npc"; name: string; x: number; sourceRef?: string; extra?: Partial<Combatant> }): Combatant {
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: c.kind === "pilot" ? "pc" : "npc" },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(c.x, 4),
    ...(c.sourceRef ? { sourceRef: c.sourceRef } : {}),
    ...(c.kind === "pilot" ? { controllerSlotId: PLAYER_SLOT } : {}),
    ...c.extra,
  };
}

function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, ENC_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 8 })).state;
  const mechs: [string, number][] = [["t-upload", 0], ["t-chassis", 1], ["t-boxart", 2], ["t-everest", 3]];
  for (const [id, mechIdx] of mechs) {
    const d = deployMech({ actorId: "gm", pilot: pilot(), mechIdx, compendium, combatantId: id });
    if (!d.ok) throw new Error(`${id}: ${d.error}`);
    s = unwrap(applyEncounter(s, d.value)).state;
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: id, to: squareCell(1 + mechIdx * 2, 1) })).state;
  }
  const units = [
    bare({ id: "t-pilot", kind: "pilot", name: CALLSIGN, x: 1, sourceRef: "p1" }),
    bare({ id: "t-npc", kind: "npc", name: "Grunt", x: 3 }),
    bare({ id: "t-masked", kind: "npc", name: "Masked", x: 5, extra: { tokenImage: GM_SET } }),
    bare({ id: "t-shown", kind: "npc", name: "Shown", x: 7, extra: { tokenImage: GM_SET, disclosure: "full" } }),
  ];
  for (const combatant of units) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant })).state;
  return s;
}

/** Every placed token's resolved art, off the board's debug seam. */
async function tokenArt(page: Page): Promise<Record<string, Art>> {
  return page.evaluate(() => window.__combatBoardDebug?.getTokenArt() ?? {});
}

/** Poll until `id` resolves to `tier`/`url` and, for an image tier, its texture has decoded onto the board. */
async function expectArt(page: Page, id: string, want: { tier: string; url: string | null }): Promise<void> {
  let last: Art | undefined;
  await waitFor(
    async () => {
      last = (await tokenArt(page))[id];
      return last !== undefined && last.tier === want.tier && last.url === want.url && (want.url === null || last.loaded);
    },
    `${id} draws tier ${want.tier} (${want.url ?? "no image"})${want.url ? ", decoded" : ""}`,
    { timeoutMs: 15000 },
  ).catch((e: unknown) => {
    throw new Error(`${String(e)} — last read: ${JSON.stringify(last)}`);
  });
  expect(last).toMatchObject({ tier: want.tier, url: want.url });
  if (want.url === null) expect(last!.loaded).toBe(false);
}

async function openAsGm(page: Page, stack: Stack): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsGm(page, stack.frontendUrl);
  await gotoStage(page, stack, ENC);
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
}

describe.skipIf(chrome === null)("COMBAT.app board token art (token-art Phases 1-3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, roster(), {
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
    });
    for (const f of UPLOAD_FILES) {
      const dest = uploadFilePath(stack.uploadsDir, { category: f.category, id: f.id, ext: "png" });
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(resolve(import.meta.dir, f.from), dest);
    }
  }, 300000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  }, 60000);

  test("the GM's board draws every rung of the ladder, each image tier decoded", async () => {
    const page = await stack.newPage();
    await openAsGm(page, stack);
    await expectArt(page, "t-upload", { tier: "mech-upload", url: MECH_UPLOAD });
    await expectArt(page, "t-chassis", { tier: "chassis-token", url: "/tokens/mf_blackbeard.png" });
    await expectArt(page, "t-boxart", { tier: "box-art", url: "/frames/mf_atlas.png" });
    await expectArt(page, "t-everest", { tier: "box-art", url: "/frames/mf_standard_pattern_i_everest.png" });
    await expectArt(page, "t-pilot", { tier: "pilot-portrait", url: PILOT_UPLOAD });
    await expectArt(page, "t-npc", { tier: "generic", url: null });
    // The GM sees through every mask: the masked hostile wears its GM-set image here.
    await expectArt(page, "t-masked", { tier: "gm-set", url: GM_SET });
    await expectArt(page, "t-shown", { tier: "gm-set", url: GM_SET });
  }, 60000);

  test("set_token_image repaints the GM's open board live, and clearing it falls back", async () => {
    const page = await stack.newPage();
    await openAsGm(page, stack);
    await expectArt(page, "t-npc", { tier: "generic", url: null });

    const room = stack.world.resolveEncounter(ENC);
    room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "set_token_image", actorId: "gm", combatantId: "t-npc", image: GM_SET_LIVE } });
    await waitFor(() => room.state.combatants["t-npc"]?.tokenImage === GM_SET_LIVE, "the server holds the GM-set image", { timeoutMs: 8000 });
    await expectArt(page, "t-npc", { tier: "gm-set", url: GM_SET_LIVE });

    room.handle("gm", { type: "encounter_command", seq: 2, command: { type: "set_token_image", actorId: "gm", combatantId: "t-npc" } });
    await waitFor(() => room.state.combatants["t-npc"]?.tokenImage === undefined, "the server cleared the GM-set image", { timeoutMs: 8000 });
    await expectArt(page, "t-npc", { tier: "generic", url: null });
  }, 60000);

  test("a player sees the masked hostile as a bare silhouette, and the disclosed one's GM-set image", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: `Select pilot ${CALLSIGN}` }).click();
    await joinLiveCombat(page);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 15000 });
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });

    // The window: the fully-disclosed hostile beside it DOES show its GM-set image to this player,
    // so the masked one's null below is the mask's doing, not an image that never loads here.
    await expectArt(page, "t-shown", { tier: "gm-set", url: GM_SET });
    await expectArt(page, "t-masked", { tier: "masked", url: null });
    // The player's own units keep their art.
    await expectArt(page, "t-upload", { tier: "mech-upload", url: MECH_UPLOAD });
  }, 90000);
});
