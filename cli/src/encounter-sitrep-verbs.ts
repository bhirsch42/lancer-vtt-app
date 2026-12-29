import { spawnObject, seedSitrep, sitrepStatus, sitrepClearance, clearancePercent, type SitrepClearance } from "@lancer-vtt/rules";
import { type Side, type SitrepConfig, type SitrepZone, type SitrepZoneKind, SITREP_TYPES, SITREP_ZONE_KINDS, isSitrepType } from "@lancer-vtt/domain";
import { err, ok, type Result } from "@lancer-vtt/shared";
import { optionValue, optionValues, type ParsedArgs } from "./args";
import { addCombatant, setSitrep } from "./encounter-commands";
import { EncounterSessionError } from "./encounter-session";
import { combatantSummary, renderEncounter } from "./encounter-view";
import { EXIT } from "./report";
import type { NeedArgs } from "./argHelpers";
import { type EncCtx, drive } from "./encounter-verb-context";

/**
 * The zone kind a `--zone` argument gets when it doesn't name one — the kind that sitrep
 * type's predicate actually reads. `escort`/`extraction` are absent deliberately: each
 * authors *two* zones of different kinds (`objective` and `extraction`), so there is no
 * defensible default and the argument must say which.
 */
export const DEFAULT_ZONE_KIND: Partial<Record<SitrepConfig["type"], SitrepZoneKind>> = {
  clear: "clear",
  control: "control",
  holdout: "control",
  gauntlet: "control",
  recon: "control",
};

const ZONE_SHAPE = "<id>:<x>,<y>,<w>,<h>[:<kind>[:side=pc|npc][:hidden]]";

/**
 * Parse one `--zone <id>:<x>,<y>,<w>,<h>[:<kind>[:side=pc|npc][:hidden]]` argument.
 *
 * A single rect per argument, repeated for a multi-rect zone id — the shape is deliberately
 * flat enough to write inline in a shell script, since that is where encounter setup
 * actually lives. Boundary validation of a hand-typed string, so it answers with a `Result`.
 *
 * The trailing flags reach the two optional {@link SitrepZone} fields: `side=pc|npc` (a
 * deployment zone's owning side) and `hidden` (Recon's GM-only True CZ — without it an
 * authored Recon sitrep has no True CZ at all). An empty kind segment (`cz:1,1,3,3::hidden`)
 * takes the type's default kind, so a flag never forces the kind to be spelled out.
 */
export function parseZoneArg(raw: string, type: SitrepConfig["type"]): Result<SitrepZone, string> {
  const parts = raw.split(":");
  if (parts.length < 2) {
    return err(`--zone "${raw}" must look like ${ZONE_SHAPE}`);
  }
  const [id, rectRaw, kindRaw, ...flags] = parts as [string, string, string | undefined, ...string[]];
  if (id.length === 0) return err(`--zone "${raw}" needs a non-empty id`);
  const numbers = rectRaw.split(",").map((n) => Number(n.trim()));
  if (numbers.length !== 4 || numbers.some((n) => !Number.isInteger(n))) {
    return err(`--zone "${raw}": rect must be four integers <x>,<y>,<w>,<h>`);
  }
  const [x, y, w, h] = numbers as [number, number, number, number];
  if (w < 1 || h < 1) return err(`--zone "${raw}": width and height must be >= 1`);
  if (x < 0 || y < 0) return err(`--zone "${raw}": x and y must be >= 0`);
  const kind = kindRaw === undefined || kindRaw === "" ? DEFAULT_ZONE_KIND[type] : kindRaw;
  if (kind === undefined) {
    return err(`--zone "${raw}": the ${type} sitrep has no single default zone kind — name one, e.g. "${id}:${rectRaw}:objective"`);
  }
  if (!SITREP_ZONE_KINDS.includes(kind as SitrepZoneKind)) {
    return err(`--zone "${raw}": unknown kind "${kind}" (expected ${SITREP_ZONE_KINDS.join(", ")})`);
  }
  let side: Side | undefined;
  let hidden = false;
  for (const flag of flags) {
    if (flag === "hidden" && !hidden) {
      hidden = true;
    } else if ((flag === "side=pc" || flag === "side=npc") && side === undefined) {
      side = flag.slice("side=".length) as Side;
    } else {
      return err(`--zone "${raw}": unknown or repeated flag "${flag}" (expected side=pc|npc, hidden)`);
    }
  }
  return ok({
    id,
    kind: kind as SitrepZoneKind,
    rects: [{ x, y, w, h }],
    ...(side !== undefined ? { side } : {}),
    ...(hidden ? { hidden: true } : {}),
  });
}

/**
 * A 2d-square map extent to seed zone geometry against when the CLI has no live
 * board to read `gridWidth`/`gridHeight` from (`sitrep set`'s `--map-w`/`--map-h`
 * default). Arbitrary but reasonable: `seedSitrep`'s placement is deliberately not
 * pixel-perfect, so any modest square works to script a fight.
 */
export const DEFAULT_SEED_MAP_DIM = 20;

/**
 * One line of `clear`-sitrep progress — the terminal half of the read COMBAT.app's HUD shows
 * the table. Shares {@link clearancePercent} with the browser surface so the two can't round
 * differently.
 */
export function clearanceLine(c: SitrepClearance): string {
  if (c.total === 0) return `landing zone: no clear-kind zone authored yet (nothing to clear)`;
  const per = c.zones.length > 1 ? ` [${c.zones.map((z) => `${z.zoneId} ${z.clear}/${z.total}`).join(", ")}]` : "";
  return `landing zone: ${c.clear}/${c.total} cells clear (${clearancePercent(c)}%) — ${c.obstructed} to go${per}`;
}

/** Parse an optional `--key value` as a positive integer, or fail (usage error) if given but invalid. */
export function optionalPositiveInt(args: NeedArgs): number | undefined | null {
  const { r, parsed, key, verb } = args;
  const raw = optionValue(parsed, key);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    r.fail(`${verb}: --${key} must be a positive integer (got "${raw}")`, EXIT.usage);
    return null;
  }
  return n;
}

/**
 * `sitrep set|show|clear` — the sitrep authoring surface, a ws client of the authoritative
 * server like every other `lvtt encounter` verb.
 *
 *   - `sitrep set <type> [--round-limit n] [--map-w n --map-h n]` builds a seeded
 *     `SitrepConfig` (via `seedSitrep`, over `--map-w`/`--map-h` or
 *     {@link DEFAULT_SEED_MAP_DIM} if omitted) and issues `set_sitrep`.
 *     `--round-limit` overrides the seed's RAW default round limit.
 *   - `sitrep show` reads back the authoritative `sitrep` (zones, kinds, round
 *     limit) — or a clear "no sitrep (deathmatch)" when unset.
 *   - `sitrep clear` issues `set_sitrep` with `null` (back to deathmatch).
 *   - `sitrep status` reads back the pinned victory-condition read (phase/winner/scores/
 *     roundsRemaining) — no mutation, mirrors `show`'s no-command `drive(ctx, null, …)` shape.
 *   - `sitrep spawn-objective [--size n] [--combatant-id id] [--name name]`
 *     spawns the Escort/Extraction Objective — `spawnObject` at the RAW
 *     sitrep-objective stat block (Evasion 10 / E-Def 10 / 0 Armor / 10 HP×SIZE,
 *     Core pp. 269–270) — and links it via `sitrep.objectiveId` in ONE atomic
 *     command: `{ type: "batch", commands: [add_combatant, set_sitrep] }` (one
 *     undo step, no partial-linked state observable in between). Requires an
 *     escort or extraction sitrep already `set` (fails otherwise — linking makes
 *     no sense against Control/Holdout/Gauntlet/Recon/deathmatch). The objective's
 *     own movement onto the board is the existing `move_token`/`place_token` —
 *     this verb only spawns + links, it does not place, and takes no `--cell`.
 *   - `sitrep link-objective <combatantId>` points `sitrep.objectiveId` at a combatant
 *     that ALREADY EXISTS, rather than spawning one. This is how the `clear` sitrep's
 *     terraforming rig — an NPC from the session pack, placed by `encounter add --npc` —
 *     gets wired as the loss condition. Rejects an unknown id: a dangling `objectiveId`
 *     reads to `clearStatus` as "the rig is gone," i.e. an instant loss.
 *
 * **The `clear` type** rides all of the above unchanged — `sitrep set clear` seeds a centered landing zone, `show`/`status`
 * additionally print its clearance ({@link clearanceLine}). Note `sitrep clear` (the
 * subcommand, "back to deathmatch") and `sitrep set clear` (the type) are different
 * things; the `set` positional keeps them unambiguous.
 */
export const vSitrep = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2];

  if (sub === "spawn-objective") {
    const sizeRaw = optionValue(parsed, "size");
    const size = sizeRaw === undefined ? 1 : Number(sizeRaw);
    if (!Number.isFinite(size) || size <= 0) {
      return ctx.r.fail(`sitrep spawn-objective: --size must be a positive number (got "${sizeRaw}")`, EXIT.usage);
    }
    const combatantId = optionValue(parsed, "combatant-id") ?? crypto.randomUUID();
    const name = optionValue(parsed, "name") ?? "Objective";
    // RAW sitrep-objective stat block (Core pp. 269–270): Evasion 10 / E-Def 10 —
    // per-call overrides `spawnObject` already supports (LL0 DSL Primitives V, P4);
    // Armor stays the default 0 (no Armor, RAW), HP is the RAW-default 10×SIZE.
    const spawn = spawnObject({ combatantId, name, size, evasion: 10, edef: 10 });
    if (!spawn.ok) return ctx.r.fail(spawn.error, EXIT.failed);
    const combatant = spawn.value;

    return drive(
      ctx,
      (actorId, state) => {
        if (!state.sitrep || (state.sitrep.type !== "escort" && state.sitrep.type !== "extraction")) {
          throw new EncounterSessionError(
            `sitrep spawn-objective: needs an escort or extraction sitrep set first (run \`sitrep set escort\` or \`sitrep set extraction\`)`,
          );
        }
        const nextSitrep: SitrepConfig = { ...state.sitrep, objectiveId: combatantId };
        return { type: "batch", commands: [addCombatant(actorId, combatant), setSitrep(actorId, nextSitrep)] };
      },
      (res) => {
        const added = res.state.combatants[combatantId];
        ctx.r.out(
          () => {
            if (added) console.log(`objective spawned → ${combatantSummary(added)}, linked to sitrep.objectiveId\n${renderEncounter(res.state)}`);
            else console.log(`spawn-objective issued for ${combatantId} (server rejected — combatant absent in state)\n${renderEncounter(res.state)}`);
          },
          { ok: true, combatantId, state: res.state, undoState: res.undoState },
        );
      },
    );
  }

  if (sub === "link-objective") {
    // The twin of `spawn-objective`, for a combatant that ALREADY EXISTS. `spawn-objective`
    // is the Escort/Extraction path, where the Objective is an inert prop the sitrep brings
    // into being, so spawning and linking are one atomic step. A `clear` sitrep's tracked
    // combatant is instead a real NPC spawned by `encounter add --npc` long before the sitrep
    // is authored, so it needs a way to point `objectiveId` at an id that already exists.
    const combatantId = parsed.positionals[3];
    if (combatantId === undefined) {
      return ctx.r.fail(`sitrep link-objective: needs a combatant id (\`sitrep link-objective <combatantId>\`)`, EXIT.usage);
    }
    return drive(
      ctx,
      (actorId, state) => {
        if (!state.sitrep) {
          throw new EncounterSessionError(`sitrep link-objective: no sitrep set (run \`sitrep set <type>\` first)`);
        }
        // Fail loudly on a typo'd id rather than silently linking a dangling reference —
        // a `clear` sitrep whose `objectiveId` names nothing reads as an INSTANT LOSS
        // (the rig is "gone"), which is a miserable way to discover a typo mid-session.
        if (!state.combatants[combatantId]) {
          throw new EncounterSessionError(
            `sitrep link-objective: no combatant "${combatantId}" on the board (spawn it first, e.g. \`encounter add --npc <ref>\`)`,
          );
        }
        const nextSitrep: SitrepConfig = { ...state.sitrep, objectiveId: combatantId };
        return setSitrep(actorId, nextSitrep);
      },
      (res) => {
        const linked = res.state.combatants[combatantId];
        ctx.r.out(
          () => console.log(`sitrep.objectiveId → ${combatantId}${linked ? ` (${linked.name})` : ""}\n${renderEncounter(res.state)}`),
          { ok: true, objectiveId: combatantId, state: res.state, undoState: res.undoState },
        );
      },
    );
  }

  if (sub === "show") {
    return drive(ctx, null, (res) => {
      const { sitrep, sitrepProgress } = res.state;
      // Computed once and shared by both the human line and the JSON payload — the board scan is
      // cheap but there is no reason to run it twice for one read.
      const clearance = sitrep?.type === "clear" ? sitrepClearance(res.state, sitrep) : null;
      ctx.r.out(
        () => {
          if (!sitrep) {
            console.log("no sitrep (deathmatch)");
            return;
          }
          // `clear` has no round cap (`terraformer-encounter` ruling 6) — printing one
          // would invite the table to play to a clock that does not exist.
          const cap = sitrep.type === "clear" ? "no round limit" : `round limit ${sitrep.roundLimit}`;
          console.log(`sitrep: ${sitrep.type} (${cap})`);
          for (const z of sitrep.zones) {
            console.log(`  ${z.id} [${z.kind}]${z.hidden ? " (hidden)" : ""} rects=${JSON.stringify(z.rects)}`);
          }
          if (sitrep.objectiveId !== undefined) {
            const tracked = res.state.combatants[sitrep.objectiveId];
            const label = sitrep.type === "clear" ? "rig" : "objective";
            console.log(`  ${label}: ${sitrep.objectiveId}${tracked ? ` (${tracked.name})` : " (NOT ON THE BOARD)"}`);
          }
          if (clearance) console.log(`  ${clearanceLine(clearance)}`);
          if (sitrepProgress) console.log(`  progress: ${JSON.stringify(sitrepProgress.scores)}`);
        },
        {
          ok: true,
          sitrep: sitrep ?? null,
          sitrepProgress: sitrepProgress ?? null,
          clearance,
        },
      );
    });
  }

  if (sub === "status") {
    return drive(ctx, null, (res) => {
      const status = sitrepStatus(res.state);
      const sitrep = res.state.sitrep;
      // The `clear` sitrep's progress read — the number the table watches tick down.
      // Absent for every other type.
      const clearance = sitrep?.type === "clear" ? sitrepClearance(res.state, sitrep) : null;
      ctx.r.out(
        () => {
          const roundsPart = status.roundsRemaining !== undefined ? ` (${status.roundsRemaining} round(s) remaining)` : "";
          if (status.phase === "active") {
            console.log(`sitrep status: active${roundsPart}`);
          } else {
            console.log(`sitrep status: decided — winner: ${status.winner}${roundsPart}`);
          }
          if (status.scores) console.log(`  scores: ${JSON.stringify(status.scores)}`);
          if (clearance) console.log(`  ${clearanceLine(clearance)}`);
        },
        { ok: true, ...status, ...(clearance ? { clearance } : {}) },
      );
    });
  }

  if (sub === "clear") {
    return drive(
      ctx,
      (actorId) => setSitrep(actorId, null),
      (res) => ctx.r.out(() => console.log(`sitrep cleared (deathmatch)\n${renderEncounter(res.state)}`), {
        ok: true,
        state: res.state,
        undoState: res.undoState,
      }),
    );
  }

  if (sub === "set") {
    const typeRaw = parsed.positionals[3];
    if (typeRaw === undefined || !isSitrepType(typeRaw)) {
      return ctx.r.fail(
        `sitrep set: needs a known sitrep type (${SITREP_TYPES.map((t) => t.value).join(", ")}), got "${typeRaw ?? ""}"`,
        EXIT.usage,
      );
    }
    const mapWidth = optionalPositiveInt({ r: ctx.r, parsed, key: "map-w", verb: "sitrep set" });
    if (mapWidth === null) return EXIT.usage;
    const mapHeight = optionalPositiveInt({ r: ctx.r, parsed, key: "map-h", verb: "sitrep set" });
    if (mapHeight === null) return EXIT.usage;
    const roundLimit = optionalPositiveInt({ r: ctx.r, parsed, key: "round-limit", verb: "sitrep set" });
    if (roundLimit === null) return EXIT.usage;

    const seeded = seedSitrep({
      type: typeRaw,
      mapWidth: mapWidth ?? DEFAULT_SEED_MAP_DIM,
      mapHeight: mapHeight ?? DEFAULT_SEED_MAP_DIM,
    });
    // `--zone` (repeatable) REPLACES the seeded geometry with authored rects. `seedSitrep`
    // exists to make a sitrep runnable without hand-authoring anything, and its placements are
    // explicitly "reasonable defaults, not pixel-perfect" — which is fine until the zone's
    // exact extent is the design. A landing zone sized so that two size-4 rigs clear it in
    // exactly three rounds is not a shape any default can guess: change its width by four
    // cells and the encounter takes a different number of rounds.
    const zoneArgs = optionValues(parsed, "zone");
    let zones = seeded.zones;
    if (zoneArgs.length > 0) {
      const parsedZones: SitrepZone[] = [];
      for (const raw of zoneArgs) {
        const parsedZone = parseZoneArg(raw, typeRaw);
        if (!parsedZone.ok) return ctx.r.fail(`sitrep set: ${parsedZone.error}`, EXIT.usage);
        parsedZones.push(parsedZone.value);
      }
      zones = parsedZones;
    }
    const sitrep: SitrepConfig = {
      ...seeded,
      zones,
      ...(roundLimit !== undefined ? { roundLimit } : {}),
    };

    return drive(
      ctx,
      (actorId) => setSitrep(actorId, sitrep),
      (res) => ctx.r.out(() => console.log(`sitrep set → ${typeRaw} (round limit ${sitrep.roundLimit})\n${renderEncounter(res.state)}`), {
        ok: true,
        state: res.state,
        undoState: res.undoState,
      }),
    );
  }

  return ctx.r.fail(
    `sitrep: needs a sub-action "set", "show", "status", "spawn-objective", "link-objective", or "clear" (got "${sub ?? ""}")`,
    EXIT.usage,
  );
};
