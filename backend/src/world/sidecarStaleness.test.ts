/**
 * The boot staleness check against the REAL repo packs and a throwaway world. The first case is the
 * terraformer break (`projects/terraformer-tiles-fix.md`): a world whose session-one copy predates
 * the `on: "start_turn"` rename loses Terraforming Treads at the schema gate, and the check must
 * name the pack and its restage command.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSidecar, type SidecarFiles } from "@lancer-vtt/rules";
import { InMemoryWorldStore } from "./memoryStore";
import { WorldRooms } from "./rooms";
import { staleSidecarWarning, staleWorldSidecars } from "./sidecarStaleness";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

/** Terraforming Treads as staged before ad299b14 renamed the turn-start trigger. */
const PRE_RENAME_TREADS = {
  effects: [
    {
      condition: { op: "not", pred: { op: "has_status", status: "Terraforming", who: "self" } },
      effect: [{ op: "add_status", status: "Terraforming", target: "self", until: { kind: "until_removed" } }],
      kind: "triggered",
      match: { edge: "start", family: "turn" },
      on: "turn",
    },
  ],
  id: "npcf_terraforming_treads",
};

let world: string;

beforeEach(async () => {
  world = await mkdtemp(join(tmpdir(), "lvtt-stale-"));
});

afterEach(async () => {
  await rm(world, { recursive: true, force: true });
});

/** Stage `pack`'s authored sidecar into the world, as the staging scripts do. */
async function stage(pack: string): Promise<string> {
  const dir = join(world, "sidecars", pack);
  await mkdir(join(world, "sidecars"), { recursive: true });
  await cp(join(REPO_ROOT, "packs", pack, "sidecar"), dir, { recursive: true });
  return dir;
}

async function readFiles(dir: string): Promise<SidecarFiles> {
  const files: SidecarFiles = { "manifest.json": await readFile(join(dir, "manifest.json"), "utf8") };
  for (const name of await readdir(join(dir, "overlay"))) files[`overlay/${name}`] = await readFile(join(dir, "overlay", name), "utf8");
  return files;
}

describe("staleWorldSidecars", () => {
  test("a session-one copy from before the start_turn rename is named, with its restage command", async () => {
    const dir = await stage("session-one");
    await writeFile(join(dir, "overlay", "npcf_terraforming_treads.json"), JSON.stringify(PRE_RENAME_TREADS, null, 2));

    // The consequence: the treads fail the schema gate, so nothing ever grants Terraforming.
    expect(parseSidecar(await readFiles(dir)).rejected.map((r) => r.id)).toEqual(["npcf_terraforming_treads"]);

    const stale = await staleWorldSidecars(REPO_ROOT, world);
    expect(stale).toEqual([{ name: "session-one", restage: `packs/session-one/scripts/stage-into-world.sh ${world}` }]);
    const warning = staleSidecarWarning(stale)!;
    expect(warning).toContain("session-one");
    expect(warning).toContain(`packs/session-one/scripts/stage-into-world.sh ${world}`);
  });

  test("freshly staged copies are current", async () => {
    await stage("session-one");
    await stage("core-rulebook");
    expect(await staleWorldSidecars(REPO_ROOT, world)).toEqual([]);
    expect(staleSidecarWarning([])).toBeNull();
  });

  test("an extra or missing overlay file is stale; a pack with no staging script restages by copy", async () => {
    const dir = await stage("core-rulebook");
    await writeFile(join(dir, "overlay", "retired_entry.json"), "{}");
    const target = join(world, "sidecars", "core-rulebook");
    expect(await staleWorldSidecars(REPO_ROOT, world)).toEqual([
      { name: "core-rulebook", restage: `rm -rf ${target} && cp -R packs/core-rulebook/sidecar ${target}` },
    ]);
  });

  test("a world that holds no copy of a pack is not stale", async () => {
    expect(await staleWorldSidecars(REPO_ROOT, world)).toEqual([]);
  });

  test("a repo with no packs/ (a deployed box) reports nothing", async () => {
    await stage("session-one");
    expect(await staleWorldSidecars(join(world, "no-repo-here"), world)).toEqual([]);
  });
});

test("WorldRooms.boot carries the stale list into the sidecar load report", async () => {
  const stale = [{ name: "session-one", restage: "packs/session-one/scripts/stage-into-world.sh /w" }];
  const rooms = await WorldRooms.boot(new InMemoryWorldStore(), { staleSidecars: stale });
  expect(rooms.sidecarLoadReport.stale).toEqual(stale);
  expect((await WorldRooms.boot(new InMemoryWorldStore())).sidecarLoadReport.stale).toEqual([]);
});
