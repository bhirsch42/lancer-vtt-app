/**
 * NPC field inventory — every distinct key present across every `npc_class` /
 * `npc_template` / `npc_feature` record in the two shipped NPC packs, reported
 * PER PACK so the v2/v3 divergence is visible rather than averaged away.
 *
 * Why it exists: `packages/compendium/src/schemas.ts` is `.passthrough()` for
 * every NPC type, so a field's absence from a schema says nothing about whether
 * the data carries it. The only honest inventory is one taken off the real
 * records. `projects/npc-compendium-rendering/fields.md` is the write-up this
 * generates, and it is the definition of "NPC record parity" for that project.
 *
 * Run:  bun scripts/npc-field-inventory.ts [--json]
 *
 * Reads the tracked fixtures (`packages/compendium/test/fixtures/*.lcp`), which
 * are byte-identical to the developer's live `world/packs/` copies.
 *
 * ONE CAVEAT on reading the output: it inventories POST-ingest records, so a v3
 * class/template shows `base_features`/`optional_features` at 33/33 even though
 * the v3 archive carries neither — `v3ZipToRawPack`'s `linkV3Features` derives
 * them from the features' own `origin`/`base`. Those two rows are marked DERIVED.
 * Every other row is a key the archive genuinely carries.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPackFromZip } from "../packages/compendium/src/index";

const FIXTURES = join(import.meta.dir, "..", "packages", "compendium", "test", "fixtures");
const PACKS = [
  { label: "v2", file: "lancer-core-npcs-v2.lcp" },
  { label: "v3", file: "lancer-npc-data-v3.lcp" },
] as const;
const TYPES = ["npc_class", "npc_template", "npc_feature"] as const;

type Cell = { count: number; types: Set<string>; sample: unknown };
/** `<item type>` -> `<dotted key path>` -> `<pack label>` -> cell. */
const table = new Map<string, Map<string, Map<string, Cell>>>();

/** A compact runtime type name — arrays report their element shape, so `damage` reads `array<object>`. */
function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) {
    const inner = [...new Set(v.map(typeName))].sort().join("|");
    return `array<${inner || "empty"}>`;
  }
  return typeof v;
}

function record(itemType: string, path: string, pack: string, value: unknown): void {
  const byPath = table.get(itemType) ?? new Map();
  table.set(itemType, byPath);
  const byPack = byPath.get(path) ?? new Map();
  byPath.set(path, byPack);
  const cell = byPack.get(pack) ?? { count: 0, types: new Set<string>(), sample: value };
  cell.count += 1;
  cell.types.add(typeName(value));
  byPack.set(pack, cell);
}

/**
 * Walk one record, recording every key path. Recurses into plain objects and into
 * arrays OF objects (so `actions[].detail` and `damage[].type` are inventoried as
 * their own fields — the v3 tail Phases 3-4 have to render lives down there, and a
 * top-level-only sweep would report `actions` as one opaque key).
 */
function walk(itemType: string, pack: string, value: unknown, prefix: string, depth: number): void {
  if (depth > 3 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const el of value) walk(itemType, pack, el, `${prefix}[]`, depth);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix === "" ? k : `${prefix}.${k}`;
    record(itemType, path, pack, v);
    walk(itemType, pack, v, path, depth + 1);
  }
}

const totals = new Map<string, Map<string, number>>();
for (const { label, file } of PACKS) {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, file))));
  for (const t of TYPES) {
    const items = pack.items[t] as unknown[];
    const byType = totals.get(t) ?? new Map<string, number>();
    byType.set(label, items.length);
    totals.set(t, byType);
    for (const item of items) walk(t, label, item, "", 0);
  }
}

function sampleText(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  const one = (s ?? "undefined").replace(/\s+/g, " ");
  return one.length > 90 ? `${one.slice(0, 87)}…` : one;
}

if (process.argv.includes("--json")) {
  const out: Record<string, unknown> = {};
  for (const [t, byPath] of table) {
    out[t] = Object.fromEntries(
      [...byPath].map(([path, byPack]) => [
        path,
        Object.fromEntries([...byPack].map(([p, c]) => [p, { count: c.count, types: [...c.types] }])),
      ]),
    );
  }
  console.log(JSON.stringify(out, null, 2));
} else {
  for (const t of TYPES) {
    const byType = totals.get(t)!;
    console.log(`\n=== ${t}  (v2: ${byType.get("v2")} records, v3: ${byType.get("v3")} records)`);
    const byPath = table.get(t)!;
    const paths = [...byPath.keys()].sort();
    console.log(`${"field".padEnd(34)} ${"v2".padEnd(16)} ${"v3".padEnd(16)} types / sample`);
    for (const path of paths) {
      const byPack = byPath.get(path)!;
      const v2 = byPack.get("v2");
      const v3 = byPack.get("v3");
      const cell = (c: Cell | undefined, total: number): string => (c ? `${c.count}/${total}` : "—");
      const types = [...new Set([...(v2?.types ?? []), ...(v3?.types ?? [])])].sort().join(" | ");
      // See the header caveat: these two are reconstructed at ingest for v3, not carried.
      const derived = t !== "npc_feature" && (path === "base_features" || path === "optional_features") ? " [v3 DERIVED at ingest]" : "";
      console.log(
        `${path.padEnd(34)} ${cell(v2, byType.get("v2")!).padEnd(16)} ${cell(v3, byType.get("v3")!).padEnd(16)} ${types}${derived}   e.g. ${sampleText((v3 ?? v2)?.sample)}`,
      );
    }
  }
}
