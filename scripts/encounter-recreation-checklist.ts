/**
 * Encounter re-creation checklist — prints a pre-v18 encounter snapshot as the list of state a
 * GM must carry over by hand, and later checks a re-created encounter against that capture.
 *
 * Why it exists: the v18 wall (`decisions/0176`, amended 2026-09-24) refuses to load any
 * encounter stored below schema v18, and by ruling nothing below v18 is ever migrated. An old
 * encounter is RE-CREATED on the current build: the units are re-spawned (so their frozen stat
 * blocks and action economy come fresh from the compendium) and the play state is re-applied.
 * This script is the inventory of that play state, read off the real bytes, so nothing is
 * carried from memory.
 *
 * Run (read-only; point it at a LOCAL copy of a world folder, never the live box):
 *
 *   bun scripts/encounter-recreation-checklist.ts <worldDir | encounter.json>... [--all]
 *       Print a markdown checklist for every encounter below v18 (`--all`: every encounter).
 *
 *   bun scripts/encounter-recreation-checklist.ts --verify <old.json> <new.json>
 *       Compare a re-created encounter against the captured old one, field by field. Units are
 *       matched by id, then by name. Exits 1 if any carried field differs.
 *
 * What is NOT compared, on purpose: a unit's frozen `base` stat block. The re-spawn rebuilds it
 * from the current compendium and rules, so a difference there is the point of re-creating,
 * not a mistake. The checklist prints the old block so a GM `edit-base` override can be spotted
 * and re-applied deliberately. The deleted action-economy maps are printed for the same reason:
 * a spent Limited charge or a discharged recharge action has to be re-spent on the new unit.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseJson } from "../shared/src/result";
import { normalizeTerrainProperties, type TerrainCell, type TerrainProperties } from "../packages/domain/src/encounter/terrain";
import { terrainCellProblem, tileProperties } from "../packages/domain/src/encounter/tiles";

type Obj = Record<string, unknown>;

/** The first schema version the server will load (`MIN_LOADABLE_ENCOUNTER_SCHEMA_VERSION`). */
const WALL = 18;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const j = (v: unknown): string => JSON.stringify(v);

/**
 * The per-unit PLAY state a re-creation must carry, as dotted paths off the combatant. `base.*`
 * paths here are the few base fields that are play state rather than frozen stats.
 */
const CARRIED_UNIT_FIELDS = [
  "kind",
  "name",
  "sourceRef",
  "tier",
  "templateIds",
  "pilotId",
  "sourcePrintedMechId",
  "persistentNpcKey",
  "pos",
  "base.allegiance",
  "controllerSlotId",
  "coControllerSlotIds",
  "visibilityGrantSlotIds",
  "concealed",
  "disclosure",
  "objectGroupId",
  "assetId",
  "mineProfile",
  "current.hp",
  "current.heat",
  "current.structure",
  "current.stress",
  "current.burn",
] as const;

/** The encounter-level state a re-creation must carry. Terrain and walls ride `scene save`/`load`. */
const CARRIED_ENCOUNTER_FIELDS = [
  "name",
  "gridMode",
  "mapRadius",
  "gridWidth",
  "gridHeight",
  "terrain",
  "edges",
  "rooms",
  "annotations",
  "areaEffects",
  "environment",
  "showEnemyHp",
  "sitrep",
  "sitrepProgress",
  "order",
  "activation.round",
  "activation.activeSide",
  "activation.activated",
  "activation.turn",
  "activation.heldActions",
] as const;

/** `current.resources` keys that were deleted at v18 and now live in `current.affordanceState`. */
const ECONOMY_PREFIXES = ["scene_use:", "limited:"];

/** Resource keys that are per-turn bookkeeping, not state worth re-applying. */
const TRANSIENT_RESOURCES = new Set(["attack_ordinal_this_turn"]);

function get(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const k of path.split(".")) {
    if (!isObj(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** Read a snapshot file (`{ state }`, or a bare state) off disk. */
function readState(path: string): { state: Obj } | { error: string } {
  const parsed = parseJson<unknown>(readFileSync(path, "utf8"));
  if (!parsed.ok) return { error: `${path}: ${parsed.error}` };
  const data = parsed.value;
  const state = isObj(data) && isObj(data.state) ? data.state : data;
  if (!isObj(state) || !isObj(state.combatants)) return { error: `${path}: not an encounter snapshot` };
  return { state };
}

/** Expand the arguments into encounter snapshot paths: a world dir contributes `encounters/*.json`. */
function snapshotPaths(args: string[]): string[] {
  const out: string[] = [];
  for (const a of args) {
    if (!existsSync(a)) {
      console.error(`skipping ${a}: not found`);
      continue;
    }
    if (statSync(a).isDirectory()) {
      const dir = existsSync(join(a, "encounters")) ? join(a, "encounters") : a;
      for (const f of readdirSync(dir).sort()) if (f.endsWith(".json")) out.push(join(dir, f));
    } else out.push(a);
  }
  return out;
}

function units(state: Obj): [string, Obj][] {
  const cs = isObj(state.combatants) ? state.combatants : {};
  const order = Array.isArray(state.order) ? state.order.filter((x): x is string => typeof x === "string") : [];
  const ids = [...order.filter((id) => id in cs), ...Object.keys(cs).filter((id) => !order.includes(id)).sort()];
  return ids.flatMap((id) => (isObj(cs[id]) ? [[id, cs[id] as Obj] as [string, Obj]] : []));
}

/** The play-time resources worth re-applying, and the deleted economy keys, split apart. */
function splitResources(c: Obj): { keep: Obj; economy: Obj } {
  const res = get(c, "current.resources");
  const keep: Obj = {};
  const economy: Obj = {};
  if (isObj(res)) {
    for (const [k, v] of Object.entries(res)) {
      if (ECONOMY_PREFIXES.some((p) => k.startsWith(p))) economy[k] = v;
      else if (!TRANSIENT_RESOURCES.has(k)) keep[k] = v;
    }
  }
  return { keep, economy };
}

/** Every v18+ field this old combatant lacks — what the re-spawn or the GM must fill in fresh. */
function missingModernFields(c: Obj): string[] {
  const out: string[] = [];
  const kind = c.kind;
  if (get(c, "base.affordances") === undefined)
    out.push("`base.affordances` (the action-economy records; the re-spawn freezes them from the compendium)");
  if (get(c, "current.affordanceState") === undefined)
    out.push("`current.affordanceState` (spent uses and discharges; re-spend what the old economy maps above record)");
  if ((kind === "pilot" || kind === "drone") && get(c, "base.saveBonus") === undefined)
    out.push("`base.saveBonus` (the re-spawn computes it)");
  if (kind === "mech" && get(c, "base.engineering") === undefined)
    out.push("`base.engineering` (the re-spawn freezes it; old mechs rolled ENGINEERING saves at +0)");
  if (get(c, "base.save") !== undefined)
    out.push(
      `\`base.saveTarget\` is re-derived at spawn (old blob: save ${j(get(c, "base.save"))}, saveTarget ${j(get(c, "base.saveTarget"))}; the dry run's v15 fold would have made it ${j(get(c, "base.save"))})`,
    );
  if (c.visibilityGrantSlotIds === undefined)
    out.push("`visibilityGrantSlotIds` (v19, optional: grant a player a view of this unit only if you want one)");
  return out;
}

/**
 * The deleted v18 economy maps this old combatant carries, split by what they mean now. `spent`
 * is PLAY state (a discharged action, a used scene or Limited charge) that must be re-spent on
 * the new unit. `defined` is the old frozen definition, for checking the new action bar offers
 * the same actions; the re-spawn rebuilds it, so nothing is re-applied from it.
 */
function deletedEconomy(c: Obj): { spent: string[]; defined: string[] } {
  const nonEmpty = (v: unknown): boolean =>
    v !== undefined && !(Array.isArray(v) && v.length === 0) && !(isObj(v) && Object.keys(v).length === 0);
  const defined = ["base.actionIds", "base.actionUsageCaps", "base.actionRecharge"]
    .filter((p) => nonEmpty(get(c, p)))
    .map((p) => `\`${p}\` = ${j(get(c, p))}`);
  const spent = nonEmpty(get(c, "current.discharged")) ? [`\`current.discharged\` = ${j(get(c, "current.discharged"))}`] : [];
  for (const [k, v] of Object.entries(splitResources(c).economy)) spent.push(`\`current.resources["${k}"]\` = ${j(v)}`);
  return { spent, defined };
}

/** Every combatant key this script reads; anything else is printed as "other carried state". */
const KNOWN_UNIT_KEYS = new Set([
  "id", "kind", "name", "base", "current", "statuses", "sourceRef", "tier", "templateIds", "pilotId",
  "sourcePrintedMechId", "persistentNpcKey", "pos", "controllerSlotId", "coControllerSlotIds", "visibilityGrantSlotIds",
  "concealed", "disclosure", "objectGroupId", "assetId", "mineProfile",
]);
const KNOWN_CURRENT_KEYS = new Set(["hp", "heat", "structure", "stress", "burn", "resources", "affordanceState", "discharged"]);
const KNOWN_ENCOUNTER_KEYS = new Set([
  "schemaVersion", "id", "name", "gridMode", "combatants", "order", "mapRadius", "terrain", "edges", "environment",
  "rooms", "annotations", "areaEffects", "gridWidth", "gridHeight", "showEnemyHp", "sitrep", "sitrepProgress", "activation",
]);

/** Play state on the blob this script has no dedicated line for, so nothing is dropped silently. */
function otherUnitState(c: Obj): string[] {
  const out = Object.keys(c).filter((k) => !KNOWN_UNIT_KEYS.has(k)).map((k) => `\`${k}\` = ${j(c[k])}`);
  const cur = isObj(c.current) ? c.current : {};
  for (const k of Object.keys(cur)) if (!KNOWN_CURRENT_KEYS.has(k)) out.push(`\`current.${k}\` = ${j(cur[k])}`);
  return out;
}

/**
 * The unit's loadout as the old blob froze it — weapons by mount, systems, NPC features — with
 * every item a `destroyed:<instanceId>` resource marks as destroyed flagged, so the re-spawned
 * unit's copy can be destroyed again.
 */
function loadout(c: Obj): string[] {
  const res = get(c, "current.resources");
  const destroyed = new Set(isObj(res) ? Object.keys(res).filter((k) => k.startsWith("destroyed:")).map((k) => k.slice("destroyed:".length)) : []);
  const item = (x: unknown, extra: (o: Obj) => string): string | null => {
    if (!isObj(x)) return null;
    const inst = typeof x.instanceId === "string" ? x.instanceId : undefined;
    const mark = inst !== undefined && destroyed.has(inst) ? " **DESTROYED**" : "";
    return `${String(x.name ?? x.id)}${extra(x)}${inst !== undefined ? ` [${inst}]` : ""}${mark}`;
  };
  const list = (path: string, extra: (o: Obj) => string): string[] => {
    const v = get(c, path);
    return Array.isArray(v) ? v.map((x) => item(x, extra)).filter((x): x is string => x !== null) : [];
  };
  const out: string[] = [];
  const weapons = list("base.weapons", (o) => (typeof o.mount === "string" ? ` @ ${o.mount}` : ""));
  const systems = list("base.equippedSystems", () => "");
  const features = list("base.npcFeatures", (o) => (typeof o.type === "string" ? ` (${o.type})` : ""));
  if (weapons.length > 0) out.push(`weapons: ${weapons.join("; ")}`);
  if (systems.length > 0) out.push(`systems: ${systems.join("; ")}`);
  if (features.length > 0) out.push(`NPC features: ${features.join("; ")}`);
  const listed = new Set([...weapons, ...systems, ...features].flatMap((l) => [...l.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1])));
  for (const d of destroyed) if (!listed.has(d)) out.push(`destroyed item \`${d}\` (not in the frozen loadout above; find it on the new unit)`);
  return out;
}

/** The spent charges and discharges in the old economy maps, as `set-charge` arguments. */
function spentCharges(c: Obj): { key: string; uses?: number; discharged: boolean; was: string }[] {
  const out: { key: string; uses?: number; discharged: boolean; was: string }[] = [];
  for (const [k, v] of Object.entries(splitResources(c).economy)) {
    const key = k.replace(/^(scene_use|limited):/, "");
    out.push({ key, uses: typeof v === "number" ? v : undefined, discharged: false, was: `\`current.resources["${k}"]\` = ${j(v)}` });
  }
  const d = get(c, "current.discharged");
  if (isObj(d)) for (const k of Object.keys(d)) out.push({ key: k, discharged: true, was: `\`current.discharged["${k}"]\`` });
  return out;
}

function vitals(c: Obj): string {
  const pair = (cur: string, max: string, label: string): string | null => {
    const v = get(c, cur);
    if (v === undefined) return null;
    const m = get(c, max);
    return `${label} ${j(v)}${m === undefined ? "" : `/${j(m)}`}`;
  };
  return [
    pair("current.hp", "base.maxHp", "HP"),
    pair("current.structure", "base.maxStructure", "structure"),
    pair("current.stress", "base.maxStress", "stress"),
    pair("current.heat", "base.maxHeat", "heat"),
    pair("current.burn", "", "burn"),
    `overshield ${j(get(c, "current.resources.overshield") ?? 0)}`,
  ]
    .filter((x): x is string => x !== null)
    .join(", ");
}

/** Statuses the engine puts back by itself; adding one by hand would double it. */
const DERIVED_STATUSES: Record<string, string> = {
  Engaged: "derived from adjacency when the units are placed",
  Destroyed: "comes from destroying the unit, not from `status add`",
  Biological: "set by the pilot spawn",
};

function statusLine(s: unknown): string {
  if (!isObj(s)) return j(s);
  const { name, ...rest } = s;
  const derived = DERIVED_STATUSES[String(name)];
  return `${String(name)}${Object.keys(rest).length > 0 ? ` ${j(rest)}` : ""}${derived ? ` (${derived})` : ""}`;
}

/**
 * One stored cell's mechanics, whichever side of the v20 wall wrote it (`decisions/0185`): a tile
 * cell resolves through the catalogue; a pre-v20 flag-format cell is its own flags. Either way the
 * result is normalized, so the two shapes compare equal when they mean the same rules.
 */
function cellMechanics(cell: unknown): TerrainProperties | null {
  if (!isObj(cell)) return null;
  if (cell.tile === undefined) return normalizeTerrainProperties(cell as TerrainProperties);
  return terrainCellProblem(cell) === null ? normalizeTerrainProperties(tileProperties(cell as TerrainCell)) : null;
}

/** The encounter's terrain as cell key → normalized mechanics, sorted by key, for summaries and `--verify`. */
function terrainMechanics(state: Obj): Record<string, TerrainProperties | null> {
  const t = isObj(state.terrain) ? state.terrain : {};
  const out: Record<string, TerrainProperties | null> = {};
  for (const key of Object.keys(t).sort()) out[key] = cellMechanics(t[key]);
  return out;
}

function terrainSummary(state: Obj): string {
  const t = terrainMechanics(state);
  const counts: Record<string, number> = {};
  for (const cell of Object.values(t)) {
    const key = cell === null
      ? "(unreadable cell)"
      : Object.entries(cell)
          .map(([k, v]) => (v === true ? k : `${k}=${String(v)}`))
          .sort()
          .join("+") || "(empty)";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const edges = isObj(state.edges) ? Object.keys(state.edges).length : 0;
  const parts = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n}× ${k}`);
  return `${Object.keys(t).length} cells (${parts.join(", ") || "none"}), ${edges} edge walls`;
}

/** Shell-quote one CLI argument when it needs it. */
const q = (x: unknown): string => {
  const t = String(x);
  return /^[A-Za-z0-9_:.,\-/]+$/.test(t) ? t : `"${t.replace(/"/g, '\\"')}"`;
};

/** One `lvtt encounter` command for this encounter, as a code span. */
const cmd = (id: string, ...parts: unknown[]): string => `\`lvtt encounter ${parts.map(q).join(" ")} --encounter ${q(id)}\``;

/** A persisted cell as the `--to` argument (`x,y` on a square grid, `q,r` on a hex grid). */
function cellArg(pos: unknown): string | null {
  if (!isObj(pos)) return null;
  if (typeof pos.x === "number" && typeof pos.y === "number") return `${pos.x},${pos.y}`;
  if (typeof pos.q === "number" && typeof pos.r === "number") return `${pos.q},${pos.r}`;
  return null;
}

/** A persisted `StatusExpiry` as the CLI's `--expiry` token (`CLI_EXPIRY_ALIASES`, `cli/src/encounter-state-verbs.ts`). */
function expiryToken(e: unknown): string | null {
  if (!isObj(e)) return null;
  if (e.kind === "turn") return `${e.who === "source" ? "source" : "target"}_next_turn_${e.edge === "start" ? "start" : "end"}`;
  return typeof e.kind === "string" ? e.kind : null;
}

/** The verb that re-applies one status instance, plus whatever of it no flag carries. */
function statusVerb(id: string, cid: string, s: unknown): string {
  if (!isObj(s)) return j(s);
  const name = String(s.name);
  const derived = DERIVED_STATUSES[name];
  if (derived) return `${name}: skip (${derived})`;
  const parts: unknown[] = ["status", "add", "--combatant", cid, "--status", name];
  const tok = expiryToken(s.expiry);
  if (tok !== null && tok !== "until_removed") parts.push("--expiry", tok);
  if (isObj(s.expiry) && typeof s.expiry.stat === "string") parts.push("--stat", s.expiry.stat);
  if (typeof s.source === "string") parts.push("--source", s.source);
  if (typeof s.partner === "string") parts.push("--partner", s.partner);
  const extra = Object.keys(s).filter((k) => !["name", "expiry", "source", "partner", "appliedTurn"].includes(k));
  const ruling = isObj(s.ruling) ? ` then ${cmd(id, "ruling", "--combatant", cid, "--status", name, "--reason", String(s.ruling.reason))} (check its mechanical fields against ${j(s.ruling)})` : "";
  const rest = extra.filter((k) => k !== "ruling");
  return `${cmd(id, ...parts)}${ruling}${rest.length > 0 ? ` — also carried, no flag for it: ${rest.map((k) => `\`${k}\` = ${j(s[k])}`).join(", ")}` : ""}`;
}

/** The `add` verb that re-spawns this unit under its old id. */
function spawnVerb(id: string, cid: string, c: Obj): string {
  const name = String(c.name);
  const base = isObj(c.base) ? c.base : {};
  if (c.kind === "object" || c.kind === "deployable") {
    const op = isObj(base.objectProfile) ? base.objectProfile : {};
    const parts: unknown[] = ["add", "--object", name, "--combatant-id", cid];
    if (c.kind === "deployable") parts.push("--kind", "deployable");
    if (typeof base.size === "number") parts.push("--size", base.size);
    if (typeof base.armor === "number" && base.armor > 0) parts.push("--armor", base.armor);
    if (op.blocksMovement === true) parts.push("--blocks-movement");
    if (op.blocksFlight === true) parts.push("--blocks-flight");
    if (op.blocksSight === true) parts.push("--blocks-sight");
    if (typeof op.cover === "string") parts.push("--cover", op.cover);
    const wreck = cid.endsWith(":wreck") ? " If it is a wreck, destroying its source unit makes it instead." : "";
    return `${cmd(id, ...parts)}, then match HP ${j(base.maxHp)}.${wreck}`;
  }
  if (c.kind === "npc") {
    const parts: unknown[] = ["add", "--npc", String(c.sourceRef), "--combatant-id", cid, "--name", name];
    if (typeof c.tier === "number") parts.push("--tier", c.tier);
    for (const t of Array.isArray(c.templateIds) ? c.templateIds : []) parts.push("--template", t);
    return `${cmd(id, ...parts)} (add \`--feature\` for each optional feature the old unit had; its NPC features are listed under Loadout)`;
  }
  if (typeof c.pilotId === "string") {
    const foot = c.kind === "pilot" ? ["--on-foot"] : ["--mech", "<n>"];
    const printed = c.kind === "pilot" ? "" : ` (\`<n>\` is the index of the mech with id ${j(c.sourcePrintedMechId)} in \`lvtt roster show --pilot ${c.pilotId}\`; frame ${j(c.sourceRef)})`;
    return `${cmd(id, "add", "--pilot", c.pilotId, ...foot, "--combatant-id", cid, "--name", name)}${printed}`;
  }
  return `(no spawn source recorded: author it by hand; kind ${j(c.kind)}, source ${j(c.sourceRef)})`;
}

/** The markdown checklist for one old encounter. Every item names the verb that sets it. */
export function checklist(state: Obj, source: string): string {
  const id = String(state.id ?? basename(source, ".json"));
  const v = state.schemaVersion;
  const out: string[] = [];
  out.push(`# Re-create \`${id}\` — "${String(state.name)}"`);
  out.push("");
  out.push(`Source: \`${source}\`, stored schema ${j(v)}, ${units(state).length} units. Every command runs as the GM; \`lvtt encounter … --encounter ${id}\` creates the encounter on first use.`);
  out.push("");
  out.push("## Map and scene");
  out.push("");
  const hasExtent = state.gridWidth !== undefined && state.gridHeight !== undefined;
  out.push(
    `- [ ] Grid ${j(state.gridMode)}, ${hasExtent ? `${j(state.gridWidth)} × ${j(state.gridHeight)}: ${cmd(id, "resize-grid", "--width", state.gridWidth, "--height", state.gridHeight)}` : "no stored extent (the default; nothing to do)"}. mapRadius ${j(state.mapRadius)} rides the scene.`,
  );
  out.push(`- [ ] Terrain and walls: ${terrainSummary(state)}. Before deploying, on the OLD build: ${cmd(id, "scene", "save", `${id}-pre-v18`)}. After: ${cmd(id, "scene", "load", `${id}-pre-v18`)} — but a scene saved before the v20 wall stores flag-format terrain, which v20 refuses (decisions/0185), so from v20 on convert the map to tiles by hand (scripts/landing-zone-tile-swap.ts at code 0d71b197) and check it with \`--verify\`, which compares terrain by mechanics.`);
  const count = (k: string): number => (isObj(state[k]) ? Object.keys(state[k] as Obj).length : 0);
  out.push(`- [ ] Rooms: ${count("rooms")}. Annotations: ${count("annotations")}. Area effects: ${count("areaEffects")}${count("areaEffects") > 0 ? ` ${j(state.areaEffects)}` : ""}. (No verb re-creates these from data; redraw any that matter.)`);
  out.push(`- [ ] Environment: ${state.environment === undefined ? "none (nothing to do)" : cmd(id, "environment", "--set", state.environment)}. Live enemy HP: ${state.showEnemyHp === true ? cmd(id, "hp-disclosure", "--show") : "hidden (the default)"}.`);
  if (isObj(state.sitrep)) {
    const sr = state.sitrep;
    const parts: unknown[] = ["sitrep", "set", String(sr.type)];
    if (typeof sr.roundLimit === "number") parts.push("--round-limit", sr.roundLimit);
    const zones = Array.isArray(sr.zones) ? sr.zones : [];
    let multi = false;
    for (const z of zones) {
      if (!isObj(z) || !Array.isArray(z.rects)) continue;
      if (z.rects.length !== 1) multi = true;
      for (const r of z.rects) if (isObj(r)) parts.push("--zone", `${String(z.id)}:${r.x},${r.y},${r.w},${r.h}:${String(z.kind)}`);
    }
    out.push(`- [ ] Sitrep: ${cmd(id, ...parts)}${multi ? " (a zone had several rects: check each landed)" : ""}. Full stored config: ${j(sr)}.`);
  } else out.push("- Sitrep: none (deathmatch).");
  if (state.sitrepProgress !== undefined) out.push(`- [ ] Sitrep progress ${j(state.sitrepProgress)}: no verb sets it; it re-accrues from play.`);
  const otherTop = Object.keys(state).filter((k) => !KNOWN_ENCOUNTER_KEYS.has(k));
  if (otherTop.length > 0) out.push(`- [ ] Other encounter state (no dedicated line; re-apply by hand): ${otherTop.map((k) => `\`${k}\` = ${j(state[k])}`).join("; ")}.`);
  out.push("");
  out.push("## Spawn and place every unit first");
  out.push("");
  out.push("Statuses and grants can name another unit, so every unit has to exist before any unit's state is set.");
  out.push("");
  for (const [cid, c] of units(state)) {
    out.push(`- [ ] \`${cid}\`: ${spawnVerb(id, cid, c)}.`);
    const at = cellArg(c.pos);
    out.push(`  - position ${j(c.pos ?? null)}: ${at === null ? "unplaced, nothing to do" : cmd(id, "place", "--combatant", cid, "--to", at)}`);
  }
  out.push("");
  out.push("## Turn state (after every unit is placed)");
  out.push("");
  const a = isObj(state.activation) ? state.activation : {};
  const slot = isObj(a.reactionSlot) ? a.reactionSlot : {};
  const spent = Object.entries(slot).filter(([, n]) => n === 0).map(([k]) => k);
  const turn = isObj(a.turn) ? a.turn : {};
  const budget = isObj(turn.budget) ? turn.budget : {};
  const act: unknown[] = ["set-activation", "--side", String(a.activeSide ?? "pc"), "--round", a.round ?? 1, "--activated", (Array.isArray(a.activated) ? a.activated : []).join(","), "--reactions-spent", spent.join(",")];
  if (turn.phase === "acting") {
    act.push("--activating", String(turn.actor));
    if (typeof budget.actions === "number") act.push("--actions", budget.actions);
    if (typeof budget.move === "number") act.push("--move", budget.move);
    if (isObj(budget.actionUses) && Object.keys(budget.actionUses).length > 0) act.push("--action-uses", Object.keys(budget.actionUses).join(","));
    if (isObj(budget.spent) && typeof budget.spent.actions === "number") act.push("--spent-actions", budget.spent.actions);
    if (isObj(budget.spent) && typeof budget.spent.move === "number") act.push("--spent-move", budget.spent.move);
  }
  out.push(`- [ ] Round ${j(a.round)}, ${j(a.activeSide)} side active, acted ${j(a.activated ?? [])}, reactions spent ${j(spent)}, turn ${j(turn)}: ${cmd(id, ...act)}.`);
  const held = isObj(a.heldActions) ? a.heldActions : {};
  if (Object.keys(held).length > 0) out.push(`- [ ] Held (prepared) actions: ${j(held)}. Re-arm each with \`prepare\` on its unit's turn.`);
  if (isObj(budget.protocolUses) && Object.keys(budget.protocolUses).length > 0) out.push(`- [ ] Protocol uses this turn ${j(budget.protocolUses)}: no flag sets these.`);
  out.push("");
  out.push(`## Each unit's state (${units(state).length}, in turn order)`);
  for (const [cid, c] of units(state)) {
    out.push("");
    out.push(`### \`${cid}\` — ${String(c.name)} (${String(c.kind)}${c.sourceRef !== undefined ? `, ${String(c.sourceRef)}` : ""}${c.tier !== undefined ? ` T${String(c.tier)}` : ""})`);
    out.push("");
    const side = get(c, "base.allegiance");
    out.push(
      `- [ ] Side ${j(side)}, controller ${j(c.controllerSlotId ?? null)}: ${typeof c.controllerSlotId === "string" ? cmd(id, "set-controller", cid, "--slot", c.controllerSlotId) : cmd(id, "set-controller", cid, "--gm", "--side", String(side ?? "npc"))} (check the spawn did not already set it).`,
    );
    for (const s of Array.isArray(c.coControllerSlotIds) ? c.coControllerSlotIds : []) out.push(`- [ ] Co-controller ${j(s)}: ${cmd(id, "grant", cid, "--slot", s, "--control-only")}.`);
    for (const s of Array.isArray(c.visibilityGrantSlotIds) ? c.visibilityGrantSlotIds : []) out.push(`- [ ] View grant ${j(s)}: ${cmd(id, "grant", cid, "--slot", s, "--view-only")}.`);
    if (c.disclosure !== undefined) out.push(`- [ ] Disclosure ${j(c.disclosure)}: ${cmd(id, "disclosure", "--combatant", cid, "--level", c.disclosure)}.`);
    if (c.concealed === true) out.push("- [ ] Concealed: no CLI verb; use the GM conceal toggle in the browser.");
    out.push(`- [ ] Vitals ${vitals(c)}:`);
    const setter = (field: string, verb: string, flag: string) => {
      const val = get(c, `current.${field}`);
      if (val !== undefined) out.push(`  - ${cmd(id, verb, "--combatant", cid, `--${flag}`, val)}`);
    };
    setter("hp", "set-hp", "hp");
    setter("structure", "set-structure", "structure");
    setter("stress", "set-stress", "stress");
    setter("heat", "set-heat", "heat");
    setter("burn", "set-burn", "burn");
    const os = get(c, "current.resources.overshield");
    if (typeof os === "number" && os > 0) out.push(`  - ${cmd(id, "overshield", cid, "--value", os)}`);
    const { keep } = splitResources(c);
    const res = Object.entries(keep).filter(([k]) => k !== "overshield");
    if (res.length > 0) {
      out.push("- [ ] Resources (repair cap, destroyed items, grants…):");
      for (const [k, val] of res) out.push(`  - ${cmd(id, "resource", "set", "--combatant", cid, "--key", k, "--value", val)}`);
    }
    const statuses = Array.isArray(c.statuses) ? c.statuses : [];
    if (statuses.length === 0) out.push("- Statuses: none.");
    else {
      out.push("- [ ] Statuses:");
      for (const st of statuses) out.push(`  - ${statusVerb(id, cid, st)}`);
    }
    const kit = loadout(c);
    if (kit.length > 0) {
      out.push("- [ ] Loadout (check the re-spawn matches; a DESTROYED item is restored by its `destroyed:<instance>` resource line above):");
      for (const k of kit) out.push(`  - ${k}`);
    }
    if (c.objectGroupId !== undefined) out.push(`- [ ] Object group ${j(c.objectGroupId)}: \`add --object … --group ${String(c.objectGroupId)}\` on every section.`);
    if (c.assetId !== undefined) out.push(`- [ ] Map asset ${j(c.assetId)}: re-create with \`add --asset ${String(c.assetId)} --at <cell>\` (a trunk: once, with its --sections/--axis).`);
    if (c.mineProfile !== undefined) out.push(`- [ ] Mine profile ${j(c.mineProfile)}: re-create with \`add --mine\` (see its help).`);
    const charges = spentCharges(c);
    if (charges.length > 0) {
      out.push("- [ ] Spent uses and discharges from the old economy maps (deleted at v18). The ledger key is usually the old key without its `scene_use:`/`limited:` prefix; confirm it against `base.affordances` in `show --json` (a pooled Limited key's `--uses` lands on its `cap.pool` slot):");
      for (const ch of charges) {
        const flags: unknown[] = ["set-charge", "--combatant", cid, "--key", ch.key];
        if (ch.uses !== undefined) flags.push("--uses", ch.uses);
        if (ch.discharged) flags.push("--discharged");
        out.push(`  - was ${ch.was}: ${cmd(id, ...flags)}`);
      }
    }
    const econ = deletedEconomy(c);
    if (econ.defined.length > 0) {
      out.push("- Old action definitions (the re-spawn rebuilds these; check the new action bar offers the same):");
      for (const e of econ.defined) out.push(`  - ${e}`);
    }
    const other = otherUnitState(c);
    if (other.length > 0) {
      out.push("- [ ] Other carried state (no dedicated line above; re-apply or decide by hand):");
      for (const o of other) out.push(`  - ${o}`);
    }
    out.push("- Fields v18+ needs that this blob can't supply:");
    for (const m of missingModernFields(c)) out.push(`  - **fill fresh:** ${m}`);
    const base = isObj(c.base) ? c.base : {};
    const stats = ["maxHp", "armor", "evasion", "edef", "speed", "size", "sensors", "attackBonus", "hull", "agility", "systems", "engineering", "saveTarget", "maxHeat", "maxStructure", "maxStress"]
      .filter((k) => base[k] !== undefined)
      .map((k) => `${k} ${j(base[k])}`);
    if (base.objectProfile !== undefined) stats.push(`objectProfile ${j(base.objectProfile)}`);
    if (base.destructionOutcome !== undefined) stats.push(`destructionOutcome ${j(base.destructionOutcome)}`);
    out.push(`- Old stat block, for spotting a GM \`edit-base\` override (the re-spawn's values win otherwise): ${stats.join(", ")}.`);
  }
  out.push("");
  return out.join("\n");
}

/** Compare a re-created encounter against the captured old one. Returns the report and a pass flag. */
export function verify(oldState: Obj, newState: Obj): { lines: string[]; ok: boolean } {
  const lines: string[] = [];
  let ok = true;
  const check = (label: string, a: unknown, b: unknown): void => {
    const same = j(a ?? null) === j(b ?? null);
    if (!same) ok = false;
    lines.push(same ? `  ok    ${label}` : `  DIFF  ${label}: was ${j(a ?? null)}, now ${j(b ?? null)}`);
  };
  lines.push(`encounter ${j(oldState.id)} (v${j(oldState.schemaVersion)}) -> ${j(newState.id)} (v${j(newState.schemaVersion)})`);
  for (const f of CARRIED_ENCOUNTER_FIELDS) {
    // Terrain compares by MECHANICS, not bytes: a flag-format cell and the tile it was converted to
    // (the v20 wall, `decisions/0185`) are the same rules in two shapes.
    if (f === "terrain") check("terrain (mechanics)", terrainMechanics(oldState), terrainMechanics(newState));
    else check(f, get(oldState, f), get(newState, f));
  }
  const newUnits = units(newState);
  const used = new Set<string>();
  for (const [cid, c] of units(oldState)) {
    const match =
      newUnits.find(([nid]) => nid === cid && !used.has(nid)) ?? newUnits.find(([nid, n]) => n.name === c.name && !used.has(nid));
    lines.push(`unit ${cid} (${String(c.name)})${match && match[0] !== cid ? ` -> matched by name to ${match[0]}` : ""}`);
    if (match === undefined) {
      ok = false;
      lines.push("  DIFF  missing from the re-created encounter");
      continue;
    }
    used.add(match[0]);
    const n = match[1];
    for (const f of CARRIED_UNIT_FIELDS) check(f, get(c, f), get(n, f));
    check("current.resources (play state)", splitResources(c).keep, splitResources(n).keep);
    check("statuses", c.statuses, n.statuses);
    for (const k of Object.keys(c).filter((key) => !KNOWN_UNIT_KEYS.has(key))) check(k, c[k], n[k]);
    const econ = deletedEconomy(c).spent;
    if (econ.length > 0) {
      lines.push(`  CHECK old spent economy ${econ.join("; ")}`);
      lines.push(`        new current.affordanceState = ${j(get(n, "current.affordanceState") ?? {})}`);
    }
  }
  for (const [nid, n] of newUnits) {
    if (!used.has(nid)) {
      ok = false;
      lines.push(`unit ${nid} (${String(n.name)})\n  DIFF  not in the old encounter`);
    }
  }
  return { lines, ok };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--verify") {
    const [, oldPath, newPath] = args;
    if (oldPath === undefined || newPath === undefined) {
      console.error("usage: --verify <old.json> <new.json>");
      process.exit(2);
    }
    const o = readState(oldPath);
    const n = readState(newPath);
    if ("error" in o || "error" in n) {
      console.error("error" in o ? o.error : "", "error" in n ? n.error : "");
      process.exit(2);
    }
    const { lines, ok } = verify(o.state, n.state);
    console.log(lines.join("\n"));
    console.log(ok ? "\nALL CARRIED FIELDS MATCH" : "\nDIFFERENCES FOUND (see DIFF lines; CHECK lines need a human eye)");
    process.exit(ok ? 0 : 1);
  }
  const all = args.includes("--all");
  const paths = snapshotPaths(args.filter((a) => a !== "--all"));
  if (paths.length === 0) {
    console.error("usage: bun scripts/encounter-recreation-checklist.ts <worldDir | encounter.json>... [--all]");
    process.exit(2);
  }
  for (const p of paths) {
    const r = readState(p);
    if ("error" in r) {
      console.error(r.error);
      continue;
    }
    const v = r.state.schemaVersion;
    if (!all && typeof v === "number" && v >= WALL) {
      console.error(`skipping ${p}: schema v${v} loads as-is`);
      continue;
    }
    console.log(checklist(r.state, p));
  }
}
