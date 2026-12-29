/**
 * Boot-invariant *process-level* proof.
 *
 * The {@link ../boot} unit tests cover the pure helpers; this drives the **real
 * `index.ts` top-level boot** in a spawned `bun` process to prove the end-to-end
 * behavior the helpers wire into:
 *   - `LVTT_HOST_KEY=""` (a GM credential present-but-blank) → the process **exits
 *     non-zero** with the descriptive fail-to-boot error on stderr (no accidental
 *     deadlock: a server that could never admit a GM refuses to come up);
 *   - a default-key boot with **no player slots** comes up (exit 0 on a short run) and
 *     logs the loud zero-player warning — proving memory-mode dev still boots.
 *
 * Spawned with `PORT=0` so it never collides with a real server; the no-credential case
 * exits before binding anyway.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INDEX = new URL("./index.ts", import.meta.url).pathname;

/**
 * Run the server entrypoint with the given env and return its exit + captured streams. With
 * `killAfterMs`, a server that boots is killed once it prints its `listening on` line (every boot
 * log comes before it), or after `killAfterMs` if it never does. A fixed short window used to kill
 * it mid-boot on a loaded box, before "booted world folder" was printed.
 */
async function runBoot(env: Record<string, string>, killAfterMs?: number): Promise<{ code: number | null; stderr: string; stdout: string }> {
  const proc = Bun.spawn(["bun", INDEX], {
    env: { ...process.env, PORT: "0", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = { stdout: "", stderr: "" };
  const drain = async (stream: ReadableStream<Uint8Array>, key: "stdout" | "stderr"): Promise<void> => {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      out[key] += decoder.decode(r.value);
      if (killAfterMs !== undefined && out.stdout.includes("backend listening on")) proc.kill();
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (killAfterMs !== undefined) {
    timer = setTimeout(() => proc.kill(), killAfterMs);
  }
  await Promise.all([drain(proc.stdout, "stdout"), drain(proc.stderr, "stderr")]);
  const code = await proc.exited;
  if (timer !== undefined) clearTimeout(timer);
  return { code, ...out };
}

describe("server boot invariants (Decision 0016 point 4)", () => {
  test("a blank GM credential fails to boot with a descriptive error", async () => {
    const { code, stderr } = await runBoot({ LVTT_HOST_KEY: "" });
    expect(code).not.toBe(0);
    expect(stderr).toContain("refusing to boot without a GM credential");
  });

  test("default key + no player slots boots, logging the loud zero-player warning", async () => {
    // The server always boots a world folder; point it at a fresh empty temp dir so it's a
    // guaranteed zero-player world. Default host key "gm" lets the GM in, so it boots — we
    // give it a moment to print, then kill it.
    //
    // LVTT_ALLOW_SIDECARLESS=1: this world is a fresh, unseeded `mkdtempSync` dir, so under
    // the sidecarless-boot backstop it would hard-exit BEFORE ever reaching the zero-player
    // warning this test is actually about. The flag makes the world's deliberate
    // sidecarless-ness explicit rather than weakening the assertion below.
    const freshWorld = mkdtempSync(join(tmpdir(), "lvtt-bootserver-world-"));
    const { stdout, stderr } = await runBoot({ LVTT_HOST_KEY: "gm", LVTT_WORLD: freshWorld, LVTT_ALLOW_SIDECARLESS: "1" }, 15_000);
    const out = stdout + stderr;
    expect(out).toContain("no players defined");
    expect(out).toContain("lvtt game define-slot");
  });
});

describe("sidecarless-boot backstop (`prod-sidecar-delivery` D3)", () => {
  test("a fresh, unseeded LVTT_WORLD hard-exits non-zero, naming the world dir and the flag", async () => {
    const freshWorld = mkdtempSync(join(tmpdir(), "lvtt-bootserver-sidecarless-"));
    const { code, stderr } = await runBoot({ LVTT_HOST_KEY: "gm", LVTT_WORLD: freshWorld });
    expect(code).not.toBe(0);
    expect(stderr).toContain("refusing to boot");
    expect(stderr).toContain(freshWorld);
    expect(stderr).toContain("LVTT_ALLOW_SIDECARLESS");
  });

  test("the same unseeded world boots when LVTT_ALLOW_SIDECARLESS=1 is set (deliberate opt-out)", async () => {
    const freshWorld = mkdtempSync(join(tmpdir(), "lvtt-bootserver-sidecarless-allowed-"));
    const { stdout, stderr } = await runBoot(
      { LVTT_HOST_KEY: "gm", LVTT_WORLD: freshWorld, LVTT_ALLOW_SIDECARLESS: "1" },
      15_000,
    );
    const out = stdout + stderr;
    expect(out).not.toContain("refusing to boot");
    expect(out).toContain("booted world folder");
  });

  test("a world seeded with the shipped core-rulebook sidecar boots strict, no flag needed", async () => {
    // Mirrors `testWorldEnv.ts`'s copy loop exactly — the real fresh-dev-world/prod
    // bootstrapping story: the shipped sidecar pack copied into place BEFORE boot is real,
    // accepted content, so the backstop never fires.
    const seededWorld = mkdtempSync(join(tmpdir(), "lvtt-bootserver-sidecarseeded-"));
    const srcSidecarDir = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
    const dstSidecarDir = join(seededWorld, "sidecars", "core-rulebook");
    mkdirSync(join(dstSidecarDir, "overlay"), { recursive: true });
    writeFileSync(join(dstSidecarDir, "manifest.json"), readFileSync(join(srcSidecarDir, "manifest.json")));
    for (const name of readdirSync(join(srcSidecarDir, "overlay")).filter((n) => n.endsWith(".json"))) {
      writeFileSync(join(dstSidecarDir, "overlay", name), readFileSync(join(srcSidecarDir, "overlay", name)));
    }
    // `npc-features-fielded-roster` Phase 3.5+ keys `npcf_*` ids on the purchased NPC .lcp, so
    // stage the same v3 fixture every NPC-content test uses into `<world>/packs/`. This arm
    // mirrors production (which carries the pack) and keeps the accepted count at the full
    // manifest, which is what its "boots strict" claim reads. Omitting it would no longer blank
    // the sidecar — `decisions/0135`'s 2026-09-03 amendment skips unresolvable entries
    // individually — and the describe BELOW deliberately omits it to prove exactly that.
    // (Mirrors `testWorldEnv.ts`'s staging, `npcFoldedSidecarChain.integration.test.ts`'s own.)
    const srcV3Lcp = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
    const dstPacksDir = join(seededWorld, "packs");
    mkdirSync(dstPacksDir, { recursive: true });
    writeFileSync(join(dstPacksDir, "lancer-npc-data-v3.lcp"), readFileSync(srcV3Lcp));
    const { stdout, stderr } = await runBoot({ LVTT_HOST_KEY: "gm", LVTT_WORLD: seededWorld }, 15_000);
    const out = stdout + stderr;
    expect(out).not.toContain("refusing to boot");
    expect(out).toContain("booted world folder");
  });
});

describe("per-entry unresolvable-skip boot (decisions/0135's 2026-09-03 amendment)", () => {
  /**
   * The `npcf_*` ids the shipped `packs/core-rulebook/sidecar` declares, derived from its
   * `manifest.json` so a new NPC feature entry needs no edit here (roadmap
   * `npcf-id-list-single-source`). A display-name status an NPC entry plants, such as
   * `"Crush Targeting Target"`, carries no `npcf_` prefix and resolves against the base packs, so it is not in this set.
   */
  const SHIPPED_NPCF_IDS = (
    JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "manifest.json"), "utf8")) as {
      entries: string[];
    }
  ).entries
    .filter((id) => id.startsWith("npcf_"))
    .sort();

  test("shipped sidecar staged, packs/ empty, no LVTT_ALLOW_SIDECARLESS: the process boots, skips each npcf_* entry by name, and reports the summary", async () => {
    // Mirrors the "boots strict, no flag needed" arm above, MINUS staging the NPC v3 fixture —
    // this is exactly the shape that used to trip the whole-sidecar drop + the sidecarless
    // backstop (the `npc-features-fielded-roster` incident `decisions/0135`'s amendment fixes).
    const seededWorld = mkdtempSync(join(tmpdir(), "lvtt-bootserver-unresolvable-"));
    const srcSidecarDir = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
    const dstSidecarDir = join(seededWorld, "sidecars", "core-rulebook");
    mkdirSync(join(dstSidecarDir, "overlay"), { recursive: true });
    const manifestRaw = readFileSync(join(srcSidecarDir, "manifest.json"));
    writeFileSync(join(dstSidecarDir, "manifest.json"), manifestRaw);
    for (const name of readdirSync(join(srcSidecarDir, "overlay")).filter((n) => n.endsWith(".json"))) {
      writeFileSync(join(dstSidecarDir, "overlay", name), readFileSync(join(srcSidecarDir, "overlay", name)));
    }
    // Deliberately NOT staging `packs/` — no NPC `.lcp`, so every npcf_* entry is
    // unresolvable and the world's `packs/` dir stays entirely empty/absent.

    // Derive the counts from the manifest on disk rather than hard-coding a second number —
    // the shipped entry count moves as the roster lands more content (201 today).
    const total = (JSON.parse(manifestRaw.toString("utf8")) as { entries: string[] }).entries.length;
    const accepted = total - SHIPPED_NPCF_IDS.length;
    expect(SHIPPED_NPCF_IDS.length).toBeGreaterThan(0);

    const { stdout, stderr } = await runBoot({ LVTT_HOST_KEY: "gm", LVTT_WORLD: seededWorld }, 15_000);
    const out = stdout + stderr;
    expect(out).not.toContain("refusing to boot");
    expect(out).toContain("booted world folder");
    for (const id of SHIPPED_NPCF_IDS) {
      expect(stderr).toContain(`entry "${id}" references content no loaded pack provides and was skipped`);
    }
    expect(stderr).toContain(
      `${accepted} of ${total} entries accepted (${SHIPPED_NPCF_IDS.length} unresolvable, 0 schema-rejected)`,
    );
  });

  // The sidecarless-boot backstop itself is unchanged by per-entry skip and stays pinned in the
  // "sidecarless-boot backstop" describe above ("a fresh, unseeded LVTT_WORLD hard-exits
  // non-zero") — per-entry skip makes a world with SOME sidecar content tolerant of a missing
  // pack, but a world with ZERO sidecar content still refuses to boot. Not re-asserted here to
  // avoid a duplicate pin on the same claim.
});
