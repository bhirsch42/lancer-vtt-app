/**
 * PIN — every pack's committed `sidecar/` is exactly what `lvtt pack build` produces from its
 * source (`decisions/0181`). Editing an entry without rebuilding, or hand-editing the sidecar,
 * turns this red. Also covers the build's refusals and its pruning.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPack, writeBuiltSidecar, SIDECAR_DIR } from "./pack-cli";
import { readSidecarDir } from "./sidecar";
import type { OverlayEntry, PackDefinition } from "@lancer-vtt/rules";

const PACKS_DIR = join(import.meta.dir, "../../packs");

async function packDirs(): Promise<string[]> {
  const names = (await readdir(PACKS_DIR)).sort();
  return names.map((n) => join(PACKS_DIR, n)).filter((d) => existsSync(join(d, "pack.ts")));
}

describe("pack sidecars are fresh (pin)", async () => {
  const dirs = await packDirs();

  test("both packs are covered", () => {
    expect(dirs.map((d) => d.split("/").at(-1))).toEqual(["core-rulebook", "session-one"]);
  });

  for (const dir of dirs) {
    test(`${dir.split("/").at(-1)}: committed sidecar == built sidecar`, async () => {
      const built = await buildPack(dir);
      expect(built.errors).toEqual([]);
      const committed = await readSidecarDir(join(dir, SIDECAR_DIR));
      expect(Object.keys(committed).sort()).toEqual(Object.keys(built.files).sort());
      const stale = Object.keys(built.files).filter((p) => committed[p] !== built.files[p]);
      // A failure here means: run `lvtt pack build <packdir>` and commit the sidecar.
      expect(stale).toEqual([]);
    });

    test(`${dir.split("/").at(-1)}: pack.ts lists every entry module`, async () => {
      // An entry module pack.ts forgets to import never reaches the sidecar, silently.
      const def = ((await import(join(dir, "pack.ts"))) as { default: PackDefinition }).default;
      const listed = new Set(def.entries.map((e) => e.id));
      const unlisted: string[] = [];
      for (const rel of new Bun.Glob("entries/*/*.ts").scanSync({ cwd: dir })) {
        if (rel.endsWith(".test.ts") || rel.startsWith("entries/_")) continue;
        const mod = ((await import(join(dir, rel))) as { default: OverlayEntry | OverlayEntry[] }).default;
        for (const e of [mod].flat()) if (!listed.has(e.id)) unlisted.push(`${rel}: ${e.id}`);
      }
      expect(unlisted).toEqual([]);
    });
  }
});

describe("pack build", () => {
  async function scratchPack(entries: unknown[]): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-pack-build-"));
    // A literal PackDefinition: a temp dir can't resolve @lancer-vtt/rules to call definePack.
    await writeFile(join(dir, "pack.ts"), `export default ${JSON.stringify({ meta: { id: "t", enriches: "T" }, entries })};\n`);
    return dir;
  }

  test("builds one overlay file per entry plus the manifest", async () => {
    const dir = await scratchPack([{ id: "a", effects: [] }, { id: "b", effects: [] }]);
    const r = await buildPack(dir);
    expect(r.errors).toEqual([]);
    expect(Object.keys(r.files).sort()).toEqual(["manifest.json", "overlay/a.json", "overlay/b.json"]);
    await rm(dir, { recursive: true });
  });

  test("refuses a duplicate id", async () => {
    const dir = await scratchPack([{ id: "a", effects: [] }, { id: "a", effects: [] }]);
    const r = await buildPack(dir);
    expect(r.files).toEqual({});
    expect(r.errors).toEqual([`duplicate entry id "a"`]);
    await rm(dir, { recursive: true });
  });

  test("refuses a schema-invalid entry", async () => {
    const dir = await scratchPack([{ id: "a", effects: [{ kind: "not-a-kind" }] }]);
    const r = await buildPack(dir);
    expect(r.files).toEqual({});
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toStartWith("a: schema:");
    await rm(dir, { recursive: true });
  });

  test("writing prunes overlay files the build no longer produces", async () => {
    const dir = await scratchPack([{ id: "a", effects: [] }]);
    await mkdir(join(dir, SIDECAR_DIR, "overlay"), { recursive: true });
    await writeFile(join(dir, SIDECAR_DIR, "overlay", "gone.json"), "{}");
    const pruned = await writeBuiltSidecar(dir, (await buildPack(dir)).files);
    expect(pruned).toEqual(["overlay/gone.json"]);
    expect((await readdir(join(dir, SIDECAR_DIR, "overlay"))).sort()).toEqual(["a.json"]);
    await rm(dir, { recursive: true });
  });
});
