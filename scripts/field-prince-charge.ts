/**
 * Give the landing zone's Prince (`boss-prince`, Elite Cataphract T1) the optional feature Charge
 * (`npcf_charge_cataphract`) — a ONE-SHOT world migration. Delete it once prod has run it.
 *
 * Why it exists: the developer ruled on 2026-09-30 that the live Prince fields Charge (the Elite's
 * Specialist Kit owes him one optional feature; workspace `projects/npc-features-fielded-roster.md`
 * ^j4ru). An optional feature is frozen at spawn and no verb adds one to a spawned NPC, and
 * respawning him would lose his HP, heat, statuses and position mid-combat.
 *
 *   bun scripts/field-prince-charge.ts --world <world dir>            # dry run
 *   bun scripts/field-prince-charge.ts --world <world dir> --apply    # write
 *
 * The added fields are derived from the real spawn code, not written by hand: it spawns an Elite
 * Cataphract T1 twice against the world's own packs, once without and once with Charge, and every
 * base field that differs between the two must differ only by entries appended at the end (today:
 * `npcFeatures`, `npcFeatureEffectIds` and `affordances` each gain one Charge entry). Those
 * appended entries are appended to the Prince's own arrays; nothing he already has is rewritten.
 * His existing entries must match the charge-less spawn, allowing only fields an older freeze did
 * not write (the live Prince predates `FrozenNpcFeature.id`); a field whose value conflicts refuses.
 * Base fields the two spawns agree on (his weapons, stats, systems) are never touched, even where
 * today's freeze would write them differently.
 *
 * It edits `<world>/encounters/landing-zone.json` (the fast-boot snapshot the server boots from;
 * the forward log is an audit record and needs no change). With `--apply` it first copies the
 * input to `<world>/landing-zone.pre-prince-charge.json`, outside `encounters/` so the server never
 * boots it as a second encounter. It refuses, writing nothing:
 *  - while a server may be serving that world (`serverHoldingWorld`, shared with the hauler-wreck tag);
 *  - when `boss-prince` is missing or is not an NPC of `npcc_cataphract` T1 with exactly `npct_elite`;
 *  - when the world has no Charge overlay (`sidecars/<pack>/overlay/npcf_charge_cataphract.json`),
 *    or its packs do not resolve the class, the template or the feature;
 *  - when adding Charge changes anything but appended base-array entries, or the Prince's arrays
 *    do not match the charge-less spawn;
 *  - when the result does not load through `loadEncounter`, or loses the Charge affordance.
 * A file whose Prince already carries every appended entry is reported as migrated and left alone.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Compendium } from "../packages/compendium/src";
import { parseJson } from "../shared/src/result";
import { loadEncounter } from "../packages/domain/src/encounter/migrate";
import { spawnNpc, type NpcClassBlock } from "../packages/rules/src/encounter/spawn/npc";
import { buildCompendium, loadWorldPacks } from "../cli/src/roster";
import { serverHoldingWorld } from "./tag-landing-zone-hauler-wrecks";

type Obj = Record<string, unknown>;

export const PRINCE_ID = "boss-prince";
export const CLASS_ID = "npcc_cataphract";
export const TEMPLATE_ID = "npct_elite";
export const TIER = 1;
export const CHARGE_ID = "npcf_charge_cataphract";
export const BACKUP_NAME = "landing-zone.pre-prince-charge.json";

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

/** Key-order-independent JSON, so `{a,b}` and `{b,a}` compare equal. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (!isObj(v)) return JSON.stringify(v);
  return `{${Object.keys(v)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
    .join(",")}}`;
}

/** `have` is `fresh` as an older freeze wrote it: every field it has agrees, and it may lack some. */
function olderFreezeOf(have: unknown, fresh: unknown): boolean {
  if (!isObj(have) || !isObj(fresh)) return canon(have) === canon(fresh);
  return Object.keys(have).every((k) => k in fresh && canon(have[k]) === canon(fresh[k]));
}

/** The base-array entries adding Charge appends, per field — the Charge spawn minus the plain one. */
export type ChargeDelta = { key: string; added: unknown[] }[];

/**
 * Spawn the Prince's build without and with Charge and return what Charge appends, plus the
 * charge-less base the Prince's own arrays must already match.
 */
export function chargeDelta(compendium: Compendium): { ok: true; delta: ChargeDelta; plainBase: Obj } | { ok: false; errors: string[] } {
  const npcClass = compendium.getById("npc_class", CLASS_ID) as NpcClassBlock | undefined;
  if (!npcClass) return { ok: false, errors: [`the world's packs have no NPC class ${CLASS_ID}`] };
  if (!compendium.getById("npc_template", TEMPLATE_ID)) return { ok: false, errors: [`the world's packs have no NPC template ${TEMPLATE_ID}`] };
  if (!compendium.getById("npc_feature", CHARGE_ID)) return { ok: false, errors: [`the world's packs have no NPC feature ${CHARGE_ID}`] };
  const spawn = (optionalFeatureIds: string[]) =>
    spawnNpc({ combatantId: PRINCE_ID, npcClass, tier: TIER, compendium, templateIds: [TEMPLATE_ID], optionalFeatureIds });
  const plain = spawn([]);
  const charged = spawn([CHARGE_ID]);
  if (!plain.ok || !charged.ok) return { ok: false, errors: [`spawn failed: ${plain.ok ? "" : plain.error} ${charged.ok ? "" : charged.error}`] };

  const errors: string[] = [];
  const { base: plainBase, ...plainRest } = plain.value as unknown as { base: Obj } & Obj;
  const { base: chargedBase, ...chargedRest } = charged.value as unknown as { base: Obj } & Obj;
  if (canon(plainRest) !== canon(chargedRest)) errors.push("Charge changes a spawned field outside `base`");
  const delta: ChargeDelta = [];
  for (const key of new Set([...Object.keys(plainBase), ...Object.keys(chargedBase)])) {
    const a = plainBase[key] ?? [];
    const b = chargedBase[key];
    if (canon(plainBase[key]) === canon(b)) continue;
    if (!Array.isArray(a) || !Array.isArray(b) || b.length <= a.length || canon(b.slice(0, a.length)) !== canon(a)) {
      errors.push(`base.${key}: Charge changes it other than by appending (${canon(plainBase[key])} → ${canon(b)})`);
      continue;
    }
    delta.push({ key, added: b.slice(a.length) });
  }
  if (errors.length > 0) return { ok: false, errors };
  if (!delta.some((d) => d.key === "affordances")) return { ok: false, errors: ["Charge adds no affordance; the spawn code no longer matches this script"] };
  return { ok: true, delta, plainBase };
}

export type FieldResult =
  | { kind: "fielded"; file: { state: Obj } & Obj; delta: ChargeDelta }
  | { kind: "already" }
  | { kind: "refused"; errors: string[] };

/** Add Charge to the Prince in a parsed `encounters/landing-zone.json`. Pure: returns a new file object. */
export function fieldPrinceCharge(raw: unknown, compendium: Compendium): FieldResult {
  if (!isObj(raw) || !isObj(raw.state) || !isObj(raw.state.combatants)) return { kind: "refused", errors: ["not an encounter snapshot ({ state: { combatants } })"] };
  const combatants = raw.state.combatants as Record<string, unknown>;
  const prince = combatants[PRINCE_ID];
  if (!isObj(prince) || !isObj(prince.base)) return { kind: "refused", errors: [`${PRINCE_ID}: missing`] };
  const identity: string[] = [];
  if (prince.kind !== "npc") identity.push(`kind is ${JSON.stringify(prince.kind)}, expected "npc"`);
  if (prince.sourceRef !== CLASS_ID) identity.push(`sourceRef is ${JSON.stringify(prince.sourceRef)}, expected "${CLASS_ID}"`);
  if (prince.tier !== TIER) identity.push(`tier is ${JSON.stringify(prince.tier)}, expected ${TIER}`);
  if (canon(prince.templateIds) !== canon([TEMPLATE_ID])) identity.push(`templateIds is ${canon(prince.templateIds)}, expected ["${TEMPLATE_ID}"]`);
  if (identity.length > 0) return { kind: "refused", errors: identity.map((e) => `${PRINCE_ID}: ${e}`) };

  const derived = chargeDelta(compendium);
  if (!derived.ok) return { kind: "refused", errors: derived.errors };
  const { plainBase } = derived;
  const base = prince.base;

  const errors: string[] = [];
  const nextBase: Obj = { ...base };
  let alreadyCount = 0;
  for (const { key, added } of derived.delta) {
    const have = base[key] ?? [];
    const plain = (plainBase[key] ?? []) as unknown[];
    if (!Array.isArray(have)) {
      errors.push(`base.${key}: not an array`);
      continue;
    }
    const matchesPlain = (n: number) => n === plain.length && have.slice(0, n).every((h, i) => olderFreezeOf(h, plain[i]));
    if (have.length === plain.length + added.length && matchesPlain(plain.length) && have.slice(plain.length).every((h, i) => olderFreezeOf(h, added[i]))) {
      alreadyCount++;
      continue;
    }
    if (!matchesPlain(have.length)) {
      errors.push(`base.${key}: the Prince's ${canon(have)} does not match a charge-less spawn's ${canon(plain)}`);
      continue;
    }
    nextBase[key] = [...have, ...added];
  }
  if (errors.length > 0) return { kind: "refused", errors: errors.map((e) => `${PRINCE_ID}: ${e}`) };
  if (alreadyCount === derived.delta.length) return { kind: "already" };
  if (alreadyCount > 0) return { kind: "refused", errors: [`${PRINCE_ID}: half-fielded (some Charge entries present, some missing); fix by hand`] };

  const file = { ...raw, state: { ...raw.state, combatants: { ...combatants, [PRINCE_ID]: { ...prince, base: nextBase } } } };
  const loaded = loadEncounter(file.state, "landing-zone");
  if (!loaded.ok) return { kind: "refused", errors: [`the fielded encounter does not load: ${loaded.error}`] };
  if (!loaded.value.combatants[PRINCE_ID]?.base.affordances?.some((a) => a.key === `${CHARGE_ID}:0`)) {
    return { kind: "refused", errors: [`${PRINCE_ID}: the loaded encounter lost the Charge affordance`] };
  }
  return { kind: "fielded", file, delta: derived.delta };
}

/** The world's Charge overlay files; the server gathers Charge's move-and-attack from one. */
function chargeOverlays(worldDir: string): string[] {
  const sidecars = join(worldDir, "sidecars");
  if (!existsSync(sidecars)) return [];
  return readdirSync(sidecars)
    .map((pack) => join(sidecars, pack, "overlay", `${CHARGE_ID}.json`))
    .filter((p) => existsSync(p));
}

function fail(lines: string[]): never {
  for (const line of lines) console.error(line);
  process.exit(1);
}

async function main(argv: string[]): Promise<void> {
  const apply = argv.includes("--apply");
  const i = argv.indexOf("--world");
  const worldDir = i >= 0 ? argv[i + 1] : undefined;
  const unknown = argv.filter((a, j) => a !== "--apply" && a !== "--world" && j !== i + 1);
  if (worldDir === undefined || unknown.length > 0) fail(["usage: bun scripts/field-prince-charge.ts --world <world dir> [--apply]"]);
  const file = join(worldDir, "encounters", "landing-zone.json");
  if (!existsSync(file)) fail([`${file}: no such file`]);

  const held = serverHoldingWorld(worldDir);
  if (held.length > 0) fail(["refused, nothing written: a server may be serving this world. Stop it first.", ...held.map((r) => `  - ${r}`)]);
  if (chargeOverlays(worldDir).length === 0) fail([`${worldDir}/sidecars/*/overlay/${CHARGE_ID}.json: not found, so Charge would not resolve. Nothing written.`]);

  const parsed = parseJson(readFileSync(file, "utf8"));
  if (!parsed.ok) fail([`${file}: ${parsed.error}`]);
  const compendium = buildCompendium(await loadWorldPacks(join(worldDir, "packs")));
  const result = fieldPrinceCharge(parsed.value, compendium);
  if (result.kind === "refused") fail([`${file}: refused, nothing written.`, ...result.errors.map((e) => `  - ${e}`)]);
  if (result.kind === "already") {
    console.log(`${file}: already migrated (${PRINCE_ID} fields ${CHARGE_ID}); nothing to do.`);
    return;
  }
  const plan = [`give ${PRINCE_ID} ${CHARGE_ID}, appending:`, ...result.delta.map((d) => `  base.${d.key} += ${canon(d.added)}`)];
  if (!apply) {
    console.log([`${file}: DRY RUN, would ${plan[0]}`, ...plan.slice(1), "The result loads through loadEncounter. Re-run with --apply to write."].join("\n"));
    return;
  }
  const backup = join(worldDir, BACKUP_NAME);
  if (existsSync(backup)) fail([`${backup} already exists; move it aside first. Nothing written.`]);
  copyFileSync(file, backup);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(result.file, null, 2)}\n`);
  renameSync(tmp, file);
  console.log([`${file}: ${plan[0]}`, ...plan.slice(1), `Backup: ${backup}`].join("\n"));
}

if (import.meta.main) await main(process.argv.slice(2));
