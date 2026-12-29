/**
 * The CLI's **compendium-resolution** helpers — the local content layer every
 * `lvtt` participant shares. The CLI is a ws client of the authoritative server, but the
 * compendium is resolved **locally** by every participant for determinism: it is never stored in
 * any file and never travels the wire — only the room's `packs` are advertised.
 *
 * The Compendium ctx is built in-process via `loadCoreCompendium()` and injected at
 * the `applyRoster` call site like a db handle. `select_frame` /
 * `equip_weapon` need it or they hard-reject; raw-only commands ignore it.
 * The ws roster/game drivers and the encounter CLI's spawn path all rely on these
 * helpers to resolve the same packs the server serves.
 */
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { Compendium, loadCoreCompendium, loadPackFromZip, type Pack } from "@lancer-vtt/compendium";
import { errorMessage, type PackRef  } from "@lancer-vtt/shared";

/**
 * The compendium loaded once per CLI process and injected into the reducer ctx.
 * Every participant (here, just this process) loads the *same* packs, which is
 * what keeps the reference-dependent rules deterministic.
 */
export function buildCompendium(extraPacks: Pack[] = []): Compendium {
  return loadCoreCompendium(extraPacks);
}

/**
 * Resolve the GM world-packs directory the CLI loads NPC (and other GM-supplied)
 * content from. Precedence: explicit `--packs` flag → `<LVTT_WORLD>/packs` →
 * `undefined` (no packs dir — core/long-rim only). Mirrors the server's
 * `<world>/packs/` convention so the CLI's spawn compendium resolves the SAME NPC
 * ids the server serves to every client.
 */
export function resolvePacksDir(
  flagPath: string | undefined,
  env: Record<string, string | undefined>,
): string | undefined {
  if (flagPath !== undefined) return flagPath;
  if (env.LVTT_WORLD) return join(env.LVTT_WORLD, "packs");
  return undefined;
}

/**
 * Load every `<dir>/*.lcp` into validated {@link Pack}s, sorted by filename
 * (later-pack-wins on id collisions, matching the server's `readPacks`). An
 * absent dir → `[]` (no GM content). A pack that fails to parse is skipped with a
 * warning (never fatal — the same broken-pack tolerance the server boot uses), so
 * one bad file can't sink a spawn.
 */
export async function loadWorldPacks(dir: string | undefined): Promise<Pack[]> {
  if (dir === undefined) return [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return []; // no packs/ dir — a world with no GM-supplied content packs
  }
  const lcps = names.filter((n) => n.toLowerCase().endsWith(".lcp")).sort();
  const packs: Pack[] = [];
  for (const name of lcps) {
    const path = join(dir, name);
    try {
      const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
      packs.push(loadPackFromZip(bytes));
    } catch (err) {
      console.warn(`lvtt: world pack "${name}" failed to load and was skipped: ${errorMessage(err)}`);
    }
  }
  return packs;
}

/** The pack set the roster resolves against — the join-handshake advertise shape. */
export function rosterPacks(compendium: Compendium): PackRef[] {
  return compendium.packs.map((p) => ({ id: p.id, version: p.manifest.version }));
}
