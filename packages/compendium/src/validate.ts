/**
 * Runnable validation: load BOTH bundled base packs (`@massif/lancer-data` +
 * `@massif/long-rim-data`) through the schemas, print per-type counts, confirm
 * `getById` resolves ids from each base pack, and demo the missing-content
 * detector throwing on an unloaded id.
 *
 *   bun run --filter @lancer-vtt/compendium validate
 *   # or from packages/compendium:  bun run validate
 */
import { ITEM_TYPES } from "./schemas";
import { MissingContentError, loadBasePacks, loadCoreCompendium, requireById } from "./index";

const compendium = loadCoreCompendium();

console.log("Loaded base packs through @lancer-vtt/compendium:");
for (const p of loadBasePacks()) console.log(`  - ${p.id}`);
console.log("\nPer-type counts (core + Long Rim merged):");
let total = 0;
for (const type of ITEM_TYPES) {
  const n = compendium.count(type);
  total += n;
  console.log(`  ${type.padEnd(14)} ${n}`);
}
console.log(`  ${"TOTAL".padEnd(14)} ${total}\n`);

// getById against a known core id (Everest frame).
const KNOWN_FRAME = "mf_standard_pattern_i_everest";
const everest = compendium.getById("frame", KNOWN_FRAME);
if (!everest) {
  console.error(`FAIL: getById("frame", "${KNOWN_FRAME}") returned undefined`);
  process.exit(1);
}
console.log(`getById("frame", "${KNOWN_FRAME}") -> ${everest.name} (size ${everest.stats.size}, hp ${everest.stats.hp}) [core]`);

// getById against a known Long Rim id, proving the multi-base-pack merge.
const LONG_RIM_FRAME = "mf_atlas";
const atlas = compendium.getById("frame", LONG_RIM_FRAME);
if (!atlas) {
  console.error(`FAIL: getById("frame", "${LONG_RIM_FRAME}") returned undefined — Long Rim not merged`);
  process.exit(1);
}
const atlasPack = compendium.getOwned("frame", LONG_RIM_FRAME)!.packId;
console.log(`getById("frame", "${LONG_RIM_FRAME}") -> ${atlas.name} (from ${atlasPack}) [Long Rim]`);

// A miss must be undefined (what missing-content detection keys on).
const miss = compendium.getById("frame", "mf_does_not_exist");
if (miss !== undefined) {
  console.error("FAIL: getById of an absent id should be undefined");
  process.exit(1);
}
console.log('getById("frame", "mf_does_not_exist") -> undefined (as expected)');

// Missing-content detector: requireById must throw loudly on an unloaded id.
try {
  requireById({ compendium, type: "npc_class", id: "npcc_assault", context: "validate demo" });
  console.error("FAIL: requireById should have thrown for an unloaded npc_class");
  process.exit(1);
} catch (e) {
  if (!(e instanceof MissingContentError)) throw e;
  console.log(`requireById(npc_class, "npcc_assault") -> threw MissingContentError: ${e.message}`);
}

console.log("\nOK");
