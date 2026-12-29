/**
 * Tag landing-zone's hauler wrecks as catalogue assets — a ONE-SHOT world migration for
 * `terraformer-clears-assets` (workspace `projects/terraformer-clears-assets.md`). Delete it once prod
 * and the developer's play world have been migrated.
 *
 * Why it exists: the Terraforming rig removes every map asset its sweep touches, and a map asset is
 * an object with an `assetId` (`isMapAsset`, `decisions/0193`). The landing zone's three hauler
 * wrecks (`wreck-1..3`) were placed as plain objects before the catalogue existed, so the rules
 * don't see them as assets (the board draws them as `hauler-wreck` by name only, `drawnAssetId`).
 * The developer ruled on 2026-09-29 that the rig deletes them too, so this stamps
 * `assetId: "hauler-wreck"` on exactly those three and changes nothing else. Their snapshotted
 * mechanics stay as they are (`decisions/0193` point 4); a Destroyed one stays Destroyed and the
 * rig removes it like a live one.
 *
 *   bun scripts/tag-landing-zone-hauler-wrecks.ts --world <world dir>            # dry run
 *   bun scripts/tag-landing-zone-hauler-wrecks.ts --world <world dir> --apply    # write
 *
 * It edits `<world>/encounters/landing-zone.json` (the fast-boot snapshot the server boots from;
 * the forward log is an audit record and needs no change). With `--apply` it first copies the
 * input to `<world>/landing-zone.pre-hauler-wreck-tag.json`, outside `encounters/` so the server
 * never boots it as a second encounter. It refuses, writing nothing:
 *  - while a server may be serving that world (an active `lancer-vtt` systemd unit, or a running
 *    backend whose `LVTT_WORLD` is that folder or can't be read);
 *  - when any of `wreck-1..3` is missing, is not a Size-1 object named "Hauler Wreck" with the RAW
 *    wreck profile, or carries a different `assetId`;
 *  - when any other combatant is named "Hauler Wreck" (an unexpected wreck);
 *  - when the result does not load through `loadEncounter`.
 * A file whose three wrecks already carry the tag is reported as migrated and left alone.
 */
import { copyFileSync, existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseJson } from "../shared/src/result";
import { loadEncounter } from "../packages/domain/src/encounter/migrate";

type Obj = Record<string, unknown>;

export const WRECK_IDS = ["wreck-1", "wreck-2", "wreck-3"] as const;
export const WRECK_NAME = "Hauler Wreck";
export const ASSET_ID = "hauler-wreck";
/** The RAW wreck profile (Core p.82) the landing zone's wrecks were placed with. */
const WRECK_PROFILE = { cover: "hard", blocksMovement: false, moveCost: 2 };
export const BACKUP_NAME = "landing-zone.pre-hauler-wreck-tag.json";

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

/** Key-order-independent JSON, so `{a,b}` and `{b,a}` compare equal. */
function canon(v: unknown): string {
  if (!isObj(v)) return JSON.stringify(v);
  return `{${Object.keys(v)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
    .join(",")}}`;
}

export type TagResult =
  | { kind: "tagged"; file: { state: Obj } & Obj; tagged: string[] }
  | { kind: "already" }
  | { kind: "refused"; errors: string[] };

/** Tag the three wrecks in a parsed `encounters/landing-zone.json`. Pure: returns a new file object. */
export function tagHaulerWrecks(raw: unknown): TagResult {
  if (!isObj(raw) || !isObj(raw.state) || !isObj(raw.state.combatants)) return { kind: "refused", errors: ["not an encounter snapshot ({ state: { combatants } })"] };
  const combatants = raw.state.combatants as Record<string, unknown>;
  const errors: string[] = [];
  const toTag: string[] = [];
  for (const id of WRECK_IDS) {
    const c = combatants[id];
    if (!isObj(c)) {
      errors.push(`${id}: missing`);
      continue;
    }
    const base = isObj(c.base) ? c.base : {};
    if (c.kind !== "object") errors.push(`${id}: kind is ${JSON.stringify(c.kind)}, expected "object"`);
    if (c.name !== WRECK_NAME) errors.push(`${id}: name is ${JSON.stringify(c.name)}, expected "${WRECK_NAME}"`);
    if (base.size !== 1) errors.push(`${id}: size is ${JSON.stringify(base.size)}, expected 1`);
    if (canon(base.objectProfile) !== canon(WRECK_PROFILE)) errors.push(`${id}: objectProfile is ${canon(base.objectProfile)}, expected ${canon(WRECK_PROFILE)}`);
    if (c.assetId === undefined) toTag.push(id);
    else if (c.assetId !== ASSET_ID) errors.push(`${id}: already carries assetId ${JSON.stringify(c.assetId)}`);
  }
  for (const [id, c] of Object.entries(combatants)) {
    if (isObj(c) && c.name === WRECK_NAME && !(WRECK_IDS as readonly string[]).includes(id)) errors.push(`${id}: an unexpected combatant named "${WRECK_NAME}"`);
  }
  if (errors.length > 0) return { kind: "refused", errors };
  if (toTag.length === 0) return { kind: "already" };

  const nextCombatants = { ...combatants };
  for (const id of toTag) nextCombatants[id] = { ...(combatants[id] as Obj), assetId: ASSET_ID };
  const file = { ...raw, state: { ...raw.state, combatants: nextCombatants } };
  const loaded = loadEncounter(file.state, "landing-zone");
  if (!loaded.ok) return { kind: "refused", errors: [`the tagged encounter does not load: ${loaded.error}`] };
  for (const id of WRECK_IDS) {
    if (loaded.value.combatants[id]?.assetId !== ASSET_ID) return { kind: "refused", errors: [`${id}: the loaded encounter lost the tag`] };
  }
  return { kind: "tagged", file, tagged: toTag };
}

/**
 * Why a server may be serving `worldDir` right now: one line per reason, empty when none. Errs
 * toward refusing: a backend process whose environment can't be read counts.
 */
export function serverHoldingWorld(worldDir: string): string[] {
  const reasons: string[] = [];
  const target = realpathSync(worldDir);
  const systemctl = Bun.spawnSync(["sh", "-c", "command -v systemctl >/dev/null && systemctl is-active --quiet lancer-vtt"]);
  if (systemctl.exitCode === 0) reasons.push("the lancer-vtt systemd unit is active (sudo systemctl stop lancer-vtt)");
  const ps = Bun.spawnSync(["ps", "-Ao", "pid=,command="]);
  for (const line of ps.stdout.toString().split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, pid, command] = m as unknown as [string, string, string];
    if (!/^(\S*\/)?bun\s/.test(command) || !/(server\.js|backend\/src\/index\.ts)/.test(command)) continue;
    const world = processWorld(pid);
    if (world === "unreadable") reasons.push(`pid ${pid} (${command.slice(0, 80)}) is a backend whose LVTT_WORLD can't be read`);
    else if (world === undefined) {
      // Unset: it serves its own checkout's `world/`. Only a folder named `world` can be that.
      if (target.endsWith("/world")) reasons.push(`pid ${pid} (${command.slice(0, 80)}) is a backend on its default world`);
    } else if (safeRealpath(world) === target) reasons.push(`pid ${pid} (${command.slice(0, 80)}) serves this world`);
  }
  return reasons;
}

function safeRealpath(p: string): string {
  return existsSync(p) ? realpathSync(p) : resolve(p);
}

/** A process's `LVTT_WORLD`: the value, `undefined` when unset, or `"unreadable"`. */
function processWorld(pid: string): string | undefined | "unreadable" {
  let env: string;
  if (existsSync(`/proc/${pid}/environ`)) {
    const read = Bun.spawnSync(["cat", `/proc/${pid}/environ`]);
    if (read.exitCode !== 0) return "unreadable";
    env = read.stdout.toString().replaceAll("\0", "\n");
  } else {
    // macOS: `ps eww` appends the environment to the command for the caller's own processes.
    const out = Bun.spawnSync(["ps", "eww", "-o", "command=", "-p", pid]).stdout.toString();
    if (!/\b(PATH|HOME)=/.test(out)) return "unreadable";
    env = out.replaceAll(" ", "\n");
  }
  const m = /^LVTT_WORLD=(.*)$/m.exec(env);
  if (!m) return undefined;
  const value = m[1]!.trim();
  return value === "" ? undefined : value;
}

function fail(lines: string[]): never {
  for (const line of lines) console.error(line);
  process.exit(1);
}

function main(argv: string[]): void {
  const apply = argv.includes("--apply");
  const i = argv.indexOf("--world");
  const worldDir = i >= 0 ? argv[i + 1] : undefined;
  const unknown = argv.filter((a, j) => a !== "--apply" && a !== "--world" && j !== i + 1);
  if (worldDir === undefined || unknown.length > 0) fail(["usage: bun scripts/tag-landing-zone-hauler-wrecks.ts --world <world dir> [--apply]"]);
  const file = join(worldDir, "encounters", "landing-zone.json");
  if (!existsSync(file)) fail([`${file}: no such file`]);

  const held = serverHoldingWorld(worldDir);
  if (held.length > 0) fail(["refused, nothing written: a server may be serving this world. Stop it first.", ...held.map((r) => `  - ${r}`)]);

  const parsed = parseJson(readFileSync(file, "utf8"));
  if (!parsed.ok) fail([`${file}: ${parsed.error}`]);
  const result = tagHaulerWrecks(parsed.value);
  if (result.kind === "refused") fail([`${file}: refused, nothing written.`, ...result.errors.map((e) => `  - ${e}`)]);
  if (result.kind === "already") {
    console.log(`${file}: already migrated (${WRECK_IDS.join(", ")} carry assetId "${ASSET_ID}"); nothing to do.`);
    return;
  }
  const plan = `tag ${result.tagged.join(", ")} with assetId "${ASSET_ID}"`;
  if (!apply) {
    console.log(`${file}: DRY RUN, would ${plan}. The result loads through loadEncounter. Re-run with --apply to write.`);
    return;
  }
  const backup = join(worldDir, BACKUP_NAME);
  if (existsSync(backup)) fail([`${backup} already exists; move it aside first. Nothing written.`]);
  copyFileSync(file, backup);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(result.file, null, 2)}\n`);
  renameSync(tmp, file);
  console.log(`${file}: ${plan}. Backup: ${backup}`);
}

if (import.meta.main) main(process.argv.slice(2));
