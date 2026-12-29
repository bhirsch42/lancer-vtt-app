/**
 * Checks that the browser and the server WOULD reach the identical merged overlay for a sidecar
 * containing a per-entry schema rejection, by diffing a real server-side overlay against a local
 * **duplicate** of the browser's sequence.
 *
 * The parity holds **by construction**: `frontend/src/lib/compendium.ts` and
 * `backend/src/world/rooms.ts` both run the same imported `parseSidecar`/`loadSidecarChain`/
 * `mergeOverlays` pipeline from `@lancer-vtt/rules` over the same bytes (`WorldRooms.sidecarFiles()`
 * serves a validated sidecar's files UNMODIFIED — see its doc comment — so a rejected entry's raw
 * file is still part of what the browser fetches).
 *
 * **HONEST LIMIT — read before trusting this as a full parity proof.** `browserDerivedOverlay` below is
 * a **duplicate** of `useCompendium`'s fetch→parse→merge sequence, re-implemented in a plain
 * function — the real sequence lives inside a React hook (`compendium.ts`'s `useCompendium`) and
 * isn't extractable into a plain function without a refactor, which is deliberately out of scope
 * here. This test therefore does **NOT** exercise `compendium.ts` at all, and a duplicate cannot
 * notice the original sequence drifting out from under it (the same trap `frontend/e2e/harness.ts`
 * hand-rolling its own ws wiring instead of reusing the production `roomWebSocket` handler falls
 * into). `frontend/e2e/deployables.e2e.ts` is where the REAL `useCompendium` hook is actually
 * exercised end to end.
 *
 * What this test genuinely, non-tautologically proves: `sidecarFiles()` serves a sidecar's bytes
 * UNMODIFIED — a rejected entry's raw file included — which is the load-bearing precondition any
 * client-side re-derivation (real hook or this duplicate) depends on.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  parseSidecar,
  loadSidecarChain,
  mergeOverlays,
  SEED_OVERLAY,
  type SidecarFiles,
  type ParsedSidecar,
} from "@lancer-vtt/rules";
import { WorldRooms } from "../../../backend/src/world/rooms";
import { InMemoryWorldStore } from "../../../backend/src/world/memoryStore";

/** Read the tracked drifted-sidecar fixture off disk (mirrors the same helper in `sidecar.test.ts` / `sidecarRuntimeLoading.integration.test.ts`). */
function driftedFixtureFiles(): SidecarFiles {
  const dir = join(import.meta.dir, "..", "..", "..", "backend", "src", "world", "fixtures", "drifted-sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json")).sort()) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}

/**
 * A DUPLICATE of the fetch→parse→merge sequence `useCompendium` runs client-side (compendium.ts's
 * `sidecarOverlay` promise), re-implemented here without the fetch/React plumbing because the real
 * one lives inside a hook and isn't extractable without a refactor. This is NOT the production
 * code path — see the file header's "HONEST LIMIT" note before reading a pass here as proof that
 * `compendium.ts` itself is correct.
 */
function browserDerivedOverlay(sidecars: readonly { name: string; files: SidecarFiles }[]) {
  const parsed: ParsedSidecar[] = [];
  const rejectedByName: Record<string, string[]> = {};
  for (const sc of sidecars) {
    const oneSidecar = parseSidecar(sc.files);
    rejectedByName[sc.name] = oneSidecar.rejected.map((r) => r.id);
    parsed.push(oneSidecar);
  }
  return { overlay: mergeOverlays(SEED_OVERLAY, loadSidecarChain(parsed)), rejectedByName };
}

describe("D4 parity — a booted WorldRooms's merged overlay matches a DUPLICATE of the browser's sequence, for a sidecar with a rejected entry", () => {
  test("a booted WorldRooms and a local re-implementation of the browser's parse→merge sequence agree, byte-for-byte, over the drifted fixture", async () => {
    const files = driftedFixtureFiles();

    // ── server tier: a real WorldRooms.boot over the drifted fixture ──────────────────────
    const world = await WorldRooms.boot(
      InMemoryWorldStore.fixture({ sidecars: [{ name: "drifted", files }] }),
    );
    // The sidecar survives (per-entry rejection, not a whole-pack skip) and is served
    // byte-identical — see `sidecarFiles()`'s doc in `rooms.ts`.
    expect(world.sidecarFiles()).toEqual([{ name: "drifted", files }]);
    const serverOverlay = world.overlayForTest();

    // ── "browser" tier: the SAME bytes the client would have fetched over sidecarFiles(),
    //    run through a DUPLICATE of compendium.ts's parse→merge sequence — NOT compendium.ts
    //    itself (see the file header's HONEST LIMIT) ───────────────────────────────────────
    const { overlay: browserOverlay, rejectedByName } = browserDerivedOverlay(world.sidecarFiles());

    // The rejected entry is genuinely excluded on the browser side too — parity isn't vacuous.
    expect(rejectedByName["drifted"]).toEqual(["ms_pattern_a_smoke_charges"]);

    // The two tiers' merged overlays are IDENTICAL — same accepted entries (the 3 clean
    // siblings + SEED_OVERLAY's intrinsics), same absence of the rejected entry, on both sides.
    expect(browserOverlay).toEqual(serverOverlay);
    expect(browserOverlay["ms_pattern_a_smoke_charges"]).toBeUndefined();
    expect(serverOverlay["ms_pattern_a_smoke_charges"]).toBeUndefined();
    expect(browserOverlay["Argonaut Shield"]).toBeDefined();
    expect(browserOverlay["Argonaut Shield"]).toEqual(serverOverlay["Argonaut Shield"]);
  });
});
