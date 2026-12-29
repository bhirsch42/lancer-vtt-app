import { dismountedPilotIdFor } from "@lancer-vtt/rules";
import { optionValue, type ParsedArgs } from "./args";
import { requestHide, requestDisengage, requestShutDown, requestBootUp, requestEngageCompCon, requestTakeBackCompCon, requestSelfDestruct, requestDismount, requestEject, requestMount, requestReload, requestSearch } from "./encounter-commands";
import { EncounterSessionError } from "./encounter-session";
import { findCombatant, renderEncounter } from "./encounter-view";
import { EXIT } from "./report";
import { need } from "./argHelpers";
import { type EncCtx, cellArg, drive } from "./encounter-verb-context";

/**
 * `hide <actor>` — the stealth Quick action (project `hide-search`). Sends a **`request_hide`
 * intent**: the authority auto-checks the cover precondition (`checkHideCover` over the live
 * LoS/cover geometry) — if the unit is in the open (any hostile has a clear line with no cover)
 * it's hard-rejected — and on success lands the `Hidden` targeting-gate status, charged as a Quick
 * action. `force hide <actor>` is the GM override (`decisions/0209`): Hidden past every rule check.
 *
 * Self-target only (you Hide yourself); the CLI never resolves locally — it sends the intent and
 * reports the authoritative outcome off the recorded `status_add` step.
 */
export const vHide = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const verb = "hide";
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail(`${verb} needs <actor> (the unit to make Hidden)`, EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`${verb}: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestHide(actor.id) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "status_add" && s.status === "Hidden");
      ctx.r.out(
        () => {
          console.log(`${verb} ${actorRef}: ${applied ? "Hidden applied" : "no change (already Hidden)"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `disengage <actor>` — the mech's movement-immunity **Full action** (Core Book p.74). Sends a
 * **`request_disengage` intent**: the authority charges the Full action (2 points) and, unlike
 * `hide`, carries no legality gate — it lands a first-class `Disengaged` status
 * (`target_next_turn_end`, expiring at the actor's OWN turn end) that (1) suppresses the engagement
 * mid-move stop for the rest of this turn (the movement overlay/reducer agree by construction) and
 * (2) hard-rejects a reaction attack targeting the actor. Engaged (the adjacency status + its
 * ranged Difficulty) is NOT suppressed — RAW scopes Disengage to movement, not the Engaged
 * condition itself. The CLI never resolves locally — it sends the intent and reports the
 * authoritative outcome off the recorded `status_add` step.
 */
export const vDisengage = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("disengage needs <actor> (the unit to Disengage)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`disengage: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestDisengage(actor.id) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "status_add" && s.status === "Disengaged");
      ctx.r.out(
        () => {
          console.log(`disengage ${actorRef}: ${applied ? "Disengaged applied" : "no change (already Disengaged)"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `shutdown <actor>` — the mech's reactor self-shutdown **Quick action** (Core Book p.71). Sends a
 * **`request_shutdown` intent**: the authority clears all heat + Exposed, ends every tech-caused
 * status (the `cause` stamp — a structure-caused Impaired survives), and lands the composite **Shut
 * Down** status (Stunned indefinitely + hard tech-immunity) until a `bootup`. No legality gate (RAW
 * attaches none to taking Shut Down) — the CLI never resolves locally, it sends the intent and
 * reports the authoritative outcome off the recorded `status_add` step.
 */
export const vShutDown = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("shutdown needs <actor> (the unit to Shut Down)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`shutdown: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestShutDown(actor.id) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "status_add" && s.status === "Shut Down");
      ctx.r.out(
        () => {
          console.log(`shutdown ${actorRef}: ${applied ? "Shut Down applied" : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `bootup <actor>` — the mech's reactor restart **Full action** (Core Book p.72). Sends a
 * **`request_boot_up` intent**: the authority removes the `Shut Down` status — that's the whole
 * action — hard-rejecting (before any dice) when the actor isn't currently Shut Down (nothing to
 * boot up). The CLI never resolves locally — it sends the intent and reports the authoritative
 * outcome off the recorded `status_remove` step.
 */
export const vBootUp = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("bootup needs <actor> (the unit to Boot Up)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`bootup: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestBootUp(actor.id) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "Shut Down");
      ctx.r.out(
        () => {
          console.log(`bootup ${actorRef}: ${applied ? "Shut Down cleared" : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `engage-compcon <actor>` — the mech's protocol handoff to its own COMP/CON (Core Book p.71).
 * Sends a **`request_engage_compcon` intent**: the authority hard-rejects (before any dice) when
 * `<actor>` carries no cascade-immune AI system (`tg_ai` + `tg_no_cascade` — "no COMP/CON to
 * engage"), or is already Engaged (idempotent no-op — the persistent marker IS the
 * once-constraint); otherwise it's a free **protocol** (0 action points) that lands the
 * `"COMP/CON Engaged"` status, under which the pilot's talents and core bonuses stop working (Core
 * p.106). The CLI never resolves locally — it sends the intent and reports the authoritative
 * outcome off the recorded `status_add` step.
 */
export const vEngageCompCon = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("engage-compcon needs <actor> (the unit engaging its COMP/CON)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`engage-compcon: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestEngageCompCon(actor.id) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "status_add" && s.status === "COMP/CON Engaged");
      ctx.r.out(
        () => {
          console.log(`engage-compcon ${actorRef}: ${applied ? "COMP/CON Engaged" : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `take-back-compcon <actor>` — the pilot takes control back from COMP/CON (Core p.106), a
 * **protocol**. Sends a `request_take_back_compcon` intent; the authority rejects it unless
 * `<actor>` is Engaged, it's the start of its own turn on a later turn than the Engage, and its
 * pilot is aboard. Reports the outcome off the recorded `status_remove` step.
 */
export const vTakeBackCompCon = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("take-back-compcon needs <actor> (the mech whose pilot takes control back)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`take-back-compcon: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestTakeBackCompCon(actor.id) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "COMP/CON Engaged");
      ctx.r.out(
        () => {
          console.log(`take-back-compcon ${actorRef}: ${applied ? "pilot in control" : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        { ok: true, actor: actorRef, applied, events: res.events, state: res.state, undoState: res.undoState },
      );
    },
  );
};

/**
 * `dismount <mech> --to <cell>` — the mech's pilot-ejection **Full action** (Core Book p.70). Sends
 * a **`request_dismount` intent**: the authority spawns the on-foot pilot from the mech's frozen
 * pilot block (`base.pilotBlock`) at the adjacent `--to` cell (rejected — before any dice — if it
 * isn't a free adjacent space), lands `Unpiloted` on the mech (partnered to the new pilot
 * combatant), stamps the pilot into `activated` for the round (the double-activation guard), and
 * ends the mech's turn (Option A). Unlike `shutdown`/`bootup`, this reaches the generic
 * status-legality wall — a Stunned/Shut-Down mech may still Dismount (RAW p.78,
 * `STUNNED_ACTION_EXCEPTIONS`). The CLI never resolves locally — it sends the intent and reports
 * the authoritative outcome.
 */
export const vDismount = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("dismount needs <mech> (the unit to Dismount)", EXIT.usage);
  }
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "dismount" });
  if (toRaw === null) return EXIT.usage;
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`dismount: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestDismount(actor.id, cellArg(state, toRaw, "dismount --to")) };
    },
    (res) => {
      const mech = findCombatant(res.state, actorRef);
      const pilotId = mech ? dismountedPilotIdFor(mech.id) : undefined;
      const spawned = pilotId !== undefined && res.state.combatants[pilotId] !== undefined;
      ctx.r.out(
        () => {
          console.log(`dismount ${actorRef}: ${spawned ? `pilot ${pilotId} on foot` : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          pilotId: spawned ? pilotId : undefined,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `eject <mech> --to <cell>` — the mech's pilot-ejection **Quick action**
 * (Core Book p.70). Sends a **`request_eject` intent**: the
 * authority spawns the on-foot pilot at the `--to` cell (within fly 6 of the mech, occupancy-
 * checked), lands `Unpiloted` + `Impaired` on the mech plus the Eject lockout (rejected if
 * already locked out — Full Repair clears it), stamps the pilot into `activated`, and ends the
 * mech's turn. Mirrors `dismount` — reaches the same generic status-legality wall.
 */
export const vEject = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("eject needs <mech> (the unit to Eject)", EXIT.usage);
  }
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "eject" });
  if (toRaw === null) return EXIT.usage;
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`eject: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestEject(actor.id, cellArg(state, toRaw, "eject --to")) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "resource_set" && s.key === "eject_lockout");
      const mech = findCombatant(res.state, actorRef);
      const pilotId = mech ? dismountedPilotIdFor(mech.id) : undefined;
      const spawned = pilotId !== undefined && res.state.combatants[pilotId] !== undefined;
      ctx.r.out(
        () => {
          console.log(`eject ${actorRef}: ${applied ? `ejected — pilot ${pilotId} on foot, Eject locked out until Full Repair` : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          pilotId: spawned ? pilotId : undefined,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `mount <pilot> --mech <ref>` — the on-foot pilot's own **Full action** (Core Book p.70). Sends a
 * **`request_mount` intent**: the authority verifies `--mech` is this pilot's OWN Unpiloted mech
 * (the `Unpiloted` status's `partner`) and adjacent, clears `Unpiloted`, stamps the mech into
 * `activated` (the double-activation guard), and removes the pilot combatant. Routed off early
 * (like `bootup`) — never reaches the generic status-legality wall (a Stunned MECH can't initiate
 * its own mounting; Mount is dispatched by the pilot). The CLI never resolves locally.
 */
export const vMount = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("mount needs <pilot> (the on-foot pilot mounting)", EXIT.usage);
  }
  const mechRef = need({ r: ctx.r, parsed, key: "mech", verb: "mount" });
  if (mechRef === null) return EXIT.usage;
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`mount: no actor matching "${actorRef}"`);
      const mech = findCombatant(state, mechRef);
      if (!mech) throw new EncounterSessionError(`mount: no mech matching "${mechRef}"`);
      return { type: "intent", intent: requestMount(actor.id, mech.id) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "Unpiloted");
      ctx.r.out(
        () => {
          console.log(`mount ${actorRef} → ${mechRef}: ${applied ? "mounted, Unpiloted cleared" : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          mech: mechRef,
          applied,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `reload <pilot> [--weapon <id>]` — the on-foot pilot's own **Quick action** (Core Book p.75).
 * Sends a **`request_reload` intent**: the authority clears the named (`--weapon`, a weapon
 * instance key — see `attack --weapon`) — or, absent `--weapon`, the pilot's FIRST — Loading
 * weapon's `loaded:<instanceKey>` resource back to true absence (`weapon-tag-mechanics`'s shape).
 * Rejected (before any dice — Reload draws none) if the actor isn't a pilot, carries no matching
 * Loading weapon, or that weapon is already loaded. Reaches the generic
 * budget/once-per-turn/status-legality seam (unlike `mount`/`bootup`'s early routing) — RAW's "once
 * per turn" applies. The CLI never resolves locally — it sends the intent and reports the
 * authoritative outcome off the recorded `resource_clear` step.
 */
export const vReload = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("reload needs <pilot> (the on-foot pilot reloading)", EXIT.usage);
  }
  const weapon = optionValue(parsed, "weapon");
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`reload: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestReload(actor.id, weapon) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "resource_clear" && s.key.startsWith("loaded:"));
      ctx.r.out(
        () => {
          console.log(`reload ${actorRef}: ${applied ? "reloaded" : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `self-destruct <actor> [--at 1|2|3]` — the mech's reactor self-destruct **Quick action** (Core
 * Book pp.71-72). Sends a **`request_self_destruct` intent**: the authority arms (or re-arms) the
 * reactor-meltdown countdown to `--at` turns (default 1 — RAW "the end of your next turn"; 2 or 3
 * for "within the following two rounds"). The countdown decrements at this mech's own next
 * `activate-unit` and — if it's reached 0 — the BURST-2 meltdown blast fires at THAT turn's end.
 * Re-issuing re-arms (overwrites, doesn't stack). The CLI never resolves locally — it sends the
 * intent and reports the authoritative outcome off the recorded `resource_set` step.
 */
export const vSelfDestruct = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("self-destruct needs <actor> (the unit arming Self-Destruct)", EXIT.usage);
  }
  const atRaw = optionValue(parsed, "at");
  const at = atRaw === undefined ? 1 : Number(atRaw);
  if (!Number.isInteger(at) || at < 1 || at > 3) {
    return ctx.r.fail(`self-destruct: --at must be an integer 1-3 (got "${atRaw}")`, EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`self-destruct: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestSelfDestruct(actor.id, at) };
    },
    (res) => {
      const applied = res.resolutionSteps.some((s) => s.op === "resource_set" && s.key === "meltdown_countdown" && s.val === at);
      ctx.r.out(
        () => {
          console.log(`self-destruct ${actorRef}: ${applied ? `armed at ${at}` : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          applied,
          at,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `search <actor> <target>` — the stealth-countering Quick action. Sends a **`request_search`
 * intent**: the authority hard-rejects (before any dice) on budget → the searcher's **Sensors
 * range** (`checkTechRange`) → **line of sight** (`checkSearchLoS`), then draws the RAW opposed
 * contest (`1d20 + searcher.systems` vs `1d20 + target.agility`, initiator wins ties)
 * non-interactively — Search never round-trips a `needs_decision`. On a searcher win or tie the
 * target's `Hidden` status is cleared as a separate recorded step; searching a non-Hidden target is
 * a legal no-op. The CLI never resolves locally — it reports the authoritative outcome off the
 * recorded steps.
 */
export const vSearch = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  const targetRef = parsed.positionals[3];
  if (!actorRef || !targetRef) {
    return ctx.r.fail("search needs <actor> <target> (the searcher and the unit to Search)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`search: no actor matching "${actorRef}"`);
      const target = findCombatant(state, targetRef);
      if (!target) throw new EncounterSessionError(`search: no target matching "${targetRef}"`);
      return { type: "intent", intent: requestSearch(actor.id, target.id) };
    },
    (res) => {
      const revealed = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "Hidden");
      const contest = res.resolutionSteps.find((s) => s.op === "contest");
      const won = contest !== undefined && contest.op === "contest" && contest.winner === "challenger";
      ctx.r.out(
        () => {
          const verdict = contest === undefined
            ? "no contest recorded"
            : `${won ? "won" : "lost"} the contest${revealed ? " — target revealed" : " — no reveal (already not Hidden, or the searcher lost)"}`;
          console.log(`search ${actorRef} → ${targetRef}: ${verdict}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          target: targetRef,
          won,
          revealed,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};
