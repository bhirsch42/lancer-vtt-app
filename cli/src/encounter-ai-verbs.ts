import { seededDiceSource } from "@lancer-vtt/rules";
import { type Cell, type EncounterState, type Side, worldFor, type World } from "@lancer-vtt/domain";
import { autoplayActivation, autoplaySide, runMatch, DEFAULT_MAX_ACTIVATIONS, DEFAULT_MAX_STEPS, rankMacroMoves, DirectRefereeHandle, runSweep, aggregateSweep, type AutoplayOutcome, type AutoplayStep, type MacroMove, type MatchObservation, type MatchOp, type SweepReport, type SideAttrition } from "@lancer-vtt/ai";
import { hasFlag, optionValue, type ParsedArgs } from "./args";
import { loadWorldPacks, resolvePacksDir, buildCompendium } from "./roster";
import { runEncounterOnce } from "./encounter-session";
import { renderEncounter } from "./encounter-view";
import { WsMatchHandle } from "./wsMatchHandle";
import { PacedMatchHandle } from "./pacedMatchHandle";
import { EXIT } from "./report";
import { narrateAttackOutcome } from "./attackOutcome";
import { type EncCtx, resolveCombatantId } from "./encounter-verb-context";

/**
 * The exact `lvtt encounter` verb line(s) that would execute a {@link MacroMove} — the
 * honesty seam `cli/proofs/unit-ai-suggest.test.ts` exercises: it copies these lines verbatim and asserts the
 * server accepts every one, zero rejections. A plan with no attack leg emits just the move line
 * (or no line at all for a pure "stay put" hold).
 */
export function planVerbs(encounterId: string, world: World<Cell>, move: MacroMove): string[] {
  const verbs: string[] = [];
  if (move.moveIntent) {
    verbs.push(`lvtt encounter move --combatant ${move.actor} --to ${world.key(move.destination)} --encounter ${encounterId}`);
  }
  const attack = move.attack;
  if (attack?.intent.type === "request_barrage") {
    // A Superheavy fires only in a Barrage (Core p.70), committing its own mount alone.
    verbs.push(`lvtt encounter barrage ${move.actor} --weapon ${attack.weapon} --target ${attack.target.id} --mounts ${(attack.intent.mounts ?? []).join(",")} --encounter ${encounterId}`);
  } else if (attack) {
    verbs.push(`lvtt encounter attack ${move.actor} ${attack.target.id} --weapon ${attack.weapon} --encounter ${encounterId}`);
  }
  return verbs;
}

/**
 * `suggest <unit> [--k n]` — the advisor surface: a READ-ONLY ws client, never a mutating one. Fetches the live authoritative `EncounterState`
 * (a plain read round trip, like `show`/`los` — no intent submitted), runs the `@lancer-vtt/ai`
 * utility advisor (`rankMacroMoves`) for `<unit>`'s current activation, and prints the top-`k`
 * ranked plans with their numbers (hit %/E[dmg], the per-term evaluator breakdown) AND the
 * exact `lvtt encounter` verb(s) ({@link planVerbs}) that would execute the plan verbatim — the
 * generator already proved each one legal against the SAME `checkX` ladder the room enforces
 * (`packages/ai/src/legality.ts`), so submitting them is expected to be accepted, never a guess.
 *
 * The advisor needs the compendium the acting unit's granted actions resolve against
 * (`enumerateActions`) — read LOCALLY from the world's packs (`--packs`/`LVTT_WORLD`). `suggest`
 * never opens a second (roster) websocket, only the one encounter-state read.
 */
export const vSuggest = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2];
  if (!ref) return ctx.r.fail("suggest needs <unit> [--k n]", EXIT.usage);
  const kRaw = optionValue(parsed, "k");
  let k = 5;
  if (kRaw !== undefined) {
    const n = Number(kRaw);
    if (!Number.isInteger(n) || n < 1) return ctx.r.fail(`suggest: --k must be a positive integer (got "${kRaw}")`, EXIT.usage);
    k = n;
  }

  // Read-only: fetch the authoritative encounter over ws, no intent (mirrors `los`/`show`'s
  // `drive(ctx, null, …)` shape). Called directly via `runEncounterOnce` (not `drive`) so an
  // unresolved <unit> ref reports as a real failure exit code, the same read-step precedent
  // `vCommit`'s step 1 uses.
  const res = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });
  const actorId = resolveCombatantId({ ctx, state: res.state, ref, verb: "suggest" });
  if (actorId === null) return EXIT.failed;

  const packsDir = resolvePacksDir(optionValue(parsed, "packs"), ctx.env);
  const packs = await loadWorldPacks(packsDir);
  const compendium = buildCompendium(packs);

  const plans = rankMacroMoves({ state: res.state, actorId, compendium, k });
  const world = worldFor(res.state);

  if (plans.length === 0) {
    ctx.r.out(
      () => console.log(`suggest ${ref}: no legal macro-moves right now (not this unit's activation, or it's incapacitated)`),
      { ok: true, actor: actorId, plans: [] },
    );
    return EXIT.ok;
  }

  ctx.r.out(
    () => {
      console.log(`suggest ${ref} — top ${plans.length} plan(s):`);
      plans.forEach((p, i) => {
        console.log(`  ${i + 1}. ${p.reasoning}`);
        for (const t of p.positionBreakdown.terms) {
          console.log(`       · ${t.name}: value=${t.value.toFixed(2)} × weight=${t.weight} = ${t.contribution.toFixed(2)}`);
        }
        for (const line of planVerbs(res.encounterId, world, p.move)) console.log(`     $ ${line}`);
      });
    },
    {
      ok: true,
      actor: actorId,
      plans: plans.map((p) => ({
        id: p.move.id,
        label: p.move.label,
        score: p.score,
        reasoning: p.reasoning,
        positionBreakdown: p.positionBreakdown,
        ...(p.attackEv ? { attackEv: p.attackEv } : {}),
        moveIntent: p.move.moveIntent,
        attackIntent: p.move.attack?.intent ?? null,
        verbs: planVerbs(res.encounterId, world, p.move),
      })),
    },
  );
  return EXIT.ok;
};

/**
 * A short human-readable line for one `AutoplayStep`'s outcome: an attack's narrated story line,
 * which names every caught target of an area attack in one sentence. `move`/`end_turn` steps just
 * name the op.
 */
export function summarizeAutoplayStep(step: AutoplayStep): string {
  if (step.op === "move") return `move — ${step.plan ? step.plan.move.label : "reposition"}`;
  if (step.op === "end_turn") return "end-turn";
  const nameIn = (id: string) => step.observation.state.combatants[id]?.name ?? id;
  // The shared narrator's story line IS one line and names actor, weapon, target(s) and
  // outcome(s), in the one voice both surfaces use (`resolution-narration` 2.4).
  return narrateAttackOutcome(step.observation.resolutionSteps, step.observation.about, nameIn).story;
}

/**
 * `autoplay <unit> [--max-steps n]` — the receding-horizon driver: the **thinnest possible ws
 * wrapper** over `@lancer-vtt/ai`'s transport-agnostic `autoplayActivation` policy +
 * `MatchHandle` seam (`WsMatchHandle`, `./wsMatchHandle.ts`). Each policy iteration asks the
 * advisor for `<unit>`'s best next macro-move, submits it over ws, observes the AUTHORITATIVE
 * broadcast (real dice — never resolved locally), and re-plans, repeating until the activation
 * ends (`end_turn`). Any `needs_decision` the submissions raise along the way (a
 * Brace/interception offer, an Overwatch checkpoint offer, a variable-damage-type choice) is
 * answered in-loop by `@lancer-vtt/ai`'s `answerPrompt`, `autoplayActivation`'s default
 * `promptPolicy` — this verb passes no override, so it always gets the shipped policy.
 *
 * A GM-authenticated bot can drive ANY unit's activation this way. The ownership gate
 * (`canIssueEncounter`) is UNTOUCHED — this rides the GM bypass that already exists on the wire,
 * not a special case added here, and it works only because `runEncounter` authenticates every
 * verb as the GM. A player-slot CLI auth path would let a player-unit bot bind that slot
 * instead, with zero change to this verb or the policy: `WsMatchHandle` just submits whatever
 * the bound socket is allowed to.
 *
 * **The exit code is the honesty check here**, and it is no longer a special case: `autoplay`
 * only exits 0 when the policy actually reached `end_turn` with zero rejected submissions, and
 * every other encounter verb now says the same thing through `drive()`'s funnel. A prompt the
 * shipped policy can't classify (an unhandled class — never guessed) exits `EXIT.needsDecision`,
 * the same code `attack`/`barrage`/`release` return for an unanswered halt, so the code means
 * exactly one thing across the family. A rejection (should never happen — the generator only
 * proposes moves it proved legal, so a real one is a bug), the unit simply not being the acting
 * combatant, and tripping the `--max-steps` safety valve stay `EXIT.failed`. All four report
 * `needsDecision`/`rejection`/`kind` in `--json` the same shape `attack`'s prompt-halt uses.
 */
export const vAutoplay = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sideRaw = optionValue(parsed, "side");
  const ref = parsed.positionals[2];
  if (sideRaw !== undefined) {
    if (ref !== undefined) return ctx.r.fail("autoplay: pass either <unit> or --side <pc|npc>, not both", EXIT.usage);
    if (sideRaw !== "pc" && sideRaw !== "npc") return ctx.r.fail(`autoplay: --side must be "pc" or "npc" (got "${sideRaw}")`, EXIT.usage);
    return vAutoplaySide(sideRaw, parsed, ctx);
  }
  if (!ref) return ctx.r.fail("autoplay needs <unit> [--max-steps n] OR --side <pc|npc>", EXIT.usage);
  const maxStepsRaw = optionValue(parsed, "max-steps");
  let maxSteps: number | undefined;
  if (maxStepsRaw !== undefined) {
    const n = Number(maxStepsRaw);
    if (!Number.isInteger(n) || n < 1) return ctx.r.fail(`autoplay: --max-steps must be a positive integer (got "${maxStepsRaw}")`, EXIT.usage);
    maxSteps = n;
  }

  // Resolve <unit> against the live state first — the same "an unresolved ref is a real
  // exit-1" precedent `suggest` set (a plain read via `runEncounterOnce`, not `drive`),
  // before any mutating submission.
  const initial = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });
  const unitId = resolveCombatantId({ ctx, state: initial.state, ref, verb: "autoplay" });
  if (unitId === null) return EXIT.failed;

  const packsDir = resolvePacksDir(optionValue(parsed, "packs"), ctx.env);
  const packs = await loadWorldPacks(packsDir);
  const compendium = buildCompendium(packs);

  const handle = new WsMatchHandle({ url: ctx.url, encounterId: ctx.encounterId, actorId: ctx.actorId, token: ctx.token });
  const outcome = await autoplayActivation({ handle, unitId, compendium, ...(maxSteps !== undefined ? { maxSteps } : {}) });

  const finalState = outcome.steps.length > 0 ? outcome.steps[outcome.steps.length - 1]!.observation.state : initial.state;
  const stepLines = outcome.steps.map((s, i) => `  ${i + 1}. ${summarizeAutoplayStep(s)}`);

  if (outcome.kind === "completed") {
    ctx.r.out(
      () => {
        console.log(`autoplay ${ref} — ${outcome.steps.length} step(s), reached end-turn:`);
        for (const line of stepLines) console.log(line);
        console.log(renderEncounter(finalState));
      },
      { ok: true, actor: unitId, kind: outcome.kind, steps: outcome.steps.length, state: finalState },
    );
    return EXIT.ok;
  }

  if (outcome.kind === "not_acting") {
    return ctx.r.fail(`autoplay ${ref}: not this unit's activation right now (not acting, or incapacitated) — nothing submitted`, EXIT.failed, {
      actor: unitId,
      kind: outcome.kind,
    });
  }

  if (outcome.kind === "prompted") {
    // The prompt policy (`@lancer-vtt/ai`'s `answerPrompt`, wired in as `autoplayActivation`'s
    // default `promptPolicy`) already answered every Brace/interception, Overwatch-checkpoint, and
    // variable-damage-type prompt along the way — reaching THIS branch means the prompt matched
    // none of those three shapes (an unhandled class, e.g. Lock On's Invade menu) and the policy
    // declined to guess, exactly as designed.
    const opts = outcome.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ");
    return ctx.r.fail(
      `autoplay ${ref}: halted after ${outcome.steps.length} step(s) — needs a choice "${outcome.prompt.promptId}" (unhandled prompt class — the shipped policy only answers Brace/interception, Overwatch checkpoint, and variable-damage-type prompts)${opts ? `\n  options: ${opts}` : ""}`,
      EXIT.needsDecision,
      { actor: unitId, kind: outcome.kind, steps: outcome.steps.length, needsDecision: outcome.prompt, state: finalState },
    );
  }

  if (outcome.kind === "rejected") {
    return ctx.r.fail(`autoplay ${ref}: a submission was REJECTED after ${outcome.steps.length} step(s) — ${outcome.rejection.reason}`, EXIT.failed, {
      actor: unitId,
      kind: outcome.kind,
      steps: outcome.steps.length,
      rejection: outcome.rejection,
      state: finalState,
    });
  }

  // max_steps — hit the safety valve without reaching end_turn.
  return ctx.r.fail(`autoplay ${ref}: hit the --max-steps safety valve (${maxSteps ?? DEFAULT_MAX_STEPS}) without reaching end-turn`, EXIT.failed, {
    actor: unitId,
    kind: outcome.kind,
    steps: outcome.steps.length,
    state: finalState,
  });
};

/** A one-line summary for one `AutoplayOutcome`'s halting cause (`vAutoplaySide`'s `--json`/text report), reusing `summarizeAutoplayStep` for the steps it did take. */
export function summarizeAutoplayOutcomeCause(outcome: AutoplayOutcome): string {
  if (outcome.kind === "prompted") return `needs a choice "${outcome.prompt.promptId}" (unhandled prompt class)`;
  if (outcome.kind === "rejected") return `a submission was REJECTED — ${outcome.rejection.reason}`;
  if (outcome.kind === "max_steps") return "hit the per-activation --max-steps safety valve without reaching end-turn";
  return "the just-activated unit reported not_acting (should never happen — a bug)";
}

/**
 * `autoplay --side <pc|npc> [--max-steps n] [--max-activations n] [--packs <dir>]` — the
 * **activation-pick** surface: drives an entire SIDE's activations this round, not just one
 * named unit. The **thinnest possible ws wrapper** over `@lancer-vtt/ai`'s transport-agnostic
 * `autoplaySide`, which composes the SAME `MatchHandle` seam + `autoplayActivation` policy
 * `vAutoplay` already uses — this function is CLI reporting only, no new policy logic.
 *
 * Each iteration: `autoplaySide` picks which of `side`'s still-activatable units to activate
 * next (a thin argmax over each candidate's own best plan, `@lancer-vtt/ai`'s `pickActivation`
 * — NOT a search over activation order, a deliberate simplification),
 * submits `activate_unit` for it, then plays that unit's WHOLE activation to `end_turn` via
 * `autoplayActivation` before picking again. The loop stops the moment `activeSide` genuinely
 * leaves `side` (RAW's per-activation alternation, `EndTurnCommand`'s doc — an even fight
 * alternates after EVERY unit, not after the whole side; `side` only gets to activate several
 * in a row when the opposing side has run out of able un-acted units) — reading the engine's
 * own `activation.activeSide`/`ableUnactedOnSide`, never re-derived.
 *
 * Same exit-code honesty as `vAutoplay`: 0 only when every activation this call made reached
 * `end_turn` cleanly (`kind: "completed"`, however many activations that took — zero is a
 * legitimate "nothing to do, control isn't side's" — see `not_acting` below for the
 * distinguished zero-activation-and-was-never-side's-turn case). Any halt is a real non-zero
 * exit: a prompt the shipped policy can't classify (`EXIT.needsDecision`), a rejection (should
 * never happen) or the `--max-activations` safety valve (`EXIT.failed`).
 */
export const vAutoplaySide = async (side: Side, parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const maxStepsRaw = optionValue(parsed, "max-steps");
  let maxSteps: number | undefined;
  if (maxStepsRaw !== undefined) {
    const n = Number(maxStepsRaw);
    if (!Number.isInteger(n) || n < 1) return ctx.r.fail(`autoplay --side: --max-steps must be a positive integer (got "${maxStepsRaw}")`, EXIT.usage);
    maxSteps = n;
  }
  const maxActivationsRaw = optionValue(parsed, "max-activations");
  let maxActivations: number | undefined;
  if (maxActivationsRaw !== undefined) {
    const n = Number(maxActivationsRaw);
    if (!Number.isInteger(n) || n < 1) return ctx.r.fail(`autoplay --side: --max-activations must be a positive integer (got "${maxActivationsRaw}")`, EXIT.usage);
    maxActivations = n;
  }

  const packsDir = resolvePacksDir(optionValue(parsed, "packs"), ctx.env);
  const packs = await loadWorldPacks(packsDir);
  const compendium = buildCompendium(packs);

  const handle = new WsMatchHandle({ url: ctx.url, encounterId: ctx.encounterId, actorId: ctx.actorId, token: ctx.token });
  const outcome = await autoplaySide({
    handle,
    side,
    compendium,
    ...(maxSteps !== undefined ? { maxSteps } : {}),
    ...(maxActivations !== undefined ? { maxActivations } : {}),
  });
  const finalState = await handle.getState();

  const activationLines = outcome.activations.flatMap((a, i) => {
    const header = `  Activation ${i + 1}${a.kind === "completed" ? "" : ` (${a.kind})`}:`;
    return [header, ...a.steps.map((s, j) => `    ${j + 1}. ${summarizeAutoplayStep(s)}`)];
  });

  if (outcome.kind === "completed") {
    ctx.r.out(
      () => {
        console.log(`autoplay --side ${side} — ${outcome.activations.length} activation(s), control passed:`);
        for (const line of activationLines) console.log(line);
        console.log(renderEncounter(finalState));
      },
      { ok: true, side, kind: outcome.kind, activations: outcome.activations.length, state: finalState },
    );
    return EXIT.ok;
  }

  if (outcome.kind === "not_acting") {
    return ctx.r.fail(`autoplay --side ${side}: not this side's activation right now — nothing submitted`, EXIT.failed, {
      side,
      kind: outcome.kind,
    });
  }

  if (outcome.kind === "halted") {
    // A halt whose CAUSE is an unclassifiable prompt is the same "nobody answered" state
    // `vAutoplay` and `drive()` report, so it gets the same code — the halt's other causes
    // (a rejection, the per-activation `--max-steps` valve) stay `EXIT.failed`.
    return ctx.r.fail(
      `autoplay --side ${side}: halted after ${outcome.activations.length} activation(s) — ${summarizeAutoplayOutcomeCause(outcome.cause)}`,
      outcome.cause.kind === "prompted" ? EXIT.needsDecision : EXIT.failed,
      { side, kind: outcome.kind, activations: outcome.activations.length, cause: outcome.cause, state: finalState },
    );
  }

  // max_activations — hit the safety valve without control passing away from `side`.
  return ctx.r.fail(
    `autoplay --side ${side}: hit the --max-activations safety valve (${maxActivations ?? DEFAULT_MAX_ACTIVATIONS}) without control passing`,
    EXIT.failed,
    { side, kind: outcome.kind, activations: outcome.activations.length, state: finalState },
  );
};

/** Display name for a combatant id against a given state, falling back to the raw id (a combatant that's since been removed/never existed). */
export function nameOf(state: EncounterState, id: string): string {
  return state.combatants[id]?.name ?? id;
}

/** Render a `WireCell` the way an operator reads it (`"x,y"` square, `"q,r"` hex) — no grid-mode lookup needed since the cell itself already carries its grid. */
export function wireCellLabel(cell: { grid: "hex"; q: number; r: number } | { grid: "square"; x: number; y: number }): string {
  return cell.grid === "square" ? `${cell.x},${cell.y}` : `${cell.q},${cell.r}`;
}

/**
 * A one-line trace of one `PacedMatchHandle` submission (`autoresolve`'s `onSubmit` hook) — the
 * terminal-watcher narration. Reuses the same
 * to_hit/damage extraction `summarizeAutoplayStep` uses for `attack`, since both read the same
 * `resolutionSteps` shape; unlike that function this reads straight off the raw `MatchOp` (no
 * `AutoplayStep.plan` available at this layer) so names/results are looked up from the settled
 * `observation.state` instead.
 */
export function summarizeMatchOp(op: MatchOp, observation: MatchObservation): string {
  if (observation.rejection) return `REJECTED — ${observation.rejection.reason}`;
  if (observation.prompt) return `needs a choice "${observation.prompt.promptId}" — halted`;

  if (op.kind === "command") {
    const { command } = op;
    if (command.type === "activate_unit") return `activate ${nameOf(observation.state, command.combatantId)}`;
    if (command.type === "end_turn") return `end-turn — ${nameOf(observation.state, command.combatantId)}`;
    if (command.type === "end_round") return `end-round — round ${observation.state.activation.round}`;
    return command.type;
  }

  const { intent } = op;
  if (intent.type === "request_move") {
    return `move ${nameOf(observation.state, intent.combatantId)} → ${wireCellLabel(intent.to)}`;
  }
  if (intent.type === "request_attack") {
    // One line by design (the terminal-watcher trace): the shared narrator's story line, which
    // names actor, weapon, target(s) and outcome(s) in the voice the browser card and the
    // `attack`/`barrage`/`release` verbs print (`resolution-narration` 2.4).
    return narrateAttackOutcome(observation.resolutionSteps, observation.about, (id) => nameOf(observation.state, id)).story;
  }
  return intent.type;
}

/** Human-readable `MatchOutcome` line (`autoresolve`'s final report). */
export function summarizeMatchOutcome(outcome: Awaited<ReturnType<typeof runMatch>>): string {
  if (outcome.kind === "decided") return `decided — winner: ${outcome.winner}`;
  if (outcome.kind === "inconclusive") return `inconclusive — ${outcome.reason} backstop reached`;
  return `ABORTED (watchdog) — ${outcome.detail}`;
}

/** Default think-time pause between submissions (`--think-ms`) — a "watchable" cadence, not a rules concern. */
export const DEFAULT_THINK_MS = 800;

/**
 * `autoresolve [--think-ms n] [--packs <dir>]` — the **watchable auto-play** verb: drives BOTH
 * sides of a live room to a decided/inconclusive outcome with zero human input, composing the
 * SAME `@lancer-vtt/ai` `runMatch` core `simulate` uses. It adds no policy/adjudication logic of
 * its own, only the ws handle + the CLI-only pacing/report wrapping (`./pacedMatchHandle.ts`'s
 * `PacedMatchHandle`).
 *
 * Authenticates as the GM exactly like every other `lvtt encounter` verb, so a single GM-bound
 * socket drives EVERY combatant on BOTH sides for the whole match. That rides the ownership
 * gate's existing GM bypass; nothing special was added here.
 *
 * The **think-time delay** (`--think-ms`, default {@link DEFAULT_THINK_MS}ms; falls back to
 * `LVTT_THINK_MS` if the flag is omitted) is injected at the `PacedMatchHandle` layer, wrapping
 * `WsMatchHandle` — see that file's header for why the delay lives there and not in
 * `packages/ai` or `WsMatchHandle` itself. `--think-ms 0` runs at full ws-round-trip speed.
 *
 * **Spectating is free:** open COMBAT.app on the same running world (as the GM or a second
 * read-only login) to watch the fight render live — no new server-side work, and the GM
 * directive/feed bridge (`backend/src/world/rooms.ts`'s `EncounterFeedBridge`) already narrates
 * every resolution into the shared feed. This verb ALSO prints a per-submission trace line to
 * stdout as the match progresses (`summarizeMatchOp`, above) so a terminal watcher without a
 * browser open can follow along too — suppressed under `--json` (which reports the outcome as
 * structured data instead, `trace` included as a string array).
 *
 * **Exit code:** 0 for `decided`/`inconclusive` (both are a CLEAN run — the round-cap backstop
 * is a diagnostic outcome, not a failure); non-zero for `aborted` (a watchdog trip, which is
 * always a real bug to investigate, never a tolerated result).
 */
export const vAutoresolve = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const thinkMsRaw = optionValue(parsed, "think-ms");
  let thinkMs = DEFAULT_THINK_MS;
  if (thinkMsRaw !== undefined) {
    const n = Number(thinkMsRaw);
    if (!Number.isFinite(n) || n < 0) {
      return ctx.r.fail(`autoresolve: --think-ms must be a non-negative number (got "${thinkMsRaw}")`, EXIT.usage);
    }
    thinkMs = n;
  } else if (ctx.env.LVTT_THINK_MS !== undefined) {
    const n = Number(ctx.env.LVTT_THINK_MS);
    if (Number.isFinite(n) && n >= 0) thinkMs = n;
  }

  const packsDir = resolvePacksDir(optionValue(parsed, "packs"), ctx.env);
  const packs = await loadWorldPacks(packsDir);
  const compendium = buildCompendium(packs);

  const ws = new WsMatchHandle({ url: ctx.url, encounterId: ctx.encounterId, actorId: ctx.actorId, token: ctx.token });
  const trace: string[] = [];
  const handle = new PacedMatchHandle({
    inner: ws,
    thinkMs,
    onSubmit: (op, observation) => {
      const line = summarizeMatchOp(op, observation);
      trace.push(line);
      if (!ctx.json) console.log(`  ${line}`);
    },
  });

  const outcome = await runMatch({ handle, compendium });
  const finalState = await handle.getState();
  const summary = summarizeMatchOutcome(outcome);

  ctx.r.out(
    () => {
      console.log(`autoresolve — ${summary}`);
      console.log(renderEncounter(finalState));
    },
    { ok: outcome.kind !== "aborted", ...outcome, trace, state: finalState },
  );
  return outcome.kind === "aborted" ? EXIT.failed : EXIT.ok;
};

/** Mint a 32-bit random seed for `simulate` when `--seed` is omitted — reported back so the run can be reproduced after the fact (`seededDiceSource`'s own `seed >>> 0` normalization, so this stays in the same range). */
export function randomSeed(): number {
  return Math.floor(Math.random() * 0x100000000);
}

/**
 * The `--n` sweep's default run count, used only when `--n` is present but bare (no explicit count, e.g. `simulate --n` as the LAST flag) —
 * `--n <N>` with an explicit count always uses that count instead.
 *
 * **Measured, not guessed** (`cli/scripts/bench-sweep.ts`, run on a realistic 3-mechs-vs-3-NPCs
 * fixture): the sequential per-fight cost is ~800ms (789-814ms across three runs), dominated by
 * the advisor's planning (~98% — `rankMacroMoves`, both `autoplayActivation`'s re-planning and
 * `activationPick`'s per-candidate scoring), NOT the referee's per-command `structuredClone`
 * (~1%). `60` fights sequentially costs ~48s — comfortably inside the ~30-60s an interactive
 * tool should stay under, with margin for a slower machine or a heavier real encounter.
 *
 * The runs are **sequential**, and `60` is sized for that. At ~800ms/fight the sequential N that
 * fits 60s is ~75, where the Wilson-CI width runs ~11-22 percentage points depending on how
 * lopsided the true win rate is (tighter near 0/1, wider near 0.5) — a real but not generous
 * margin. If a `worker_threads` pool is ever built, this constant is the one to revise upward
 * off the parallel-measured cost, not something to redesign around.
 */
export const DEFAULT_SWEEP_N = 60;

/** `SideAttrition`'s fields, in the fixed print order `renderSweepReport`'s attrition table uses — mirrors `aggregate.ts`'s own `ATTRITION_FIELDS` order (kept as a separate local list since that one isn't exported: a CLI rendering concern, not an aggregation one). */
export const ATTRITION_FIELD_ORDER: (keyof SideAttrition)[] = [
  "mechsDestroyed",
  "hpDamage",
  "structureDamage",
  "stressDamage",
  "repairCapSpent",
  "repairsToRestore",
];

/** Right-pad a metric label for the attrition table's fixed-width columns. */
export function padLabel(label: string): string {
  return label.padEnd(16);
}

/**
 * Render a `SweepReport` as `simulate --n`'s default human-readable CLI table.
 *
 * **Every one of these ALWAYS prints** — they are honesty requirements, not optional decoration:
 * the mode + eps; the policy-relative honesty note verbatim; the full 5-way outcome breakdown,
 * never collapsed; the aborted count LOUDLY (plus every `abortedDetail`) whenever nonzero, since
 * a watchdog abort is a validation FAILURE rather than a sampled result; and the Wilson CI
 * width, which is the honest "N was too small, rerun higher" signal.
 */
export function renderSweepReport(args: {
  report: SweepReport;
  mode: "dice-only" | "policy-noise";
  eps: number | null;
  masterSeed: number;
  seedWasRandom: boolean;
  n: number;
}): void {
  const { report, mode, eps, masterSeed, seedWasRandom, n } = args;
  const seedLine = seedWasRandom ? `${masterSeed} (random — pass --seed ${masterSeed} to reproduce)` : `${masterSeed}`;
  const modeLine = mode === "policy-noise" ? `policy-noise (eps=${eps})` : "dice-only (deterministic policy both sides)";

  console.log(`simulate --n ${n} — sweep report (master seed ${seedLine})`);
  console.log(`mode: ${modeLine}`);
  console.log(`NOTE: estimates are policy-relative — only as good as the bot; treat as comparative (A vs B) before absolute.`);
  console.log("");

  const oc = report.outcomeCounts;
  console.log(`Outcomes (${report.totalRuns} runs):`);
  console.log(`  pc_win        ${oc.pcWin}`);
  console.log(`  npc_win       ${oc.npcWin}`);
  console.log(`  draw          ${oc.draw}`);
  console.log(`  inconclusive  ${oc.inconclusive}`);
  console.log(
    `  aborted       ${oc.aborted}${oc.aborted > 0 ? "   <<< NONZERO — VALIDATION FAILURE (watchdog abort; NOT a sampled result, excluded from the win-rate denominator)" : ""}`,
  );
  if (oc.aborted > 0) {
    for (const detail of report.abortedDetails) console.log(`    - ${detail}`);
  }
  console.log("");

  const w = report.winRate;
  console.log(
    `P(PC win): ${w.pHat.toFixed(4)}  (Wilson 95% CI [${w.wilson95.lo.toFixed(4)}, ${w.wilson95.hi.toFixed(4)}], width ${w.wilson95.width.toFixed(4)})  [n=${w.n} non-aborted runs]`,
  );
  console.log("");

  const rr = report.roundsToResolution;
  console.log(`Rounds to resolution: mean ${rr.mean.toFixed(2)}  p10 ${rr.p10.toFixed(2)}  p50 ${rr.p50.toFixed(2)}  p90 ${rr.p90.toFixed(2)}`);

  for (const side of ["pc", "npc"] as const) {
    console.log("");
    console.log(`Attrition — ${side}:`);
    const sideReport = report.perSide[side];
    for (const field of ATTRITION_FIELD_ORDER) {
      const q = sideReport[field];
      console.log(`  ${padLabel(field)} mean ${q.mean.toFixed(2)}  p10 ${q.p10.toFixed(2)}  p50 ${q.p50.toFixed(2)}  p90 ${q.p90.toFixed(2)}`);
    }
  }
}

/**
 * `simulate [--seed <n>] [--packs <dir>] [--n <N>] [--policy-noise <eps>]` — the **headless
 * instant-resolve** verb, with an optional `--n` Monte-Carlo sweep + report. Runs ONE OR MANY
 * fights over the room's CURRENT combatant setup, in-process, via `@lancer-vtt/ai`'s direct-referee
 * `MatchHandle` (`DirectRefereeHandle`) + the SAME `runMatch` core `autoresolve` composes over the
 * ws-client handle — no ws round-trips mid-match, no `--think-ms`, no pacing (headless is instant
 * by design).
 *
 * **The scenario is the room's current state, read ONCE regardless of `--n`.** Exactly like every
 * other `lvtt encounter` verb, the room is named by `--encounter <id>`; this verb fetches the
 * room's CURRENT authoritative state over one plain ws read (`WsMatchHandle.getState()` — the same
 * read `show`/`ls` make), then simulates entirely off-line from that ONE snapshot, however many
 * times `--n` asks for. It never submits another op back to the room — the live room is untouched
 * no matter how any simulated fight turns out (a dry run over the room's present combatant/
 * position/HP setup, the opposite of `autoresolve`, which drives the room live).
 *
 * **Without `--n` (the default): unchanged single-fight behavior** — `--seed <n>` feeds
 * `seededDiceSource(n)` (`@lancer-vtt/rules`) directly; byte-reproducible (proof:
 * `backend/src/combat-autoresolution-parity.integration.test.ts`). Omitting `--seed` mints a
 * random one (reported in the output, both text and `--json`) so a notable run can still be
 * reproduced after the fact via the printed seed.
 *
 * **With `--n <N>` (or a bare `--n`): the Monte-Carlo sweep.** `--seed` is now the sweep's
 * single **master seed**, which `@lancer-vtt/ai`'s `runSweep` expands into `N` per-run dice
 * seeds; omitted, a random master seed is minted and printed exactly like the single-fight path,
 * so a notable sweep stays reproducible after the fact. `--policy-noise <eps>` (a float in
 * `[0, 1]`) switches the policy axis from the deterministic default to `epsilon-greedy` noise;
 * omitted entirely, the sweep takes the byte-identical dice-only path `runSweep`/`simulateFight`
 * already guarantee. The report is `aggregateSweep`'s `SweepReport`, rendered as a human table
 * by default ({@link renderSweepReport}) or as the same struct plus the run config
 * (mode/eps/masterSeed) under `--json`. A nonzero aborted (watchdog) count is a validation
 * FAILURE — reported `ok: false` and a non-zero exit, mirroring the single-fight path's own
 * `outcome.kind === "aborted"` mapping.
 */
export const vSimulate = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const seedRaw = optionValue(parsed, "seed");
  let seed: number;
  let seedWasRandom: boolean;
  if (seedRaw !== undefined) {
    const n = Number(seedRaw);
    if (!Number.isFinite(n)) {
      return ctx.r.fail(`simulate: --seed must be a number (got "${seedRaw}")`, EXIT.usage);
    }
    seed = n >>> 0;
    seedWasRandom = false;
  } else {
    seed = randomSeed();
    seedWasRandom = true;
  }

  const packsDir = resolvePacksDir(optionValue(parsed, "packs"), ctx.env);
  const packs = await loadWorldPacks(packsDir);
  const compendium = buildCompendium(packs);

  // A plain read of the room's current state (like `show`) — the scenario this fight simulates.
  // No `drive()`/EXIT wrapping needed: there's no command here that the server could reject.
  const startState = await new WsMatchHandle({ url: ctx.url, encounterId: ctx.encounterId, actorId: ctx.actorId, token: ctx.token }).getState();

  // `--n` present (with or without an explicit count) switches to the Monte-Carlo sweep +
  // report. Absent entirely, fall through to the single-fight path below.
  if (hasFlag(parsed, "n") || optionValue(parsed, "n") !== undefined) {
    const nRaw = optionValue(parsed, "n");
    let n: number;
    if (nRaw === undefined) {
      n = DEFAULT_SWEEP_N;
    } else {
      const parsedN = Number(nRaw);
      if (!Number.isInteger(parsedN) || parsedN < 1) {
        return ctx.r.fail(`simulate: --n must be a positive integer (got "${nRaw}")`, EXIT.usage);
      }
      n = parsedN;
    }

    const policyNoiseRaw = optionValue(parsed, "policy-noise");
    let policyNoise: { eps: number } | undefined;
    if (policyNoiseRaw !== undefined) {
      const eps = Number(policyNoiseRaw);
      if (!Number.isFinite(eps) || eps < 0 || eps > 1) {
        return ctx.r.fail(`simulate: --policy-noise must be a number in [0, 1] (got "${policyNoiseRaw}")`, EXIT.usage);
      }
      policyNoise = { eps };
    }
    const mode: "dice-only" | "policy-noise" = policyNoise ? "policy-noise" : "dice-only";

    const records = await runSweep({
      masterSeed: seed,
      n,
      encounterConfig: startState,
      compendium,
      ...(policyNoise ? { policyNoise } : {}),
    });
    const report = aggregateSweep(records);
    const ok = report.outcomeCounts.aborted === 0;

    ctx.r.out(
      () => renderSweepReport({ report, mode, eps: policyNoise?.eps ?? null, masterSeed: seed, seedWasRandom, n }),
      { ok, mode, eps: policyNoise?.eps ?? null, masterSeed: seed, seedWasRandom, ...report },
    );
    return ok ? EXIT.ok : EXIT.failed;
  }

  const handle = new DirectRefereeHandle({ state: startState, dice: seededDiceSource(seed) });
  const outcome = await runMatch({ handle, compendium });
  const finalState = await handle.getState();
  const summary = summarizeMatchOutcome(outcome);
  const seedLine = seedWasRandom ? `${seed} (random — pass --seed ${seed} to reproduce)` : `${seed}`;

  ctx.r.out(
    () => {
      console.log(`simulate — seed ${seedLine}`);
      console.log(`simulate — ${summary}`);
      console.log(renderEncounter(finalState));
    },
    { ok: outcome.kind !== "aborted", seed, seedWasRandom, ...outcome, state: finalState },
  );
  return outcome.kind === "aborted" ? EXIT.failed : EXIT.ok;
};
