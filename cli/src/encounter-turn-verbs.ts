import { controlScoreDelta } from "@lancer-vtt/rules";
import { type CombatantId, type EncounterState, type Turn, ACTIONS_PER_TURN, REACTION_SLOT_ALLOWANCE } from "@lancer-vtt/domain";
import type { AttackTarget } from "@lancer-vtt/shared";
import { hasFlag, optionValue, type ParsedArgs } from "./args";
import { activateUnit, boost, prepare, dropPrepare, spendActionUse, endRound, endTurn, setActivation, orderCombatants, requestAttack } from "./encounter-commands";
import { EncounterSessionError } from "./encounter-session";
import { findCombatant, renderEncounter } from "./encounter-view";
import { EXIT } from "./report";
import { need, needEnum } from "./argHelpers";
import { type EncCtx, requireCombatantId, parseChoices, drive } from "./encounter-verb-context";
import { attackTargets, narrateAttackOutcome, narrationLines } from "./attackOutcome";

/**
 * `order --combatant <ref> ...` — set the turn order to the given combatants, in
 * the order the flags appear. Repeatable `--combatant`. The reducer rejects a
 * non-permutation of the current combatants (missing/extra/dupe), surfaced as the
 * unchanged authoritative state.
 */
export const vOrder = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const refs = parsed.options.get("combatant") ?? [];
  if (refs.length === 0) {
    return ctx.r.fail("order requires one or more --combatant <ref> (in order)", EXIT.usage);
  }
  return drive(
    ctx,
    (actorId, state) => {
      const ids: CombatantId[] = [];
      for (const ref of refs) {
        const c = findCombatant(state, ref);
        if (!c) throw new EncounterSessionError(`order: no combatant matching "${ref}"`);
        ids.push(c.id);
      }
      return orderCombatants(actorId, ids);
    },
    (res) => ctx.r.out(() => console.log(renderEncounter(res.state)), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `activate-unit <combatant>` — start a unit's turn (the RAW activation step). Binds the
 * action budget to the unit (the per-activation reset) and fires the start-of-turn hooks
 * (`save_ends` re-save, meltdown tick). The combatant is a positional or `--combatant <ref>`.
 * **Hard-enforced:** the reducer rejects the activation (a logged no-op — the CLI reports the
 * unchanged state) unless nobody is mid-turn and the unit is alive, un-acted, and on the active
 * side. Off-side / out-of-order activation is a GM-only `set-activation` override, not a play
 * command. Distinct from `activate` (which fires an overlay *action* as a resolution intent) — this
 * picks *whose turn it is*.
 */
export const vActivateUnit = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  if (ref === undefined) {
    return ctx.r.fail("activate-unit needs <combatant> (the unit's id/name to activate)", EXIT.usage);
  }
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "activate-unit" });
      return activateUnit(actorId, id);
    },
    (res) => ctx.r.out(
      () => {
        console.log(`activate-unit ${ref}\n${renderEncounter(res.state)}`);
        // A turn-edge trigger's advisory (Regenerator's undo-the-heal note) rides the resolution.
        for (const w of res.warnings) console.log(`  ! ${w}`);
      },
      {
        ok: true,
        state: res.state,
        undoState: res.undoState,
        ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
      },
    ),
  );
};

/**
 * `end-turn <combatant>` — end a unit's turn (the second phase).
 * Fires the end-of-turn hooks (burn tick, `target_next_turn_end` expiry) for the unit and
 * flips the active side (uneven sides finish consecutively). The combatant is a positional
 * or `--combatant <ref>`. **Hard-enforced:** rejected (a logged no-op — the CLI reports the
 * unchanged state) unless that unit is the one currently mid-turn.
 */
export const vEndTurn = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  if (ref === undefined) {
    return ctx.r.fail("end-turn needs <combatant> (the unit currently mid-turn)", EXIT.usage);
  }
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "end-turn" });
      return endTurn(actorId, id);
    },
    (res) => ctx.r.out(
      () => {
        console.log(`end-turn ${ref}\n${renderEncounter(res.state)}`);
        // A turn-edge trigger's advisory (Regenerator's undo-the-heal note) rides the resolution.
        for (const w of res.warnings) console.log(`  ! ${w}`);
      },
      {
        ok: true,
        state: res.state,
        undoState: res.undoState,
        ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
      },
    ),
  );
};

/**
 * `boost <combatant>` — take the Boost Quick action (RAW Core p. 73): grant the active unit
 * **+Speed** of move budget on top of its standard move, charged against the action economy (1
 * action point). The combatant is a positional or `--combatant <ref>`. **Hard-enforced:** the
 * reducer rejects (a logged no-op — the CLI reports the unchanged state) unless that unit is the
 * active actor and a Quick action remains. A unit may Boost more than once a turn, action economy
 * permitting (each costs a Quick action).
 */
export const vBoost = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  if (ref === undefined) {
    return ctx.r.fail("boost needs <combatant> (the active unit taking Boost)", EXIT.usage);
  }
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "boost" });
      return boost(actorId, id, parseChoices(parsed));
    },
    (res) => ctx.r.out(() => console.log(`boost ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `action-use <combatant> --id <actionId> --grain round|scene [--max N]` — spend a per-round or
 * per-scene action use, against the shared usage predicate (`checkActionAvailable`,
 * `@lancer-vtt/rules`'s `economy.ts`). **A synthetic `--id` stands in for a real weapon
 * `Limited`/granted-action id** — that content is not wired through this reducer case yet, so
 * today this verb is the only way to exercise the round/scene grains. `--max` defaults to 1 (RAW's usual "once"). **Hard-enforced:** the
 * reducer rejects (a logged no-op — the CLI reports the unchanged state) a use past `--max` for
 * `--id` this round (cleared by `end-round`) or this encounter (`scene` — never cleared
 * mid-encounter).
 */
export const vActionUse = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  if (ref === undefined) {
    return ctx.r.fail("action-use needs <combatant> (the unit spending the use)", EXIT.usage);
  }
  const actionId = need({ r: ctx.r, parsed, key: "id", verb: "action-use" });
  if (actionId === null) return EXIT.usage;
  const grain = needEnum({ r: ctx.r, parsed, key: "grain", verb: "action-use", allowed: ["round", "scene"] as const });
  if (grain === null) return EXIT.usage;
  const maxRaw = optionValue(parsed, "max");
  let max: number | undefined;
  if (maxRaw !== undefined) {
    max = Number(maxRaw);
    if (!Number.isInteger(max)) {
      return ctx.r.fail(`action-use: --max must be an integer (got "${maxRaw}")`, EXIT.usage);
    }
  }
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "action-use" });
      return spendActionUse({ actorId, combatantId: id, actionId, grain, ...(max !== undefined ? { max } : {}) });
    },
    (res) => ctx.r.out(() => console.log(`action-use ${ref} (${actionId}, ${grain})\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `prepare <combatant> --readied <actionId> --trigger "<text>" [--weapon <id>] [--mount <id>]` —
 * ready a quick action with a freeform trigger (RAW Core pp. 71-72). `--readied` is a v1
 * **attack-shaped-only** quick-verb id (skirmish/ram/grapple/ improvised_attack/quick_tech,
 * amended: preparable === releasable). Weapon requirements: **`skirmish` REQUIRES `--weapon <id>`**
 * (a real loadout weapon, so its Ordnance/Loading gates bite at prepare — a weaponless Skirmish is
 * rejected, since it would bypass those gates and accept an arbitrary Ordnance weapon at release);
 * **`quick_tech` REQUIRES `--weapon act_invade`** (only the Invade flavor is attack-shaped —
 * Scan/Lock On/ Bolster are out of v1 scope, a named deferral); `ram`/`grapple`/`improvised_attack`
 * need no `--weapon` (their synthetic act_* weapon is implied by the verb, no Ordnance risk).
 * `--mount` is an optional display breadcrumb. **Hard-enforced:** a rules-layer reject (v1
 * attack-shaped scope, the Skirmish-needs-a-weapon rule, status legality, Ordnance window, Loading)
 * or a domain reject (not the active actor, no Quick action left, `--readied` already used this
 * turn, already holding, or mid-attack) is a logged no-op — the CLI reports the unchanged state.
 */
export const vPrepare = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  const readiedActionId = optionValue(parsed, "readied");
  const triggerText = optionValue(parsed, "trigger");
  if (ref === undefined) {
    return ctx.r.fail("prepare needs <combatant> (the active unit preparing)", EXIT.usage);
  }
  if (readiedActionId === undefined) {
    return ctx.r.fail("prepare needs --readied <actionId> (the quick action being readied)", EXIT.usage);
  }
  if (triggerText === undefined) {
    return ctx.r.fail("prepare needs --trigger \"<text>\" (the freeform when-X-then-Y condition)", EXIT.usage);
  }
  const weapon = optionValue(parsed, "weapon");
  const mount = optionValue(parsed, "mount");
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "prepare" });
      return prepare(actorId, id, {
        readiedActionId,
        triggerText,
        ...(weapon !== undefined ? { weapon } : {}),
        ...(mount !== undefined ? { mount } : {}),
      });
    },
    (res) => ctx.r.out(() => console.log(`prepare ${ref} (${readiedActionId})\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `drop-prepare <combatant>` — voluntarily drop a held action, lifting the reaction lockout (RAW:
 * "you may voluntarily drop the hold to regain your reactions"). A no-op (never rejects) when the
 * combatant isn't holding anything.
 */
export const vDropPrepare = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  if (ref === undefined) {
    return ctx.r.fail("drop-prepare needs <combatant> (the unit holding a prepared action)", EXIT.usage);
  }
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "drop-prepare" });
      return dropPrepare(actorId, id);
    },
    (res) => ctx.r.out(() => console.log(`drop-prepare ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `release <preparer> <target> [--weapon <id>] [--profile <p>] [--accuracy <n>] [--choice
 * <p>=<opt>] [--tech] [--push]` — release a HELD action (RAW Core pp. 71-72's "as a reaction, you
 * may … take the readied action"): resolves `preparer`'s ARMED hold out of turn, at `target`,
 * through the ordinary attack resolution ladder — but SKIPPING every gate `prepare` already charged
 * (no action-point charge, no once-per-turn re-stamp, no Ordnance re-check, no
 * reaction-slot/reaction-uses spend, /5) while still re-checking fire-time-variable legality
 * (range/target/Hidden/loaded/tech-immunity/Ram-size). Consumes the Loading load AT FIRE (not at
 * prepare) — `resolve()`'s own unconditional loading-consume step, unchanged from a live attack.
 * Validated server-side against the armed hold (readied verb + weapon must match what `prepare`
 * recorded) before it resolves.
 *
 * **Hard-enforced:** an illegal release (out of range / unloaded / Hidden target / no
 * hold armed / verb-weapon mismatch, …) is a rejected no-op — the hold **stays armed** for a retry
 * within the window (reported via `drive`'s shared stderr `REJECTED —` line, like every other verb). On a
 * legal release the hold is cleared and the lockout lifts as part of the SAME atomic batch as the
 * resolution (so `undo` re-arms it — see the `release` undo proof).
 *
 * **v1 scope: attack-shaped holds only** (a `RequestAttack`-resolved verb — Skirmish, Ram, Grapple,
 * or a Quick-Tech Invade). A held Boost/Hide/Search/Scan/Lock-On/Bolster has no release path
 * through this verb yet — drop it or let it lapse.
 */
export const vRelease = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const preparerRef = parsed.positionals[2];
  const targetRef = parsed.positionals[3];
  if (!preparerRef || !targetRef) {
    return ctx.r.fail("release needs <preparer> <target> [--weapon <id>] [--accuracy <n>]", EXIT.usage);
  }
  const weapon = optionValue(parsed, "weapon");
  const profile = optionValue(parsed, "profile");
  const parsedChoices = parseChoices(parsed);
  // Ram (project melee-control-actions): mirrors `attack`'s own `--push` handling — a Ram
  // release still needs the `ram_push` answer recorded so it never round-trips a prompt.
  const choices =
    weapon === "act_ram"
      ? { ...(parsedChoices ?? {}), ram_push: hasFlag(parsed, "push") ? "push" : "no_push" }
      : parsedChoices;
  const tech = hasFlag(parsed, "tech");
  const accRaw = optionValue(parsed, "accuracy");
  let accuracy = 0;
  if (accRaw !== undefined) {
    const n = Number(accRaw);
    if (!Number.isInteger(n)) return ctx.r.fail(`release: --accuracy must be an integer (got "${accRaw}")`, EXIT.usage);
    accuracy = n;
  }

  // `preState` (the pre-resolution snapshot) lets the report callback read a resolved-segment
  // target's BEFORE hp without trusting the named `targetRef` alone — a released weapon can be
  // an AoE profile that catches targets beyond the one it was aimed at (aoe-attack-headline D2).
  let preState: EncounterState | null = null;

  return drive(
    ctx,
    (_actorId, state) => {
      preState = state;
      const prep = findCombatant(state, preparerRef);
      if (!prep) throw new EncounterSessionError(`release: no preparer matching "${preparerRef}"`);
      const tgt = findCombatant(state, targetRef);
      if (!tgt) throw new EncounterSessionError(`release: no target matching "${targetRef}"`);
      const target: AttackTarget = { kind: "unit", id: tgt.id };
      return {
        type: "intent",
        intent: requestAttack({ attacker: prep.id, target, accuracy, weapon, profile, choices, tech, releasedBy: prep.id }),
      };
    },
    (res) => {
      // The release halted on an unanswered `needs_decision` (release resolves through
      // `requestAttack`, so it can offer a Brace exactly like an ordinary attack) — mirror
      // `attack`'s guard (~line 1270) rather than reading `toHit`/the HP diff off zero applied
      // steps, which would misreport a pending decision as a false "NO RESOLUTION" `ok:true`
      // no-op with the hold silently reported cleared.
      if (res.prompt) {
        const hint =
          res.prompt.answerKind === "direction"
            ? `needs a direction "${res.prompt.promptId}" — re-run with --react-toward <x,y>`
            : `needs a choice "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<option>\n  options: ${res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ")}`;
        ctx.r.out(() => console.log(`release ${preparerRef} → ${targetRef}: ${hint}`), {
          ok: false,
          needsDecision: res.prompt,
          preparer: preparerRef,
          target: targetRef ?? null,
        });
        return;
      }
      const targets = attackTargets(res.resolutionSteps);
      const single = targets.length === 1 ? targets[0]! : undefined;
      // A single-target resolution is exactly ONE segment, so scanning the whole step list
      // below (unfiltered) is equivalent to scanning just that target's segment.
      const tgt = single ? res.state.combatants[single.target] : undefined;
      const afterHp = tgt?.current.hp ?? 0;
      const beforeHp = single ? (preState?.combatants[single.target]?.current.hp ?? afterHp) : 0;
      const tableCheck = single ? res.resolutionSteps.find((s) => s.op === "table_check") : undefined;
      const destroyed = single ? res.resolutionSteps.some((s) => s.op === "destroy" && s.destroyed) : false;
      // The shared narrator (resolution-narration 2.4 wired this site). A release resolves through
      // `requestAttack`, so its recorded shape is an ordinary weapon attack and `about` is
      // populated by the same `refereeIntent.ts` breadcrumb builder the `attack` verb's is.
      const narrated = narrateAttackOutcome(res.resolutionSteps, res.about, (id) => res.state.combatants[id]?.name ?? id);
      ctx.r.out(
        () => {
          // The cleared hold is live activation state (`state.activation.heldActions`), not a
          // recorded step — the narrator by rule cannot read it, so it rides in as a `trailing` row.
          for (const line of narrationLines({ narrated, warnings: res.warnings, trailing: [{ label: "HOLD", text: "cleared" }] })) console.log(line);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          preparer: preparerRef,
          target: single ? single.target : null,
          targets,
          ...(single
            ? {
                beforeHp,
                afterHp,
                damage: single.damage,
                hit: single.outcome === "hit" || single.outcome === "crit",
                ...(tableCheck && tableCheck.op === "table_check" ? { tableRow: tableCheck.row } : {}),
                destroyed,
              }
            : {}),
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `end-round` — open the next round (cross-round alternation). **Hard-enforced:** rejected (a
 * logged no-op — the CLI reports the unchanged state) unless nobody is mid-turn and no able
 * un-acted units remain. The new round opens on the side that did *not* take the last turn (RAW
 * p.60), and the per-round reaction ledger refills.
 *
 * **Embeds Control's per-round score delta** (roll-free-apply): `build` runs on the
 * PRE-end-of-round `state` the driver already fetched, so `controlScoreDelta(state)` reads this
 * round's zone control before it closes. A non-Control (or unset) sitrep computes `{pc:0,npc:0}`,
 * which the reducer applies as a harmless no-op (it only accumulates onto a live `sitrepProgress`,
 * which non-Control fights never have) — always embedding the (possibly-zero) delta is simpler than
 * branching on sitrep type here.
 */
export const vEndRound = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> =>
  drive(
    ctx,
    (actorId, state) => endRound(actorId, controlScoreDelta(state)),
    (res) => ctx.r.out(() => console.log(`end-round\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );

/**
 * `set-activation --side <pc|npc> [--activating <combatant>] [--round <n>] [--activated <ref,…>]
 * [--reactions-spent <ref,…>] [--actions <n>] [--move <n>] [--action-uses <id,…>]` — the GM
 * **Tier-2 override**: force the activation state wholesale, bypassing all hard-enforced
 * legality (the GM's escape hatch for any off-RAW situation, and how an encounter is re-created
 * mid-round).
 *
 * - `--side` is required. `--activating` names the unit to mark mid-turn (omit → nobody).
 *   `--round` overrides the round counter (omit → keep current).
 * - `--activated` REPLACES the set of units that have already acted this round (pass `""` for
 *   nobody); omit it to keep the live set.
 * - `--reactions-spent` makes exactly the named units' reaction slots spent: each named
 *   unit's slot goes to 0 and any other spent slot is refreshed. Omit it to keep the live ledger.
 * - `--actions` / `--move` / `--action-uses` shape the acting unit's remaining budget (actions
 *   left, move left, the once-per-turn ids already used). They need `--activating`; left out,
 *   the budget is fresh.
 *
 * The other ledgers (held actions, named-reaction and round-use caps, the multi-activation tally,
 * turn identity) carry through unchanged. GM-only at the gate.
 */
export const vSetActivation = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const side = optionValue(parsed, "side");
  if (side !== "pc" && side !== "npc") {
    return ctx.r.fail("set-activation needs --side <pc|npc>", EXIT.usage);
  }
  const activatingRef = optionValue(parsed, "activating");
  const roundRaw = optionValue(parsed, "round");
  const list = (key: string): string[] | undefined => {
    const raw = optionValue(parsed, key);
    return raw === undefined ? undefined : raw.split(",").map((x) => x.trim()).filter((x) => x.length > 0);
  };
  const activatedRefs = list("activated");
  const spentRefs = list("reactions-spent");
  const actionUseIds = list("action-uses");
  const intOpt = (key: string): number | undefined | null => {
    const raw = optionValue(parsed, key);
    if (raw === undefined) return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  const actions = intOpt("actions");
  const move = intOpt("move");
  const spentActionsOpt = intOpt("spent-actions");
  const spentMoveOpt = intOpt("spent-move");
  if (actions === null || move === null || spentActionsOpt === null || spentMoveOpt === null) {
    return ctx.r.fail("set-activation: --actions, --move, --spent-actions and --spent-move must be non-negative integers", EXIT.usage);
  }
  const budgetForced = actions !== undefined || move !== undefined || actionUseIds !== undefined || spentActionsOpt !== undefined || spentMoveOpt !== undefined;
  if (activatingRef === undefined && budgetForced) {
    return ctx.r.fail("set-activation: --actions, --move, --action-uses, --spent-actions and --spent-move shape the acting unit's budget, so they need --activating", EXIT.usage);
  }
  return drive(
    ctx,
    (actorId, state) => {
      const ref = (r: string) => requireCombatantId({ ctx, state, ref: r, verb: "set-activation" });
      const activating = activatingRef === undefined ? null : ref(activatingRef);
      const prev = state.activation;
      const round = roundRaw !== undefined ? Number(roundRaw) : prev.round;
      const speed = activating === null ? 0 : (state.combatants[activating]?.base.speed ?? 0);
      // A forced budget is a unit rebuilt MID-turn, so it carries a `spent` counter: without one
      // `turnBudgetVirgin` reads 0/0 and reopens the Ordnance/Protocol "before any other action"
      // window (Core p.105, p.62) for a unit that already acted. --spent-* set it exactly (the
      // recreation checklist emits them); otherwise it is derived from what the remaining budget
      // is short of a fresh one. No budget flag at all keeps a fresh budget with no `spent`.
      const turn: Turn =
        activating === null
          ? { phase: "idle" }
          : {
              phase: "acting",
              actor: activating,
              budget: {
                actions: actions ?? ACTIONS_PER_TURN,
                move: move ?? speed,
                ...(actionUseIds !== undefined ? { actionUses: Object.fromEntries(actionUseIds.map((id) => [id, 1])) } : {}),
                ...(budgetForced
                  ? {
                      spent: {
                        actions: spentActionsOpt ?? Math.max(0, ACTIONS_PER_TURN - (actions ?? ACTIONS_PER_TURN)),
                        move: spentMoveOpt ?? Math.max(0, speed - (move ?? speed)),
                      },
                    }
                  : {}),
              },
            };
      let reactionSlot = prev.reactionSlot;
      if (spentRefs !== undefined) {
        const spent = new Set(spentRefs.map(ref));
        reactionSlot = {};
        for (const [id, n] of Object.entries(prev.reactionSlot)) reactionSlot[id] = spent.has(id) ? 0 : n === 0 ? REACTION_SLOT_ALLOWANCE : n;
        for (const id of spent) reactionSlot[id] = 0;
      }
      return setActivation(actorId, {
        round,
        activeSide: side,
        activated: activatedRefs !== undefined ? activatedRefs.map(ref) : prev.activated,
        reactionSlot,
        reactionUses: prev.reactionUses,
        actionRoundUses: prev.actionRoundUses,
        turn,
        // The ledgers below carry through unchanged: this override targets round, side, turn,
        // the acted set and the reaction slots, not held actions, the multi-activation tally
        // (`npc-multi-activation`), turn identity or live move-reaction declines.
        heldActions: prev.heldActions,
        activationsUsed: prev.activationsUsed,
        turnOrdinal: prev.turnOrdinal,
        ...(prev.moveReactionDeclines !== undefined ? { moveReactionDeclines: prev.moveReactionDeclines } : {}),
      });
    },
    (res) => ctx.r.out(() => console.log(`set-activation\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};
