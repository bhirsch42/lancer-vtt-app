import { optionValue, optionValues, type ParsedArgs } from "./args";
import { requestGrappleBreak, requestGrappleContest, requestGrappleRelease, requestJockey, requestJockeyMenu, requestRide, requestRideDismount, requestShakeOff } from "./encounter-commands";
import { EncounterSessionError } from "./encounter-session";
import { findCombatant, renderEncounter } from "./encounter-view";
import { EXIT } from "./report";
import { need } from "./argHelpers";
import { type EncCtx, cellArg, drive, parseChoices } from "./encounter-verb-context";

/**
 * `grapple-break <actor>` — the Grapple defender's contested-HULL Quick action (Core Book p.72).
 * Sends a **`request_grapple_break` intent`: the authority reads `actor`'s `Grappled.partner` off
 * its own statuses, hard-rejects (before any dice) if `actor` isn't actually Grappled, then draws
 * the RAW opposed contest (`1d20 + hull` vs `1d20 + hull`, breaker/initiator wins ties)
 * non-interactively. On a breaker win or tie, `Grappled` is cleared on BOTH parties as a separate
 * recorded step; on a loss the grapple persists (the `ContestStep` is still recorded —
 * draw-and-record). The CLI never resolves locally — it reports the authoritative outcome off the
 * recorded steps.
 */
export const vGrappleBreak = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("grapple-break needs <actor> (the Grappled unit attempting to break free)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`grapple-break: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestGrappleBreak(actor.id) };
    },
    (res) => {
      const cleared = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "Grappled");
      const contest = res.resolutionSteps.find((s) => s.op === "contest");
      const won = contest !== undefined && contest.op === "contest" && contest.winner === "challenger";
      ctx.r.out(
        () => {
          const verdict = contest === undefined
            ? "no contest recorded"
            : `${won ? "won" : "lost"} the contest${cleared ? " — Grappled cleared on both" : " — grapple persists"}`;
          console.log(`grapple-break ${actorRef}: ${verdict}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          won,
          cleared,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `grapple-contest <actor>` — the same-Size turn-start contested-HULL tiebreak
 * (Core Book p.69).
 * Sends a **`request_grapple_contest` intent**: RAW-free (0 points, still turn-gated),
 * hard-rejected (before any dice) unless `actor` is acting, Grappled with a resolvable
 * SAME-Size partner, and hasn't spent anything yet this turn. Draws the RAW opposed contest
 * (`1d20 + hull` vs `1d20 + hull`, dispatcher/initiator wins ties) non-interactively, then
 * (re-)stamps the persistent `Grapple Dominance` marker on the winner and re-syncs the loser's
 * grapple-caused Immobilized. The CLI never resolves locally — it reports the authoritative
 * outcome off the recorded steps.
 */
export const vGrappleContest = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("grapple-contest needs <actor> (a Grappled unit dispatching the same-Size tiebreak)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`grapple-contest: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestGrappleContest(actor.id) };
    },
    (res) => {
      const contest = res.resolutionSteps.find((s) => s.op === "contest");
      const won = contest !== undefined && contest.op === "contest" && contest.winner === "challenger";
      const dominanceAdd = res.resolutionSteps.find((s) => s.op === "status_add" && s.status === "Grapple Dominance");
      const dominant = dominanceAdd !== undefined && dominanceAdd.op === "status_add" ? dominanceAdd.target : undefined;
      ctx.r.out(
        () => {
          const verdict = contest === undefined
            ? "no contest recorded"
            : `${won ? "won" : "lost"} the contest${dominant !== undefined ? ` — ${dominant} now dominant` : ""}`;
          console.log(`grapple-contest ${actorRef}: ${verdict}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          won,
          dominant,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `grapple-release <actor>` — the Grapple attacker's unconditional free-action release. Sends a
 * **`request_grapple_release` intent**: a **free action** (0 points, still turn-gated) that clears
 * `Grappled` on both parties — but ONLY if `actor` is the grapple's attacker
 * (`checkGrappleReleaseLegality`, read off the marker's `source`); the defender must
 * `grapple-break` instead. `force grapple-release <actor>` is the GM override (`decisions/0209`):
 * it ends ANY grapple `actor` is party to, past the turn, status and attacker-only checks.
 *
 * Idempotent: a non-Grappled actor resolves to "no change". The CLI never resolves locally — it
 * reports the authoritative outcome off the recorded steps.
 */
export const vGrappleRelease = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const verb = "grapple-release";
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail(`${verb} needs <actor> (either party of the grapple to release/force-end)`, EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`${verb}: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestGrappleRelease(actor.id) };
    },
    (res) => {
      const cleared = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "Grappled");
      ctx.r.out(
        () => {
          console.log(`${verb} ${actorRef}: ${cleared ? "Grappled cleared on both" : "no change (not Grappled)"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          cleared,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `jockey <actor> <target>` — the on-foot pilot's contested-GRIT attach against an adjacent enemy
 * mech (Core Book p.75). Sends a **`request_jockey` intent**: the authority resolves `1d20 + hull`
 * (GRIT) vs `1d20 + hull` (rider wins ties) non-interactively and, on a win-or-tie, lands the
 * paired `Jockeying`/`Jockeyed` markers and assigns the rider's position onto the mech's cell. The
 * CLI never resolves locally — it reports the authoritative outcome off the recorded steps.
 */
export const vJockey = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  const targetRef = parsed.positionals[3];
  if (!actorRef || !targetRef) {
    return ctx.r.fail("jockey needs <actor> <target> (the rider and the mech to Jockey)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`jockey: no actor matching "${actorRef}"`);
      const target = findCombatant(state, targetRef);
      if (!target) throw new EncounterSessionError(`jockey: no target matching "${targetRef}"`);
      return { type: "intent", intent: requestJockey(actor.id, target.id) };
    },
    (res) => {
      const attached = res.resolutionSteps.some((s) => s.op === "status_add" && s.status === "Jockeying");
      const contest = res.resolutionSteps.find((s) => s.op === "contest");
      const won = contest !== undefined && contest.op === "contest" && contest.winner === "challenger";
      ctx.r.out(
        () => {
          const verdict = contest === undefined
            ? "no contest recorded"
            : `${won ? "won" : "lost"} the contest${attached ? " — attached (Jockeying/Jockeyed)" : ""}`;
          console.log(`jockey ${actorRef} → ${targetRef}: ${verdict}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          target: targetRef,
          won,
          attached,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `jockey-menu <actor> --choice distract|shred|damage` — a jockeying rider's repeatable Full action
 * (Core Book p.75). Sends a **`request_jockey_menu` intent**: the authority reads the rider's
 * carrier off its own `Jockeying.partner` and applies the chosen option — Distract (Impaired +
 * Slowed until the carrier's next turn ends), Shred (2 heat), or Damage (4 kinetic,
 * armor-mitigated). The CLI never resolves locally — it reports the authoritative outcome off the
 * recorded steps.
 *
 * **`--choice` carries two unrelated things, and they are told apart by the `=`.** The MENU option
 * is one of the three bare words; a recorded PROMPT ANSWER is `<promptId>=<optionId>`, the same
 * shape every other verb's `--choice` takes (`parseChoices`). They coexist on one flag rather than
 * needing a second one because a menu word never contains `=` and a prompt answer always does —
 * and an answer channel is genuinely needed here: since `silent-equipment-autopick` Phase 3 the
 * Damage option halts on the CARRIER's System Trauma pick (Core p.80), so without it a run against
 * an extra-Structure carrier at low HP would report the prompt, apply nothing, exit
 * `EXIT.needsDecision`, and have no way to move forward.
 *
 *     lvtt encounter jockey-menu rider --choice damage
 *     lvtt encounter jockey-menu rider --choice damage --choice "system_trauma:carrier:2=system:1"
 */
export const vJockeyMenu = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("jockey-menu needs <actor> (the jockeying rider)", EXIT.usage);
  }
  // The menu option is the `--choice` value that is NOT a `<prompt>=<option>` pair; `parseChoices`
  // ignores anything without an `=`, so the two readings of the flag never collide.
  const choice = optionValues(parsed, "choice").find((v) => !v.includes("="));
  if (choice !== "distract" && choice !== "shred" && choice !== "damage") {
    return ctx.r.fail(`jockey-menu: --choice must be one of distract|shred|damage (got "${choice}")`, EXIT.usage);
  }
  const choices = parseChoices(parsed);
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`jockey-menu: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestJockeyMenu(actor.id, choice, choices) };
    },
    (res) => {
      ctx.r.out(
        () => {
          console.log(`jockey-menu ${actorRef} (${choice}): ${res.resolutionSteps.length} step(s) applied`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          choice,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `ride <actor> <target>` — the on-foot pilot's consent-based allied MOUNT against an adjacent,
 * SAME-SIDE willing ally mech (Core Book p.70). Sends a **`request_ride` intent**: structurally
 * Jockey's sibling with the side gate INVERTED (same-side required, not mismatch) and NO contest —
 * the authority attaches unconditionally (no dice) and, on success, lands the paired
 * `Riding`/`Ridden` markers and assigns the rider's position onto the mech's cell. The CLI never
 * resolves locally — it reports the authoritative outcome off the recorded steps.
 */
export const vRide = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  const targetRef = parsed.positionals[3];
  if (!actorRef || !targetRef) {
    return ctx.r.fail("ride needs <actor> <target> (the rider and the willing ally mech to Ride)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`ride: no actor matching "${actorRef}"`);
      const target = findCombatant(state, targetRef);
      if (!target) throw new EncounterSessionError(`ride: no target matching "${targetRef}"`);
      return { type: "intent", intent: requestRide(actor.id, target.id) };
    },
    (res) => {
      const attached = res.resolutionSteps.some((s) => s.op === "status_add" && s.status === "Riding");
      ctx.r.out(
        () => {
          console.log(`ride ${actorRef} → ${targetRef}: ${attached ? "attached (Riding/Ridden)" : "no attach recorded"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          target: targetRef,
          attached,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `ride-dismount <actor> --to <cell>` — the riding rider's own explicit allied-DISMOUNT Full
 * action (Core Book p.70): "when you DISMOUNT, you are placed in
 * an adjacent space – if there are no free spaces, you cannot DISMOUNT." Sends a
 * **`request_ride_dismount` intent**: the authority reads `<actor>`'s carrier off its own
 * `Riding.partner`, checks `--to` is adjacent to the carrier with a free Size-0.5 footprint
 * (rejected before any dice otherwise), then clears the `Riding`/`Ridden` pair and assigns the
 * rider's position onto `--to` (a plain assignment, never `move_token` — spends no movement
 * budget). The CLI never resolves locally — it sends the intent and reports the authoritative
 * outcome.
 */
export const vRideDismount = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("ride-dismount needs <actor> (the riding pilot dismounting)", EXIT.usage);
  }
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "ride-dismount" });
  if (toRaw === null) return EXIT.usage;
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`ride-dismount: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestRideDismount(actor.id, cellArg(state, toRaw, "ride-dismount --to")) };
    },
    (res) => {
      const detached = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "Riding");
      ctx.r.out(
        () => {
          console.log(`ride-dismount ${actorRef}: ${detached ? "dismounted (Riding/Ridden cleared)" : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          detached,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `shake-off <actor>` — the Jockeyed carrier's own contested-HULL Full action to throw off its
 * rider (Core Book p.75). Sends a **`request_shake_off` intent**: the authority reads the carrier's
 * rider off its own `Jockeyed.partner` and resolves `1d20 + hull` (the carrier is the challenger)
 * vs `1d20 + hull` (GRIT) non-interactively — on a carrier win-or-tie, both `Jockeying`/`Jockeyed`
 * markers clear. The CLI never resolves locally — it reports the authoritative outcome off the
 * recorded steps.
 */
export const vShakeOff = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("shake-off needs <actor> (the Jockeyed mech attempting to throw off its rider)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`shake-off: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestShakeOff(actor.id) };
    },
    (res) => {
      const cleared = res.resolutionSteps.some((s) => s.op === "status_remove" && s.status === "Jockeyed");
      const contest = res.resolutionSteps.find((s) => s.op === "contest");
      const won = contest !== undefined && contest.op === "contest" && contest.winner === "challenger";
      ctx.r.out(
        () => {
          const verdict = contest === undefined
            ? "no contest recorded"
            : `${won ? "won" : "lost"} the contest${cleared ? " — rider thrown off" : " — rider still aboard"}`;
          console.log(`shake-off ${actorRef}: ${verdict}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          won,
          cleared,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};
