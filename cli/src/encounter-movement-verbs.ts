import {
  activeActor,
  mayPlayMove,
  movePathThrough,
  NEAREST_PLACEMENT_DEFAULT_WITHIN,
  nearestPlacement,
  planningTurnState,
  worldFor,
  type Cell,
  type EncounterState,
} from "@lancer-vtt/domain";
import { forecastMove, isRefusedForecast, moveForecastText, MOVE_FORECAST_COPY, type MoveForecast } from "@lancer-vtt/rules";
import { hasFlag, optionValue, type ParsedArgs } from "./args";
import { requestMove, placeToken, teleportToken, standUp, setDoorState } from "./encounter-commands";
import { renderEncounter } from "./encounter-view";
import { EncounterSessionError } from "./encounter-session";
import { EXIT } from "./report";
import { need } from "./argHelpers";
import { type EncCtx, requireCombatantId, parseChoices, cellArg, drive } from "./encounter-verb-context";

/**
 * `move --combatant <ref> --to <q,r> [--no-boost] [--choice prompt=opt ...]` — move (or first-place) a
 * combatant's token to an anchor cell. Sends a **`request_move` intent**, not the raw
 * `move_token` command, because this is the PLAY-mode voluntary-movement checkpoint seam. With
 * an empty checkpoint registry (the production case) it resolves immediately as a silent
 * pass-through: the reducer validates footprint fit, occupancy, on-map, and the Speed budget
 * server-side, and a rejection surfaces as the unchanged authoritative state — `drive`'s generic
 * rejection reporting covers commands and intents alike.
 *
 * When a checkpoint consumer halts the gather (only reachable with an injected consumer — see
 * `haltableMovementCli.integration.test.ts`), this mirrors `vAttack`'s report-callback
 * pattern and surfaces the pending decision, rather than misreporting a false "move applied" off
 * the unchanged pre-move state. `--choice <promptId>=<optionId>` (repeatable) pre-records a
 * checkpoint-offer answer for a non-interactive re-submit that resolves the halt in one shot.
 * Covering Fire's offer takes a path cell too (`at:x,y`, `landing-zone-full-automation` Q5): the move
 * walks there and halts on the shot prompt, and a `move` to the same cell with that prompt answered
 * finishes it.
 * When only a Boost reaches the cell, the room Boosts first, as the browser drag does
 * (`move-auto-boost`); `--no-boost` refuses the Boost, so such a move is rejected.
 *
 * `--via x,y[;x,y…]` sends a chosen route through those cells in order (`landing-zone-full-automation`
 * Q1): the way a Trampler tramples someone, since its own route never crosses a character. Each leg
 * is the cheapest route to the next cell ({@link movePathThrough}); the server checks the whole path.
 */
export const vMove = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "move" });
  if (ref === null) return EXIT.usage;
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "move" });
  if (toRaw === null) return EXIT.usage;
  const choices = parseChoices(parsed);
  const viaRaw = optionValue(parsed, "via");
  return drive(
    ctx,
    (_actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "move" });
      const to = cellArg(state, toRaw, "move --to");
      const path = viaRaw === undefined ? undefined : viaPath({ state, id, viaRaw, to });
      return { type: "intent", intent: requestMove(id, to, { choices, ...(hasFlag(parsed, "no-boost") ? { autoBoost: false } : {}), ...(path !== undefined ? { path } : {}) }) };
    },
    (res) => {
      // The move halted on an unanswered checkpoint `needs_decision` (`haltable-movement` Phase
      // 2's gather) — mirrors `attack`'s handling (`vAttack`): surface the prompt + a
      // re-run hint rather than reporting a false "moved" outcome off zero applied steps (the
      // combatant's position is unchanged — still parked at `from`).
      if (res.prompt) {
        const opts = res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ");
        return ctx.r.out(
          () => console.log(`move ${ref} → (${toRaw}): needs a choice "${res.prompt!.promptId}" — re-run with --choice ${res.prompt!.promptId}=<option>\n  options: ${opts}`),
          { ok: false, needsDecision: res.prompt, combatant: ref },
        );
      }
      // Halted on a reaction another player decides: nothing applied, and the prompt went to them.
      if (res.paused) {
        return ctx.r.out(() => console.log(`move ${ref} → (${toRaw}): held — awaits another player's reaction`), { ok: false, paused: true, combatant: ref });
      }
      // A move can carry resolver warnings from its followups (the bulldoze sweep's "no free space"
      // and no-op-knockback notes, `bulldozeInto`); print them under the headline like `attack` does.
      ctx.r.out(
        () => {
          console.log(`move: ${ref} → (${toRaw})`);
          for (const w of res.warnings) console.log(`  ! ${w}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          state: res.state,
          undoState: res.undoState,
          ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
        },
      );
    },
  );
};

/** The `--via` route: from the mover's cell through each `;`-separated cell to `to`. */
function viaPath(args: { state: EncounterState; id: string; viaRaw: string; to: Cell }): Cell[] {
  const { state, id, viaRaw, to } = args;
  const via = viaRaw.split(";").map((raw) => cellArg(state, raw.trim(), "move --via"));
  const path = movePathThrough(state, state.combatants[id]!, { via, to });
  if (path === null) throw new EncounterSessionError(`move --via: no route from ${id} through ${viaRaw} to ${worldFor(state).key(to)}`);
  return path;
}

/**
 * The human lines for a move forecast: an optional `planning (…)` header, the moves left after the
 * drop, then one line per entry in `MOVE_FORECAST_COPY`'s words (the browser callout's), or
 * `illegal: out of reach` for a `null` forecast. A refused drop (a Boost it needs and cannot take)
 * prints `illegal:` and why, with no moves-left line.
 */
export function forecastLines(args: { state: EncounterState; planning: boolean; forecast: MoveForecast | null }): string[] {
  const { state, planning, forecast } = args;
  const lines: string[] = [];
  if (planning) {
    const actor = activeActor(state.activation);
    const name = actor !== null ? (state.combatants[actor]?.name ?? actor) : null;
    lines.push(name !== null ? `planning (it is ${name}'s turn)` : "planning (between turns)");
  }
  if (forecast === null) return [...lines, "illegal: out of reach"];
  if (isRefusedForecast(forecast)) return [...lines, ...forecast.entries.map((e) => `illegal: ${moveForecastText(e)}`)];
  return [...lines, MOVE_FORECAST_COPY.movesLeft(forecast.moveLeftAfter), ...forecast.entries.map(moveForecastText)];
}

/**
 * `forecast-move --combatant <ref> --to <x,y>` — what moving there now would cause, per
 * `@lancer-vtt/rules`' `forecastMove`: the moves left after it, a needed Boost, Overwatch and
 * authored move reactions (the offers the room's `request_move` gather would raise, in its order),
 * an engagement stop, the hostiles the mover would end Engaged with, and the hostiles that could
 * reach it there next turn. `--via` forecasts the chosen route `move --via` would send, naming who
 * a Trampler's route tramples.
 * Read-only: sends nothing. Reads the session's own state, so a player sees only what the wire
 * sent that player. A mover that may not move now is forecast against `planningTurnState` (a fresh
 * turn where it stands) and the output says so.
 */
export const vForecastMove = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "forecast-move" });
  if (ref === null) return EXIT.usage;
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "forecast-move" });
  if (toRaw === null) return EXIT.usage;
  const viaRaw = optionValue(parsed, "via");
  return drive(ctx, null, (res) => {
    const id = requireCombatantId({ ctx, state: res.state, ref, verb: "forecast-move" });
    const mover = res.state.combatants[id]!;
    const planning = !mayPlayMove(res.state, mover);
    const state = planning ? planningTurnState(res.state, id) : res.state;
    const to = cellArg(res.state, toRaw, "forecast-move --to");
    const path = viaRaw === undefined ? undefined : viaPath({ state, id, viaRaw, to });
    const forecast = forecastMove(state, { moverId: id, to, ...(path !== undefined ? { path } : {}) });
    ctx.r.out(
      () => {
        for (const line of forecastLines({ state: res.state, planning, forecast })) console.log(line);
      },
      { ok: true, combatant: id, planning, legal: forecast !== null && !isRefusedForecast(forecast), forecast: forecast?.entries ?? [], moveLeftAfter: forecast?.moveLeftAfter ?? null },
    );
  });
};

/**
 * `place --combatant <ref> --to <q,r> [--nearest [--within <n>]]` — **authoring placement**
 * (edit mode): drop a combatant's token on any cell its footprint fits, dropping the Speed/path
 * budget `move` enforces. The reducer still validates the *structural* invariants server-side
 * (grid match, on-map, off solid terrain, non-overlapping — a rejection names which, occupant
 * included); only the tactical reachability tier is gone, and structural invariants are never
 * bypassable even by a force-apply verb. GM-only at the server gate — a player's `place` is
 * rejected (it moves within the rules via `move`).
 *
 * `--nearest` resolves the cell against the authoritative welcome snapshot with
 * `nearestPlacement` (the nearest anchor within `--within`, default 3, where the footprint
 * fits), then sends a plain `place_token` to it — no new command, undo unchanged, and a stale
 * snapshot is still refused by the reducer. A relocation is ALWAYS announced (requested cell,
 * chosen cell, distance); a quiet one would be worse than the rejection it replaces. No fit in
 * range fails loudly, naming the radius. projects/placetoken-nearest-valid.
 */
export const vPlace = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "place" });
  if (ref === null) return EXIT.usage;
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "place" });
  if (toRaw === null) return EXIT.usage;
  const nearest = hasFlag(parsed, "nearest");
  const withinRaw = optionValue(parsed, "within");
  if (withinRaw !== undefined && !nearest) return ctx.r.fail("place: --within needs --nearest", EXIT.usage);
  const within = withinRaw === undefined ? NEAREST_PLACEMENT_DEFAULT_WITHIN : Number(withinRaw);
  if (!Number.isInteger(within) || within < 0) {
    return ctx.r.fail(`place: --within must be a non-negative whole number of cells (got "${withinRaw}")`, EXIT.usage);
  }
  let found: { requested: string; placedAt: string; distance: number } | null = null;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "place" });
      const to = cellArg(state, toRaw, "place --to");
      if (!nearest) return placeToken(actorId, id, to);
      const size = state.combatants[id]!.base.size;
      const hit = nearestPlacement(state, { mover: id, size, anchor: to, within });
      const world = worldFor(state);
      if (!hit) {
        throw new EncounterSessionError(`place --nearest: no cell within ${within} of ${world.key(to)} fits ${ref} (Size ${size}); widen with --within <n>`);
      }
      found = { requested: world.key(to), placedAt: world.key(hit.anchor), distance: hit.distance };
      return placeToken(actorId, id, hit.anchor);
    },
    (res) =>
      ctx.r.out(
        () => {
          const f = found;
          if (f === null) console.log(`place: ${ref} → (${toRaw})`);
          else if (f.distance === 0) console.log(`place: ${ref} → (${f.placedAt}) — the requested cell fits`);
          else console.log(`place: ${ref} → (${f.placedAt}) — nearest free cell to requested (${f.requested}), ${f.distance} away`);
          console.log(renderEncounter(res.state));
        },
        { ok: true, ...(found ?? {}), state: res.state, undoState: res.undoState },
      ),
  );
};

/**
 * `teleport --combatant <ref> --to <q,r>` — teleport (RAW Core p.63): an instant move to a **free** cell within the combatant's frozen
 * `base.teleport.range` — the third movement peer to `move`/`place`. The reducer
 * hard-enforces the acting-turn, Immobilized/Stunned, frozen-capability, range, endpoint
 * (off-map/solid terrain/occupied), and flat-1-space-budget walls server-side; a rejection surfaces as
 * the unchanged authoritative state, same as `move`/`place`.
 */
export const vTeleport = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "teleport" });
  if (ref === null) return EXIT.usage;
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "teleport" });
  if (toRaw === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "teleport" });
      return teleportToken(actorId, id, cellArg(state, toRaw, "teleport --to"));
    },
    (res) => ctx.r.out(() => console.log(`teleport: ${ref} → (${toRaw})\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `stand-up <combatant>` — stand up from Prone (RAW Core p.77): removes Prone and zeroes the move budget, replacing the standard move (no action
 * cost, `pos` untouched). The combatant is a positional or `--combatant <ref>`.
 * **Hard-enforced:** the reducer rejects (a logged no-op — the CLI reports the unchanged
 * state) unless that unit is the active actor, carries Prone, is not
 * Immobilized/Stunned/Shut Down/Down and Out, and has its standard move unspent — a unit that
 * already crawled this turn cannot stand.
 */
export const vStandUp = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  if (ref === undefined) {
    return ctx.r.fail("stand-up needs <combatant> (the active unit standing up from Prone)", EXIT.usage);
  }
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "stand-up" });
      return standUp(actorId, id);
    },
    (res) => ctx.r.out(() => console.log(`stand-up ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `door --unit <ref> --open|--shut` — toggle a door's open/shut state: manual-tier, GM-only.
 * `--unit` is any member of the door's object group
 * (or the door itself, if ungrouped) — the reducer resolves the whole group and flips every
 * LIVE section in one batch. **Hard-enforced:** the reducer rejects (a logged no-op) a
 * non-door target, an all-Destroyed group ("rubble has no door"), a no-op toggle, or — on
 * shut — an occupied doorway (names the blocked section + cell).
 */
export const vDoor = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "unit", verb: "door" });
  if (ref === null) return EXIT.usage;
  const openFlag = hasFlag(parsed, "open");
  const shutFlag = hasFlag(parsed, "shut");
  if (openFlag === shutFlag) {
    return ctx.r.fail(`door: needs exactly one of --open or --shut (got open=${openFlag}, shut=${shutFlag})`, EXIT.usage);
  }
  const open = openFlag;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "door" });
      return setDoorState(actorId, id, open);
    },
    (res) => ctx.r.out(() => console.log(`door ${open ? "open" : "shut"} ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};
