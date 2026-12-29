/**
 * `fetchWorldOverlay` — the overlay `encounter add`'s mech path hands `spawnMech`
 * (`projects/cli-spawn-overlay-threading.md` 1.3). A stub server serves the SHIPPED
 * core-rulebook sidecar over the real `GET /api/world/sidecars` shape, and the overlay it
 * yields must freeze Custom Paint Job's authored `limitedUses` cap on a real Everest carrier.
 * Without an overlay the record is absent: the gap the CLI had before this project.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { findAffordance, type PilotData } from "@lancer-vtt/domain";
import { spawnMech, type LoadedOverlay } from "@lancer-vtt/rules";
import { WORLD_SIDECARS_PATH, type WorldSidecarsResponse } from "@lancer-vtt/shared";
import { fetchWorldOverlay } from "./encounter-verb-context";
import { readSidecarDir } from "./sidecar";

const PAINT_JOB_ACTION = "ms_custom_paint_job:0";
const compendium = loadCoreCompendium();

const carrier: PilotData = {
  id: "p1",
  callsign: "ACE",
  name: "Ace",
  level: 0,
  mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
  skills: {},
  talents: {},
  licenses: [],
  coreBonuses: [],
  gear: [],
  printedMechs: {},
  mechs: [{ id: "m1", name: "Survivor", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: ["ms_custom_paint_job"] }] }],
  owner: "gm",
};

function spawnCarrier(overlay?: LoadedOverlay) {
  const r = spawnMech({ combatantId: "hero", pilotData: carrier, mechIdx: 0, compendium, ...(overlay ? { overlay } : {}) });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

let server: ReturnType<typeof Bun.serve>;
let status = 200;
beforeAll(async () => {
  const files = await readSidecarDir(join(import.meta.dir, "../../packs/core-rulebook/sidecar"));
  const body: WorldSidecarsResponse = { sidecars: [{ name: "core-rulebook", files }] } as WorldSidecarsResponse;
  server = Bun.serve({
    port: 0,
    fetch: (req) => (new URL(req.url).pathname === WORLD_SIDECARS_PATH && status === 200 ? Response.json(body) : new Response("nope", { status: status === 200 ? 404 : status })),
  });
});
afterAll(() => server.stop(true));

const wsUrl = () => `ws://localhost:${server.port}/ws/encounter`;

describe("fetchWorldOverlay → spawnMech (the `encounter add` mech path)", () => {
  test("the world's sidecars freeze Custom Paint Job's cap on the spawned carrier", async () => {
    status = 200;
    const overlay = await fetchWorldOverlay({ url: wsUrl() });
    if (!overlay.ok) throw new Error(overlay.error);
    expect(findAffordance(spawnCarrier(overlay.value).base.affordances, PAINT_JOB_ACTION)?.limited).toEqual({ max: 1 });
  });

  test("without an overlay the record is absent (the pre-threading CLI spawn)", () => {
    expect(findAffordance(spawnCarrier().base.affordances, PAINT_JOB_ACTION)).toBeUndefined();
  });

  test("a failed sidecar fetch is an error carrying the HTTP status, never a bare seed overlay", async () => {
    status = 503;
    expect(await fetchWorldOverlay({ url: wsUrl() })).toEqual({ ok: false, error: "the server's sidecars returned 503" });
  });
});
