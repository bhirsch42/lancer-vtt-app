/**
 * The **codex content validator** — the one gate `<world>/codex.json` passes before any
 * of it reaches a room or a socket.
 *
 * **Pure, and deliberately server-free.** It takes text (or already-parsed JSON) and
 * returns a `Result` — no `fs`, no store, no room — so every rejection shape is unit-
 * testable without booting anything, and both the backend loader and any future
 * authoring tool run the *same* gate rather than two that drift. (It does log via
 * `console.warn` on a dropped reference — see below — which is the one place this module
 * is not a pure function of its input; the caller cannot un-know a dropped reference, so
 * the warning belongs here, next to the drop.)
 *
 * **Why a *present but broken* codex is a hard fail-to-boot, unlike `packs/`.** A broken
 * `.lcp` among many is logged and skipped, because the other packs are still good content
 * and the GM keeps playing. The codex is ONE file the GM deliberately placed, so a
 * *structural* error in it (malformed JSON, a missing id, an unknown kind, …) is a hard
 * fail-to-boot; an *absent* codex is silently fine.
 *
 * **A dangling `links`/`location` reference is the one thing that does NOT fail to
 * boot, by default.** The developer hand-edits this file mid-campaign and will, on
 * occasion, remove an entry something else still points at — refusing to boot over one
 * stale cross-link would be the worst failure this system can have. The default drops the
 * reference and warns loudly instead; `{ strict: true }` restores the hard rejection for
 * the repo-versioned seed's own test and CI. See `validateCodexContent`'s own doc comment
 * for the exact rule and `projects/codex-v1/plan.md` §4.
 *
 * Every rejection message names the offending entry (and fact) id and what is wrong with
 * it, because the reader is a GM staring at a server that won't start. The caller adds
 * the file path — this module doesn't know it.
 */
import { ok, err, parseJson, type Result } from "@lancer-vtt/shared";
import {
  CODEX_KINDS,
  type ChartNode,
  type ChartNodeClass,
  type ChartTransit,
  type CodexContent,
  type CodexEntry,
  type CodexEntryId,
  type CodexFact,
  type CodexKind,
} from "./types";

/** A non-empty string, after trimming — every id/name/text field in the file must be one. */
function isFilledString(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

/** An authored `string[]` field (`aliases`/`links`), absent meaning `[]`. */
function readStringArray(
  value: unknown,
  where: string,
  field: string,
): Result<string[], string> {
  if (value === undefined) return ok([]);
  if (!Array.isArray(value)) return err(`${where}: "${field}" must be an array of strings`);
  for (const item of value) {
    if (!isFilledString(item)) return err(`${where}: "${field}" must hold only non-empty strings`);
  }
  return ok(value as string[]);
}

/** Every legal {@link ChartNodeClass}, for validation and for the rejection message. */
const CHART_NODE_CLASSES: readonly ChartNodeClass[] = ["world", "station", "station-incomplete"];

/**
 * One node's transit legs. Each names the far end plus both costs; the far end resolving
 * to a **positioned** node is a second-pass check in {@link validateCodexContent}, where
 * every entry's chart is known.
 */
function readTransits(value: unknown, where: string): Result<ChartTransit[], string> {
  if (value === undefined) return ok([]);
  if (!Array.isArray(value)) return err(`${where}: "chart.transits" must be an array`);
  const out: ChartTransit[] = [];
  for (let i = 0; i < value.length; i++) {
    const raw = value[i] as { to?: unknown; subjective?: unknown; realtime?: unknown } | null;
    if (typeof raw !== "object" || raw === null) {
      return err(`${where}: transit #${i} must be an object with "to", "subjective" and "realtime"`);
    }
    if (!isFilledString(raw.to)) return err(`${where}: transit #${i} needs a non-empty "to" entry id`);
    // Both costs are required, not optional: an edge whose whole reason to exist is
    // "distance is expensive here" and which quotes no cost is a line with nothing to say.
    if (!isFilledString(raw.subjective) || !isFilledString(raw.realtime)) {
      return err(
        `${where}: transit to "${raw.to}" needs both "subjective" and "realtime" costs as non-empty strings`,
      );
    }
    out.push({ to: raw.to, subjective: raw.subjective, realtime: raw.realtime });
  }
  return ok(out);
}

/** The optional chart node — position, designation ladder and transit legs. Authored for `place` entries. */
function readChart(value: unknown, where: string): Result<ChartNode | undefined, string> {
  if (value === undefined) return ok(undefined);
  if (typeof value !== "object" || value === null) {
    return err(`${where}: "chart" must be an object with numeric x and y`);
  }
  const raw = value as Record<string, unknown>;
  const { x, y } = raw;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return err(`${where}: "chart" must be an object with numeric x and y`);
  }
  const node = raw.node;
  if (node !== undefined && (typeof node !== "string" || !CHART_NODE_CLASSES.includes(node as ChartNodeClass))) {
    return err(`${where}: "chart.node" must be one of ${CHART_NODE_CLASSES.join(" | ")} (got ${JSON.stringify(node)})`);
  }
  const designation = raw.designation;
  if (designation !== undefined && !isFilledString(designation)) {
    return err(`${where}: "chart.designation" must be a non-empty string when present`);
  }
  const ratified = raw.ratified;
  if (ratified !== undefined && typeof ratified !== "boolean") {
    return err(`${where}: "chart.ratified" must be true or false when present (absent means "no claim recorded")`);
  }
  const transits = readTransits(raw.transits, where);
  if (!transits.ok) return transits;
  return ok({
    x: x as number,
    y: y as number,
    ...(node !== undefined ? { node: node as ChartNodeClass } : {}),
    ...(designation !== undefined ? { designation } : {}),
    ...(ratified !== undefined ? { ratified } : {}),
    transits: transits.value,
  });
}

/** One entry's facts: ordered, each `{ id, text }`, ids unique **within this entry**. */
function readFacts(value: unknown, where: string): Result<CodexFact[], string> {
  if (!Array.isArray(value)) return err(`${where}: "facts" must be an array`);
  const facts: CodexFact[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const raw = value[i] as { id?: unknown; text?: unknown } | null;
    if (typeof raw !== "object" || raw === null) {
      return err(`${where}: fact #${i} must be an object with an id and text`);
    }
    if (!isFilledString(raw.id)) return err(`${where}: fact #${i} needs a non-empty "id"`);
    if (!isFilledString(raw.text)) {
      return err(`${where}: fact "${raw.id}" needs non-empty "text" — the text IS what a player reads`);
    }
    if (seen.has(raw.id)) {
      return err(`${where}: duplicate fact id "${raw.id}" — fact ids must be unique within their entry`);
    }
    seen.add(raw.id);
    facts.push({ id: raw.id, text: raw.text });
  }
  return ok(facts);
}

/** One entry, minus the cross-link resolution (which needs every entry's id first). */
function readEntry(value: unknown, index: number): Result<CodexEntry, string> {
  if (typeof value !== "object" || value === null) {
    return err(`entry #${index} must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const id = raw.id;
  if (!isFilledString(id)) return err(`entry #${index} needs a non-empty "id"`);
  const where = `entry "${id}"`;
  const name = raw.name;
  if (!isFilledString(name)) return err(`${where}: needs a non-empty "name"`);
  const kind = raw.kind;
  if (typeof kind !== "string" || !CODEX_KINDS.includes(kind as CodexKind)) {
    return err(`${where}: "kind" must be one of ${CODEX_KINDS.join(" | ")} (got ${JSON.stringify(kind)})`);
  }
  const art = raw.art;
  if (art !== undefined && !isFilledString(art)) {
    return err(`${where}: "art" must be a non-empty string when present`);
  }
  // The three optional header fields (see `CodexEntry`) — each a plain non-empty string
  // when present. `location` is additionally cross-checked against the entry set in
  // `validateCodexContent`'s second pass, where every id is known.
  const role = raw.role;
  if (role !== undefined && !isFilledString(role)) {
    return err(`${where}: "role" must be a non-empty string when present`);
  }
  const affiliation = raw.affiliation;
  if (affiliation !== undefined && !isFilledString(affiliation)) {
    return err(`${where}: "affiliation" must be a non-empty string when present`);
  }
  const location = raw.location;
  if (location !== undefined && !isFilledString(location)) {
    return err(`${where}: "location" must be a non-empty entry id when present`);
  }
  const pilot = raw.pilot;
  if (pilot !== undefined && !isFilledString(pilot)) {
    return err(`${where}: "pilot" must be a non-empty pilot id when present`);
  }
  if (pilot !== undefined && kind !== "person") {
    return err(`${where}: "pilot" is set on a ${kind} — only a person entry can be a lancer's file`);
  }
  const facts = readFacts(raw.facts, where);
  if (!facts.ok) return facts;
  const aliases = readStringArray(raw.aliases, where, "aliases");
  if (!aliases.ok) return aliases;
  const links = readStringArray(raw.links, where, "links");
  if (!links.ok) return links;
  const chart = readChart(raw.chart, where);
  if (!chart.ok) return chart;
  return ok({
    id,
    kind: kind as CodexKind,
    name,
    aliases: aliases.value,
    ...(role !== undefined ? { role } : {}),
    ...(affiliation !== undefined ? { affiliation } : {}),
    ...(location !== undefined ? { location } : {}),
    ...(pilot !== undefined ? { pilot } : {}),
    facts: facts.value,
    ...(art !== undefined ? { art } : {}),
    ...(chart.value !== undefined ? { chart: chart.value } : {}),
    links: links.value,
  });
}

/** Options for {@link validateCodexContent} and {@link parseCodexFile}. */
export type ValidateCodexOptions = {
  /**
   * When `true`, an unresolvable `links` or `location` reference is a hard rejection,
   * exactly like every other structural error. When `false` (the default), it is
   * dropped and logged instead — see the function doc comment for why.
   */
  strict?: boolean;
  /**
   * The roster's pilot ids, to resolve each entry's `pilot` against. Absent skips the check
   * (the repo seed is validated with no roster); present, an unknown id is dropped and warned
   * like a dangling `links`/`location` reference, or rejected under `strict`.
   */
  pilotIds?: ReadonlySet<string>;
};

/**
 * Validate already-parsed codex JSON into a {@link CodexContent}.
 *
 * Rejects, each by name: a non-object root, a missing/non-array `entries`, an entry
 * missing or blank `id`/`name`, an unknown `kind`, a duplicate entry id, a malformed or
 * duplicate fact id, a blank fact text, a blank optional header field
 * (`role`/`affiliation`/`location`), a `location` naming an entry that isn't a `place`,
 * a blank `pilot` or one on a non-person entry, two entries naming the same `pilot`,
 * a malformed `chart` (non-numeric coordinates, an unknown `node` class, a blank
 * `designation`, a non-boolean `ratified`, a transit missing either cost), and a transit
 * naming its own node, an unknown entry, or an entry with no chart position. Normalizes
 * omitted `aliases`/`links`/`chart.transits` to `[]`.
 *
 * **A `links` entry or a `location` naming no entry in the file is a SOFT failure, not a
 * hard one, unless `{ strict: true }`.** The same holds for a `pilot` naming no id in `pilotIds`, when
 * the caller passes that set. The developer hand-edits this file mid-campaign
 * and will, on occasion, remove an entry something else still points at — a world that
 * refuses to boot over one stale cross-link is the worst failure this system can have.
 * By default the dangling reference is dropped (the entry keeps the rest of its content;
 * a card simply shows one fewer chip) and one loud `console.warn` line names the
 * offending entry and reference. `{ strict: true }` restores the hard rejection, for the
 * repo-versioned seed's own test and CI, so the shipped seed can never dangle. Structural
 * errors (everything else this function rejects) are fatal in both modes — only
 * reference *resolution* softens. See `decisions/0144`'s data-loss/corruption/robustness
 * carve-out and `projects/codex-v1/plan.md` §4.
 *
 * A chart `transit`'s far end is NOT softened by this — it stays fatal in both modes,
 * because a transit line with no far end is not a lesser version of the edge, it is not
 * an edge at all.
 */
export function validateCodexContent(data: unknown, options: ValidateCodexOptions = {}): Result<CodexContent, string> {
  const strict = options.strict ?? false;
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return err(`the codex must be a JSON object with an "entries" array`);
  }
  const rawEntries = (data as { entries?: unknown }).entries;
  if (!Array.isArray(rawEntries)) {
    return err(`the codex must carry an "entries" array (found ${typeof rawEntries})`);
  }
  const entries: CodexEntry[] = [];
  const byId = new Set<string>();
  const fileOfPilot = new Map<string, CodexEntryId>();
  for (let i = 0; i < rawEntries.length; i++) {
    const entry = readEntry(rawEntries[i], i);
    if (!entry.ok) return entry;
    if (byId.has(entry.value.id)) {
      return err(`duplicate entry id "${entry.value.id}" — entry ids must be unique across the codex`);
    }
    byId.add(entry.value.id);
    const pilot = entry.value.pilot;
    if (pilot !== undefined) {
      const other = fileOfPilot.get(pilot);
      if (other !== undefined) {
        return err(`entries "${other}" and "${entry.value.id}" both name pilot "${pilot}" — a lancer has one file`);
      }
      fileOfPilot.set(pilot, entry.value.id);
    }
    entries.push(entry.value);
  }
  // Cross-links resolve only once every id is known, so this is a second pass rather
  // than a check inside `readEntry` — a file may legitimately link forward.
  const byIdEntry = new Map(entries.map((e) => [e.id, e]));
  const finalEntries: CodexEntry[] = [];
  for (const entry of entries) {
    const links: CodexEntryId[] = [];
    for (const link of entry.links) {
      if (byId.has(link)) {
        links.push(link);
        continue;
      }
      if (strict) {
        return err(`entry "${entry.id}": link "${link}" names no entry in this codex`);
      }
      console.warn(
        `lancer-vtt: codex: entry "${entry.id}": link "${link}" names no entry in this codex — dropping the reference and booting anyway`,
      );
    }

    let location = entry.location;
    if (location !== undefined) {
      const target = byIdEntry.get(location);
      if (target === undefined) {
        if (strict) {
          return err(`entry "${entry.id}": location "${location}" names no entry in this codex`);
        }
        console.warn(
          `lancer-vtt: codex: entry "${entry.id}": location "${location}" names no entry in this codex — dropping the reference and booting anyway`,
        );
        location = undefined;
      } else if (target.kind !== "place") {
        // LAST KNOWN LOCATION is a chart-bound reference (`CodexEntry.location`), so a
        // non-place target would be a dossier row CHART.app can never resolve to a node.
        // This is a structural error, not a resolution one — it stays fatal in both modes.
        return err(
          `entry "${entry.id}": location "${location}" is a ${target.kind}, not a place — LAST KNOWN LOCATION must name a place entry`,
        );
      }
    }

    // A transit edge hangs between two POSITIONED nodes, so the requirement on its far end
    // is a `chart`, not a kind — which is both the precise constraint and a better message
    // than "not a place" for the case that actually happens (an author adds the leg before
    // the destination has coordinates). Never softened — see the function doc comment.
    for (const transit of entry.chart?.transits ?? []) {
      if (transit.to === entry.id) {
        return err(`entry "${entry.id}": transit "to" names its own node — an edge needs two ends`);
      }
      const far = byIdEntry.get(transit.to);
      if (far === undefined) {
        return err(`entry "${entry.id}": transit to "${transit.to}" names no entry in this codex`);
      }
      if (far.chart === undefined) {
        return err(
          `entry "${entry.id}": transit to "${transit.to}" names an entry with no chart position — a transit leg needs a node at both ends`,
        );
      }
    }

    let pilot = entry.pilot;
    if (pilot !== undefined && options.pilotIds !== undefined && !options.pilotIds.has(pilot)) {
      if (strict) {
        return err(`entry "${entry.id}": pilot "${pilot}" names no pilot on the roster`);
      }
      console.warn(
        `lancer-vtt: codex: entry "${entry.id}": pilot "${pilot}" names no pilot on the roster — dropping the reference and booting anyway`,
      );
      pilot = undefined;
    }

    if (links.length === entry.links.length && location === entry.location && pilot === entry.pilot) {
      finalEntries.push(entry);
      continue;
    }
    const { location: _droppedLocation, pilot: _droppedPilot, ...rest } = entry;
    finalEntries.push({
      ...rest,
      links,
      ...(location !== undefined ? { location } : {}),
      ...(pilot !== undefined ? { pilot } : {}),
    });
  }
  return ok({ entries: finalEntries });
}

/**
 * Read the on-disk codex file's raw **text** into a {@link CodexContent}.
 *
 * The JSON parse lives here rather than in the caller so that malformed JSON is one more
 * rejection on the same `Result` channel as every schema violation — a boot path handling
 * one string error, not a string error plus a `try`/`catch`.
 */
export function parseCodexFile(text: string, options: ValidateCodexOptions = {}): Result<CodexContent, string> {
  const data = parseJson<unknown>(text);
  if (!data.ok) return err(`not valid JSON — ${data.error}`);
  return validateCodexContent(data.value, options);
}
