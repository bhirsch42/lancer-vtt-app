/**
 * `build-lcp.ts` — pack `content/*.json` into `session-one.lcp`.
 *
 * An `.lcp` is just a ZIP of `lcp_manifest.json` plus one JSON file per item type
 * (`npc_classes.json`, `npc_features.json`, …) named per `ITEM_SCHEMAS[type].file`.
 * `@lancer-vtt/compendium` ships readers only (`zipToRawPack` and friends) and no
 * writer, so this is the writer — a small, single-purpose build step, not a new
 * subsystem.
 *
 * **`content/` is the source of truth; the `.lcp` is a build artifact.** The repo's
 * `.gitignore` excludes `*.lcp` (GM packs are paid third-party content and are never
 * committed), so the archive is deliberately NOT tracked — the tracked source is the
 * plain JSON beside it, and this script reproduces the archive from it on demand.
 * `scripts/deploy.sh` runs this before it ships.
 *
 * **The build verifies itself through the PRODUCTION reader.** Writing a zip and
 * eyeballing its entries proves nothing about whether the app can ingest it, so after
 * zipping we read the bytes straight back through `zipToRawPack` — the exact function
 * the server's boot path and the CLI's `loadWorldPacks` call — then through `parsePack`,
 * which is where every schema check actually lives. A pack that zips but doesn't
 * round-trip fails the build loudly rather than shipping and blanking at boot.
 *
 * Usage:
 *   bun run packs/session-one/scripts/build-lcp.ts            build + verify
 *   bun run packs/session-one/scripts/build-lcp.ts --check    verify only; write nothing
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { zipToRawPack, parsePack, ITEM_SCHEMAS, ITEM_TYPES } from "@lancer-vtt/compendium";
import { errorMessage, parseJson  } from "@lancer-vtt/shared";

const PACK_DIR = join(import.meta.dir, "..");
const CONTENT_DIR = join(PACK_DIR, "content");
const OUT_PATH = join(PACK_DIR, "session-one.lcp");
const MANIFEST_FILE = "lcp_manifest.json";

/** Every filename an `.lcp` member is allowed to have: the manifest + the per-type item files. */
const ALLOWED_MEMBERS = new Set<string>([
  MANIFEST_FILE,
  ...ITEM_TYPES.map((t) => ITEM_SCHEMAS[t].file),
]);

function die(message: string): never {
  console.error(`build-lcp: ${message}`);
  process.exit(1);
}

/**
 * Read `content/` into the zip's member map, rejecting anything that isn't a filename
 * the reader recognizes. A stray/misspelled member (`npc_class.json` for
 * `npc_classes.json`) is silently IGNORED by `lcpZipToRawPack` — it skips unrecognized
 * names — so the content would just vanish. Catching it here turns a silent content
 * drop into a build failure.
 */
async function readContent(): Promise<Record<string, Uint8Array>> {
  let names: string[];
  try {
    names = await readdir(CONTENT_DIR);
  } catch {
    return die(`no content dir at ${CONTENT_DIR}`);
  }
  const jsons = names.filter((n) => n.toLowerCase().endsWith(".json")).sort();
  if (jsons.length === 0) die(`no *.json files in ${CONTENT_DIR}`);

  const members: Record<string, Uint8Array> = {};
  for (const name of jsons) {
    if (!ALLOWED_MEMBERS.has(name)) {
      die(
        `"${name}" is not a filename the .lcp reader recognizes — it would be silently ` +
          `dropped. Expected one of: ${[...ALLOWED_MEMBERS].sort().join(", ")}`,
      );
    }
    const text = await Bun.file(join(CONTENT_DIR, name)).text();
    const parsed = parseJson<unknown>(text);
    if (!parsed.ok) die(`${name} is not valid JSON: ${parsed.error}`);
    members[name] = strToU8(text);
  }
  if (members[MANIFEST_FILE] === undefined) die(`content/ is missing ${MANIFEST_FILE}`);
  return members;
}

/**
 * Round-trip the built bytes through the production ingest path and report what came
 * out. Throws (via `die`) on anything the real readers reject.
 */
function verify(bytes: Uint8Array): void {
  let raw;
  try {
    // The exact entry point `loadWorldPacks`/the server boot path use.
    raw = zipToRawPack(bytes, (msg) => die(`reader notice (treated as fatal here): ${msg}`));
  } catch (err) {
    die(`built archive failed to read back: ${errorMessage(err)}`);
  }
  let pack;
  try {
    pack = parsePack(raw);
  } catch (err) {
    die(`built archive failed schema validation: ${errorMessage(err)}`);
  }

  const counts = ITEM_TYPES.map((t) => [t, pack.items[t]?.length ?? 0] as const).filter(
    ([, n]) => n > 0,
  );
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  if (total === 0) die("built archive round-tripped to ZERO items");

  console.log(`build-lcp: round-trip OK via zipToRawPack + parsePack`);
  console.log(`build-lcp:   pack id  ${pack.id}`);
  for (const [type, n] of counts) console.log(`build-lcp:   ${type.padEnd(14)} ${n}`);
  console.log(`build-lcp:   ${total} item(s) total`);
}

const checkOnly = process.argv.includes("--check");

/**
 * A fixed member timestamp so the same content always produces byte-identical output —
 * a rebuild that changed nothing shouldn't look like a change to rsync or to a hash.
 *
 * ZIP's DOS timestamp only spans 1980-2099 and fflate hard-errors outside it, so this
 * can't be the epoch. It's also deliberately **mid-year and midday UTC**: fflate reads
 * the year back with local-time `getFullYear()`, so a `1980-01-01T00:00:00Z` constant
 * would fall to 1979 (and throw) on any machine west of UTC.
 */
const FIXED_MTIME = "1980-06-01T12:00:00Z";

const members = await readContent();
const bytes = zipSync(members, { level: 9, mtime: FIXED_MTIME });

verify(bytes);

if (checkOnly) {
  console.log("build-lcp: --check, wrote nothing");
} else {
  await Bun.write(OUT_PATH, bytes);
  console.log(`build-lcp: wrote ${OUT_PATH} (${bytes.length} bytes)`);
}
