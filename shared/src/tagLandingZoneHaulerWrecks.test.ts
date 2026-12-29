/**
 * `scripts/tag-landing-zone-hauler-wrecks.ts` — the one-shot migration that tags landing-zone's
 * three plain hauler wrecks as `hauler-wreck` catalogue assets, so the Terraforming rig removes
 * them (`terraformer-clears-assets`). It lives here because `scripts/` is in no test shard. The
 * fixture is an encounter in miniature with the live wrecks' shape; no prod data.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyEncounter, loadEncounter } from "../../packages/domain/src/encounter/migrate";
import { serverHoldingWorld, tagHaulerWrecks } from "../../scripts/tag-landing-zone-hauler-wrecks";

type Obj = Record<string, any>;

function wreck(id: string, destroyed = false): Obj {
  return {
    id,
    kind: "object",
    name: "Hauler Wreck",
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, destructionOutcome: "destroyOutright", allegiance: "npc", objectProfile: { cover: "hard", blocksMovement: false, moveCost: 2 } },
    current: { hp: destroyed ? 0 : 5 },
    statuses: destroyed ? [{ name: "Destroyed", expiry: { kind: "scene" } }] : [],
    pos: { grid: "square", x: 3, y: Number(id.slice(-1)) },
    controllerSlotId: null,
  };
}

function file(extra: Record<string, Obj> = {}): Obj {
  const state: Obj = { ...emptyEncounter("landing-zone", "landing-zone", "2d-square"), mapRadius: 20 };
  const combatants = { "wreck-1": wreck("wreck-1", true), "wreck-2": wreck("wreck-2"), "wreck-3": wreck("wreck-3"), ...extra };
  return { state: { ...state, combatants, order: Object.keys(combatants) } };
}

describe("tagHaulerWrecks", () => {
  test("tags exactly the three wrecks, Destroyed one included, and nothing else changes", () => {
    const before = file({ "wave-goliath:wreck": { ...wreck("wave-goliath:wreck"), name: "Goliath Wreck" } });
    const r = tagHaulerWrecks(before);
    if (r.kind !== "tagged") throw new Error(JSON.stringify(r));
    expect(r.tagged).toEqual(["wreck-1", "wreck-2", "wreck-3"]);
    const after = r.file.state.combatants as Obj;
    for (const id of ["wreck-1", "wreck-2", "wreck-3"]) expect(after[id]).toEqual({ ...before.state.combatants[id], assetId: "hauler-wreck" });
    expect(after["wave-goliath:wreck"]).toEqual(before.state.combatants["wave-goliath:wreck"]);
    expect({ ...r.file.state, combatants: undefined }).toEqual({ ...before.state, combatants: undefined });
    const loaded = loadEncounter(r.file.state, "landing-zone");
    expect(loaded.ok && loaded.value.combatants["wreck-1"]!.statuses.map((s) => s.name)).toEqual(["Destroyed"]);
  });

  test("is idempotent: a migrated file is reported as already done", () => {
    const r = tagHaulerWrecks(file());
    if (r.kind !== "tagged") throw new Error("expected tagged");
    expect(tagHaulerWrecks(r.file)).toEqual({ kind: "already" });
  });

  test("a half-migrated file tags only what is missing", () => {
    const f = file({ "wreck-2": { ...wreck("wreck-2"), assetId: "hauler-wreck" } });
    const r = tagHaulerWrecks(f);
    expect(r.kind === "tagged" && r.tagged).toEqual(["wreck-1", "wreck-3"]);
  });

  test("refuses anything unexpected, naming each problem", () => {
    const { "wreck-3": _gone, ...rest } = file().state.combatants;
    const cases: [Obj, string][] = [
      [{ ...file(), state: { ...file().state, combatants: rest } }, "wreck-3: missing"],
      [file({ "wreck-2": { ...wreck("wreck-2"), name: "Crate" } }), `wreck-2: name is "Crate"`],
      [file({ "wreck-2": { ...wreck("wreck-2"), assetId: "scale-tree" } }), `wreck-2: already carries assetId "scale-tree"`],
      [file({ "wreck-2": { ...wreck("wreck-2"), base: { ...wreck("wreck-2").base, objectProfile: { cover: "soft" } } } }), "wreck-2: objectProfile is"],
      [file({ "wreck-4": wreck("wreck-4") }), `wreck-4: an unexpected combatant named "Hauler Wreck"`],
      [{ nope: true }, "not an encounter snapshot"],
    ];
    for (const [input, message] of cases) {
      const r = tagHaulerWrecks(input);
      expect(r.kind).toBe("refused");
      expect(r.kind === "refused" && r.errors.join("\n")).toContain(message);
    }
  });
});

describe("serverHoldingWorld", () => {
  test("a folder no server names is free", () => {
    expect(serverHoldingWorld(realpathSync(mkdtempSync(join(tmpdir(), "lvtt-tag-")))).filter((r) => !r.includes("can't be read"))).toEqual([]);
  });

  test("a backend booted on the folder holds it", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lvtt-tag-")));
    // A stand-in whose command line and environment look like a backend on that world.
    const fake = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 20000)", "backend/src/index.ts"], { env: { ...process.env, LVTT_WORLD: dir } });
    try {
      await Bun.sleep(300);
      expect(serverHoldingWorld(dir).some((r) => r.includes(`pid ${fake.pid}`))).toBe(true);
    } finally {
      fake.kill();
    }
  });
});
