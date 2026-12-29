/**
 * Pins the shared flow helpers `openCombat` (`steps.ts`) and `readCoreRulebookSidecar`
 * (`harness.ts`), which used to be copy-pasted into ~20 and 16 flows respectively.
 *
 * - `readCoreRulebookSidecar` returns the shipped `packs/core-rulebook/sidecar` whole: the manifest
 *   plus every `overlay/*.json`, byte-identical, in sorted order. A copy that dropped the overlay
 *   loop would boot flows against the bare `SEED_OVERLAY`, where an assertion on an authored clause
 *   can pass vacuously.
 * - `openCombat` puts the encounter on the table, then drives the navigation + board waits it
 *   documents, checked against a recording fake page and stack (no browser).
 * - No flow file defines its own `openCombat` or `readCoreRulebookSidecar` again, so the copies
 *   cannot drift back in.
 *
 * `.test.ts`, not `.e2e.ts`: runs in the ordinary frontend shard, never in the browser tier.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { readCoreRulebookSidecar } from "./harness";
import { openCombat } from "./steps";

const SIDECAR_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");

describe("readCoreRulebookSidecar", () => {
  test("returns the manifest plus every overlay entry on disk, byte-identical and sorted", () => {
    const files = readCoreRulebookSidecar();
    const overlay = readdirSync(join(SIDECAR_DIR, "overlay"))
      .filter((n) => n.endsWith(".json"))
      .sort();
    expect(overlay.length).toBeGreaterThan(0);
    expect(Object.keys(files)).toEqual(["manifest.json", ...overlay.map((n) => `overlay/${n}`)]);
    expect(files["manifest.json"]).toBe(readFileSync(join(SIDECAR_DIR, "manifest.json"), "utf8"));
    for (const name of overlay) {
      expect(files[`overlay/${name}`]).toBe(readFileSync(join(SIDECAR_DIR, "overlay", name), "utf8"));
    }
  });
});

/** A fake `Page` that records the calls `openCombat` makes, in order. */
function recordingPage(): { page: Page; calls: string[] } {
  const calls: string[] = [];
  const page = {
    goto: async (url: string) => void calls.push(`goto ${url}`),
    locator: (sel: string) => {
      const loc = { waitFor: async () => void calls.push(`waitFor ${sel}`), isVisible: async () => true, or: () => loc };
      return loc;
    },
    getByRole: () => ({ waitFor: async () => {}, isVisible: async () => false }),
    waitForFunction: async () => void calls.push("waitForFunction"),
    waitForTimeout: async (ms: number) => void calls.push(`waitForTimeout ${ms}`),
  };
  return { page: page as unknown as Page, calls };
}

/** A fake stack whose Game room records the table-scene commands `openCombat` applies. */
function recordingStack(calls: string[], table: { kind: string; encounterId?: string } = { kind: "narrative" }) {
  const state = { tableScene: table };
  return {
    frontendUrl: "http://fe",
    world: {
      game: {
        get state() {
          return state;
        },
        applyGameCommand: async (command: { type: string; scene: { kind: string; encounterId?: string } }) => {
          calls.push(`${command.type} ${command.scene.encounterId ?? command.scene.kind}`);
          state.tableScene = command.scene;
        },
      },
    },
  } as unknown as Parameters<typeof openCombat>[1];
}

describe("openCombat", () => {
  test("default: shows the encounter to the table, loads the shell, waits for the board on the stage, then settles 150ms", async () => {
    const { page, calls } = recordingPage();
    await openCombat(page, recordingStack(calls), "enc-1");
    expect(calls).toEqual(["set_table_scene enc-1", "goto http://fe/", "waitFor .shell-stage", "waitFor .combat-stage-wrap", "waitForTimeout 150"]);
  });

  test("object form: waits for the board-debug hook and honours settleMs 0", async () => {
    const { page, calls } = recordingPage();
    await openCombat(page, recordingStack(calls), { encounterId: "enc-2", boardDebug: true, settleMs: 0 });
    expect(calls).toEqual(["set_table_scene enc-2", "goto http://fe/", "waitFor .shell-stage", "waitFor .combat-stage-wrap", "waitForFunction"]);
  });

  test("an encounter already on the table is not set again", async () => {
    const { page, calls } = recordingPage();
    await openCombat(page, recordingStack(calls, { kind: "encounter", encounterId: "enc-3" }), { encounterId: "enc-3", settleMs: 0 });
    expect(calls).toEqual(["goto http://fe/", "waitFor .shell-stage", "waitFor .combat-stage-wrap"]);
  });
});

describe("no flow redefines a shared helper", () => {
  test("no e2e file other than steps.ts / harness.ts declares openCombat or readCoreRulebookSidecar", () => {
    const offenders: string[] = [];
    for (const name of readdirSync(import.meta.dir).filter((n) => n.endsWith(".ts"))) {
      if (name === "steps.ts" || name === "harness.ts") continue;
      const src = readFileSync(join(import.meta.dir, name), "utf8");
      if (/function (openCombat|readCoreRulebookSidecar)\s*\(/.test(src)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });
});
