#!/usr/bin/env bun
/**
 * Apply a **map plan** (`mapPlan.ts`) to a running server through the real `lvtt` command path:
 * the terrain as a saved scene preset loaded in ONE undoable step, the map ground, every catalogue
 * asset (`add --asset`), and the sitrep if the plan has one.
 *
 *   bun cli/maps/apply-map.ts <prince-foundry|verdigris-cliffside> [--encounter <id>] [--replace] [--render <file.png>]
 *
 * The server comes from the environment like every other `lvtt` call (`LVTT_SERVER`, `LVTT_URL`,
 * `LVTT_HOST_KEY`). For prod, run it through `bin/lvtt-live`'s environment (see
 * `deploy/README.md` "Staging an encounter into the live world"): both `LVTT_URL` and
 * `LVTT_SERVER` must point at the box, or the encounter half lands on a local dev server.
 *
 * The encounter id defaults to the plan's id. Re-running is safe: the terrain load replaces the
 * whole map, and an asset whose combatant id already exists is skipped, not duplicated.
 *
 * `--replace` is for a redesigned plan: it first removes every catalogue asset on the encounter
 * (any combatant with an `assetId`) and every room the plan doesn't name, then places the plan's
 * assets fresh. Units are left alone. The plan's rooms are always set (create or replace).
 */
import { resolve } from "node:path";
import type { MapPlan } from "./mapPlan";
import { princeFoundry } from "./prince-foundry.map";
import { verdigrisCliffside } from "./verdigris-cliffside.map";

const PLANS: Record<string, () => MapPlan> = { "prince-foundry": princeFoundry, "verdigris-cliffside": verdigrisCliffside };

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const which = args[0];
const build = which ? PLANS[which] : undefined;
if (!build) {
  console.error(`usage: bun cli/maps/apply-map.ts <${Object.keys(PLANS).join("|")}> [--encounter <id>] [--replace] [--render <file.png>]`);
  process.exit(2);
}
const plan = build();
const enc = flag("encounter") ?? plan.id;
const render = flag("render");
const replace = args.includes("--replace");
const CLI = resolve(import.meta.dir, "../src/index.ts");

function lvtt(...argv: string[]): string {
  const p = Bun.spawnSync(["bun", "run", CLI, ...argv], { env: process.env, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`lvtt ${argv.join(" ")} → exit ${p.exitCode}\n${p.stderr.toString()}${p.stdout.toString()}`);
  return p.stdout.toString();
}

/** The REST base of the server the encounter socket points at (ws→http, wss→https). */
function restBase(): string {
  const raw = process.env.LVTT_SERVER ?? process.env.LVTT_URL ?? "ws://localhost:3001";
  const u = new URL(raw.includes("://") ? raw : `ws://${raw}`);
  u.protocol = u.protocol === "wss:" ? "https:" : u.protocol === "ws:" ? "http:" : u.protocol;
  return `${u.protocol}//${u.host}`;
}

console.log(`### ${plan.id} → encounter "${enc}" on ${restBase()}`);
console.log(`###   ${plan.width}×${plan.height}, ground ${plan.ground}, ${Object.keys(plan.terrain).length} painted cells, ${plan.assets.length} assets`);

// 1. Terrain: save the plan as a scene preset, then load it (resize + terrain in one undo step).
const put = await fetch(`${restBase()}/api/world/scenes/${encodeURIComponent(plan.id)}`, {
  method: "PUT",
  headers: { "content-type": "application/json", "x-lvtt-host-key": process.env.LVTT_HOST_KEY ?? "gm" },
  body: JSON.stringify({ name: plan.id, terrain: plan.terrain, edges: {}, mapRadius: Math.max(plan.width, plan.height), gridWidth: plan.width, gridHeight: plan.height }),
});
if (!put.ok) throw new Error(`scene PUT → HTTP ${put.status}: ${await put.text()}`);
lvtt("encounter", "scene", "load", plan.id, "--encounter", enc);
console.log(`### terrain loaded from scene preset "${plan.id}"`);

// 2. Ground.
lvtt("encounter", "ground", "set", plan.ground, "--encounter", enc);

// 3. Assets: with --replace, remove every catalogue asset first; then add the plan's, skipping any already on the encounter.
type Listed = Record<string, { assetId?: string }>;
const listed = (): Listed => JSON.parse(lvtt("encounter", "ls", "--json", "--encounter", enc)).state.combatants;
if (replace) {
  const old = Object.entries(listed()).filter(([, c]) => c.assetId !== undefined);
  for (const [id] of old) lvtt("encounter", "remove", "--combatant", id, "--encounter", enc);
  console.log(`### --replace: removed ${old.length} asset(s)`);
}
const existing = new Set(Object.keys(listed()));
let added = 0;
for (const a of plan.assets) {
  // A sectioned asset's combatants are `<id>:0`, `<id>:1`, …
  if (existing.has(a.id) || existing.has(`${a.id}:0`)) continue;
  const extra = a.sections ? ["--sections", String(a.sections), "--axis", a.axis ?? "h"] : [];
  lvtt("encounter", "add", "--asset", a.assetId, "--at", a.at.join(","), ...extra, "--combatant-id", a.id, "--encounter", enc);
  added++;
}
console.log(`### ${added} asset(s) added, ${plan.assets.length - added} already present`);

// 4. Rooms: the labelled floors. --replace drops any room the plan doesn't name.
const planRooms = plan.rooms ?? [];
if (replace) {
  const keep = new Set(planRooms.map((r) => r.id));
  const rooms: { id: string }[] = JSON.parse(lvtt("encounter", "room", "list", "--json", "--encounter", enc)).rooms;
  for (const r of rooms) if (!keep.has(r.id)) lvtt("encounter", "room", "remove", "--id", r.id, "--encounter", enc);
}
for (const r of planRooms) lvtt("encounter", "room", "set", "--id", r.id, "--name", r.name, ...r.rects.flatMap((x) => ["--rect", x.join(",")]), "--encounter", enc);
if (planRooms.length) console.log(`### ${planRooms.length} room(s) set: ${planRooms.map((r) => r.name).join(", ")}`);

// 5. Sitrep.
if (plan.sitrep) {
  const zones = plan.sitrep.zones.flatMap((z) => ["--zone", `${z.id}:${z.rect.join(",")}:${z.kind}`]);
  const limit = plan.sitrep.roundLimit ? ["--round-limit", String(plan.sitrep.roundLimit)] : [];
  lvtt("encounter", "sitrep", "set", plan.sitrep.type, ...limit, "--map-w", String(plan.width), "--map-h", String(plan.height), ...zones, "--encounter", enc);
}

if (render) {
  lvtt("encounter", "render", "--out", render, "--encounter", enc);
  console.log(`### rendered ${render}`);
}
console.log("### done");
