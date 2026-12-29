import { mountKeyOf, quickTechIntent, quickTechOption, QUICK_TECH_OPTIONS } from "@lancer-vtt/rules";
import { OVERCHARGE_COUNT_RESOURCE, activeAttack, type CombatantId, type EncounterState } from "@lancer-vtt/domain";
import type { AttackTarget, WireCell, StabilizePrimary, StabilizeSecondary } from "@lancer-vtt/shared";
import { hasFlag, optionValue, optionValues, type ParsedArgs } from "./args";
import { requestActivate, requestAttack, requestBarrage, endAttack, stopBarrageAsSkirmish, requestFullTech, requestStabilize, requestOvercharge } from "./encounter-commands";
import { EncounterSessionError, runEncounterOnce } from "./encounter-session";
import { forecastAreaAttackReports, forecastAttackReport, type ForecastAttackReport, type ForecastViewer } from "./attackForecastView";
import { findCombatant, renderEncounter, resolveWeaponRef, techAttackIds, techAttackIdsHint } from "./encounter-view";
import { EXIT } from "./report";
import { type EncCtx, parseChoices, cellArg, drive, fetchWorldOverlay } from "./encounter-verb-context";
import { attackTargets, narrateAttackOutcome, narrationLines } from "./attackOutcome";

/**
 * `attack <attacker> <target> [--weapon <id>] [--accuracy <n>]` — the resolution
 * verb (the v1 deliverable). Sends a **`request_attack` intent**; the
 * authority resolves it (rolls the dice → `apply_resolved`), applies it, logs it,
 * and broadcasts. The CLI never resolves locally — it sends the intent and reports
 * the authoritative outcome by diffing the target's HP across the round-trip.
 *
 * Attacker + target are positionals (`encounter attack <attacker> <target>`),
 * resolved against the current authoritative state (id or name substring).
 * `--weapon` names the frozen weapon to damage with (else the attacker's first);
 * `--accuracy <n>` is the net accuracy (+) / difficulty (−) the client declares.
 *
 * `force attack …` is the GM override (`gm_force`, `decisions/0209`): `drive` wraps the same
 * attack, which skips every rule check and resolves with the forced spend policy.
 */
export const vAttack = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const verb = "attack";
  const force = ctx.force !== undefined;
  const attackerRef = parsed.positionals[2];
  const targetRef = parsed.positionals[3];
  // `--cell x,y` aims at a bare cell (the AoE origin) instead of a unit — the Blast/Line/Cone
  // fan-out resolves against every combatant the weapon's frozen template catches around it.
  const cellRaw = optionValue(parsed, "cell");
  let cell: { x: number; y: number } | null = null;
  if (cellRaw !== undefined) {
    const m = /^(-?\d+),(-?\d+)$/.exec(cellRaw.trim());
    if (!m) return ctx.r.fail(`${verb}: --cell must be "x,y" integers (got "${cellRaw}")`, EXIT.usage);
    cell = { x: Number(m[1]), y: Number(m[2]) };
  }
  // `--toward x,y` fixes the aim DIRECTION for a directional Line/Cone area weapon: the template
  // radiates from the attacker's own space toward this cell. Ignored by Blast/Burst and
  // single-target attacks. A square WireCell, since the CLI creates square encounters.
  const towardRaw = optionValue(parsed, "toward");
  let toward: WireCell | undefined;
  if (towardRaw !== undefined) {
    const mt = /^(-?\d+),(-?\d+)$/.exec(towardRaw.trim());
    if (!mt) return ctx.r.fail(`${verb}: --toward must be "x,y" integers (got "${towardRaw}")`, EXIT.usage);
    toward = { grid: "square", x: Number(mt[1]), y: Number(mt[2]) };
  }
  // `--react-toward x,y` scripts the answer to a mid-resolution
  // SPATIAL `needs_decision` (Ace's Acrobatics on-miss reaction move) — distinct from `--toward`
  // above (a PRE-declared area-template aim direction): this is read only if/when the resolution
  // actually halts on a `move_self_toward_target{toward:"chosen"}` reaction, and is otherwise
  // inert. Same cell-parse precedent as `--toward`.
  const reactTowardRaw = optionValue(parsed, "react-toward");
  let reactionToward: WireCell | undefined;
  if (reactTowardRaw !== undefined) {
    const mr = /^(-?\d+),(-?\d+)$/.exec(reactTowardRaw.trim());
    if (!mr) return ctx.r.fail(`${verb}: --react-toward must be "x,y" integers (got "${reactTowardRaw}")`, EXIT.usage);
    reactionToward = { grid: "square", x: Number(mr[1]), y: Number(mr[2]) };
  }
  if (!attackerRef || (!targetRef && !cell)) {
    return ctx.r.fail(`${verb} needs <attacker> <target> (or <attacker> --cell x,y)`, EXIT.usage);
  }
  // `--site <cell>` (repeatable) — the placement cells for an attack-fired area deploy
  // (Earthshaker Shells' two hard-cover segments), in section order; parsed mode-aware against
  // the live grid in `build`, like `activate --site`. Inert for any other attack.
  const siteRaws = optionValues(parsed, "site");
  // `--also <target>` (repeatable): the extra targets of a weapon that attacks several at a time.
  const alsoRaws = optionValues(parsed, "also");
  // `--tech` fires a TECH attack (d20 + Tech Attack vs E-DEFENSE, ignoring cover). `--tech invade`
  // names INVADE (`act_invade`); `--tech <id>` names a system-granted tech attack by its composite
  // action id (`system-granted-tech-attacks`, e.g. `--tech ms_markerlight:0`); a bare `--tech`
  // takes the action from `--weapon` (absent, the server fires Invade). The same shape
  // `forecast-attack` reads. `resolveWeaponRef` resolves either id straight through, the SAME
  // admitted set `legalTechAttackWeaponIds` (the server wall) checks. LOCK ON / SCAN are NOT tech
  // attacks — drive them via `activate <actor> act_lock_on|act_scan`.
  const techValue = optionValue(parsed, "tech");
  const tech = techValue !== undefined || hasFlag(parsed, "tech");
  const weaponOpt = optionValue(parsed, "weapon");
  const techWeapon = techValue === "invade" ? "act_invade" : techValue;
  if (techWeapon !== undefined && weaponOpt !== undefined && weaponOpt !== techWeapon) {
    return ctx.r.fail(`${verb}: --tech ${techValue} and --weapon ${weaponOpt} name different actions (use one)`, EXIT.usage);
  }
  const weapon = techWeapon ?? weaponOpt;
  const profile = optionValue(parsed, "profile");
  // `--mode melee|ranged` picks how an either-mode weapon (the Ram Cannon) is used; absent, the
  // server's default applies (melee within Threat, ranged beyond).
  const modeRaw = optionValue(parsed, "mode");
  if (modeRaw !== undefined && modeRaw !== "melee" && modeRaw !== "ranged") {
    return ctx.r.fail(`${verb}: --mode must be "melee" or "ranged" (got "${modeRaw}")`, EXIT.usage);
  }
  const mode: "melee" | "ranged" | undefined = modeRaw;
  const parsedChoices = parseChoices(parsed);
  // Ram (project melee-control-actions): `--weapon act_ram` is a melee control action — on a hit
  // it knocks the target PRONE and `--push` opts into the optional 1-space knockback (RAW p.70
  // "you may also choose to knock them back"). Ram resolves the push via a `choose` round-trip;
  // we always record the `ram_push` answer (push | no_push) so the deterministic CLI/replay path
  // never round-trips a prompt. **Default OFF** — no `--push` means Prone only.
  const choices =
    weapon === "act_ram"
      ? { ...(parsedChoices ?? {}), ram_push: hasFlag(parsed, "push") ? "push" : "no_push" }
      : parsedChoices;
  // `--overwatch` fires this attack as a REACTION (spends a per-round reaction, not an
  // action point; gated on the target being within the attacker's threat range). `force` refuses
  // it: a forced shot is never a reaction.
  const overwatch = hasFlag(parsed, "overwatch");
  const accRaw = optionValue(parsed, "accuracy");
  let accuracy = 0;
  if (accRaw !== undefined) {
    const n = Number(accRaw);
    if (!Number.isInteger(n)) return ctx.r.fail(`${verb}: --accuracy must be an integer (got "${accRaw}")`, EXIT.usage);
    accuracy = n;
  }

  // Captured across the round-trip so we can report the resolved outcome from the
  // authoritative state diff (the resolved steps live in the server's retained log,
  // not on the wire — the client sees the whole-state broadcast). `preState` is the
  // pre-resolution snapshot `drive`'s build callback is handed — the only way to read a
  // `--cell` aim's caught target's BEFORE hp, since which unit gets hit isn't known until
  // the round-trip settles (aoe-attack-headline D2: the before→after HP line/JSON must key
  // off the resolved segment's target, not the verb's own `--target` arg).
  let preState: EncounterState | null = null;

  return drive(
    ctx,
    (actorId, state) => {
      preState = state;
      const atk = findCombatant(state, attackerRef);
      if (!atk) throw new EncounterSessionError(`${verb}: no attacker matching "${attackerRef}"`);
      // Humane weapon addressing: resolve the raw `--weapon` ref (instance key / compendium
      // id / name substring) to the canonical instance key the wire carries, LOCALLY, before
      // any round-trip. The server's `checkAttackWeapon` wall is the backstop; this is
      // convenience on top.
      const weaponRes = resolveWeaponRef(state, atk, weapon);
      // A `--tech` caller is naming a tech-attack action: list the ids it can fire so the reject
      // doubles as discovery (`cli-tech-attack-weapon-discovery`).
      if (!weaponRes.ok) throw new EncounterSessionError(`${verb}: ${weaponRes.error}${tech ? ` — ${techAttackIdsHint(state, atk)}` : ""}`);
      const resolvedWeapon = weaponRes.key;
      // `attack --tech` naming a LOADOUT weapon: mirror the server's tech-attack legality wall
      // locally so the reject lists the ids that ARE legal (a bare `--tech` fires `act_invade`).
      // A forced one is left to the server's structural check.
      if (tech && !force && !techAttackIds(state, atk).includes(resolvedWeapon ?? "act_invade")) {
        throw new EncounterSessionError(`${verb}: "${weapon}" is not a tech attack — ${techAttackIdsHint(state, atk)}`);
      }
      const sites = siteRaws.length > 0 ? siteRaws.map((raw) => cellArg(state, raw, `${verb} --site`)) : undefined;
      if (cell) {
        const target: AttackTarget = { kind: "cell", cell: { grid: "square", x: cell.x, y: cell.y } };
        return {
          type: "intent",
          intent: requestAttack({ attacker: atk.id, target, accuracy, weapon: resolvedWeapon, profile, mode, toward, reactionToward, sites, choices, reaction: overwatch, tech }),
        };
      }
      if (!targetRef) throw new EncounterSessionError(`${verb}: no target (expected <target> or --cell x,y)`);
      const tgt = findCombatant(state, targetRef);
      if (!tgt) throw new EncounterSessionError(`${verb}: no target matching "${targetRef}"`);
      const target: AttackTarget = { kind: "unit", id: tgt.id };
      const alsoTargets = alsoRaws.map((raw) => {
        const also = findCombatant(state, raw);
        if (!also) throw new EncounterSessionError(`${verb}: no --also target matching "${raw}"`);
        return also.id;
      });
      return {
        type: "intent",
        intent: requestAttack({ attacker: atk.id, target, alsoTargets, accuracy, weapon: resolvedWeapon, profile, mode, toward, reactionToward, sites, choices, reaction: overwatch, tech }),
      };
    },
    (res) => {
      // The attack halted on an unanswered `needs_decision` — a discrete `choose`/reaction
      // offer, or a SPATIAL decision such as Ace's Acrobatics on-miss reaction move. The CLI is
      // a one-shot driver, so
      // it surfaces the prompt + a re-run hint (mirroring `activate`'s handling) rather than
      // reporting a false hit/miss off zero applied steps.
      if (res.prompt) {
        const hint =
          res.prompt.answerKind === "direction"
            ? `needs a direction "${res.prompt.promptId}" — re-run with --react-toward <x,y>`
            : res.prompt.promptId.startsWith("deploy_object:")
              ? `${res.prompt.prompt} — re-run with --site <cell> per section (or --choice ${res.prompt.promptId}=<cell>)\n  free cells: ${res.prompt.options.map((o) => o.id).join(" ")}`
              : `needs a choice "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<option>\n  options: ${res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ")}`;
        return ctx.r.out(() => console.log(`${verb} ${attackerRef} → ${targetRef}: ${hint}`), {
          ok: false,
          needsDecision: res.prompt,
          attacker: attackerRef,
          target: targetRef ?? null,
        });
      }
      const targets = attackTargets(res.resolutionSteps);
      const single = targets.length === 1 ? targets[0]! : undefined;
      // The one-target before→after HP fields key off the RESOLVED segment's target
      // (`single.target`), never the verb's own `--target` arg — the only way this is correct
      // for a `--cell` aim, where the caught unit isn't known until the round-trip settles.
      // A single-target resolution is exactly ONE segment, so scanning the whole step list
      // below (unfiltered) is equivalent to scanning just that target's segment.
      const tgt = single ? res.state.combatants[single.target] : undefined;
      const afterHp = tgt?.current.hp ?? 0;
      const beforeHp = single ? (preState?.combatants[single.target]?.current.hp ?? afterHp) : 0;
      const heatDealt = single ? res.resolutionSteps.reduce((a, s) => a + (s.op === "damage" && s.dtype === "heat" ? s.final : 0), 0) : 0;
      const tableCheck = single ? res.resolutionSteps.find((s) => s.op === "table_check") : undefined;
      const destroyed = single ? res.resolutionSteps.some((s) => s.op === "destroy" && s.destroyed) : false;
      // The shared narrator's story line + receipt (`projects/resolution-narration/spec.md`), through
      // the one composer every verb prints with. It already names the actor, weapon, target(s) and
      // outcome(s), so there is no `<verb> <attacker> → <target>:` echo. Human-readable stdout only;
      // the `--json` payload below is built off `targets`/`single` (aoe-attack-headline D2).
      const narrated = narrateAttackOutcome(res.resolutionSteps, res.about, (id) => res.state.combatants[id]?.name ?? id);
      // A GM override (`gm_force`, `decisions/0209`) says so first, as the COMMS card's chip does.
      const forced = res.about?.forced === true;
      ctx.r.out(
        () => {
          if (forced) console.log("GM OVERRIDE — forced past the rules");
          for (const line of narrationLines({ narrated, warnings: res.warnings })) console.log(line);
          console.log(renderEncounter(res.state));
        },
        // --json shape: `targets[]` is always present. `target`, `damage`, `beforeHp`/`afterHp` and
        // `hit` appear only when exactly one target resolved; a folded second (forced) attack or an
        // area attack switches to `targets[]` alone, so read `targets` when the count can exceed one.
        {
          ok: true,
          attacker: attackerRef,
          target: single ? single.target : null,
          targets,
          ...(single
            ? {
                beforeHp,
                afterHp,
                damage: single.damage,
                ...(heatDealt > 0 ? { heatDamage: heatDealt } : {}),
                hit: single.outcome === "hit" || single.outcome === "crit",
                ...(tableCheck && tableCheck.op === "table_check" ? { tableRow: tableCheck.row } : {}),
                destroyed,
              }
            : {}),
          ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
          ...(forced ? { forced: true } : {}),
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `barrage <attacker> --weapon <w> --target <ref>|--cell x,y --mounts <m>,<m> [--profile <p>] [--accuracy <n>] [--toward x,y] [--site x,y ...] [--react-toward x,y]` — the Barrage
 * verb (`barrage-sequential-resolution`). Sends ONE **`request_barrage` shot**: a
 * single weapon at a single target, resolved + committed immediately, the roll-as-you-assign model.
 * The authority **auto-detects** opener (charge the Full action, open the mid-attack lock) vs
 * continuation (mid-attack already — no second charge) off its synced lock; it gates per-shot
 * legality (weapon-on-loadout / not-already-fired / Superheavy-alone / <2 fired) + range, resolves,
 * and **auto-closes** the lock when no legal attack remains. Repeat the verb for the second weapon.
 * `--choice <prompt>=<opt>` scripts a decision (variable damage type, Lock On consume);
 * `--react-toward <x,y>` answers a SPATIAL one raised by this shot's own declared-phase clause
 * (addendum). The CLI never
 * resolves locally — it sends the intent and reports the shot's authoritative outcome off the steps.
 * `--mounts` commits the opener's mounts (`decisions/0049`, 2026-09-24 amendment): each entry is
 * a mount key (`mount:1`), a bare mount index (`1`), or any weapon ref, which names that weapon's
 * mount. It is required on the opener (a weaponless Barrage aside); every later shot must then
 * fire a weapon on those mounts, in any order, and may omit it.
 * `--cell x,y` aims the shot at a bare cell (an area weapon's origin) instead of `--target` — the
 * same cell targeting `attack --cell` sends; a Superheavy area weapon (the Bombard Cannon) fires
 * only through a Barrage, so its cell-aimed shell needs this, and `--toward`/`--site` (a Line/Cone
 * aim, Earthshaker Shells' cover placement) as `attack` takes them.
 * The exits are `end-attack <attacker>` (End Barrage Early) and `stop-as-skirmish <attacker>`
 * (Stop Firing after one mount — the action re-prices to a Skirmish).
 */
export const vBarrage = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const attackerRef = parsed.positionals[2];
  if (!attackerRef) {
    return ctx.r.fail("barrage needs <attacker> --weapon <w> --target <ref> [--profile <p>] [--accuracy <n>]", EXIT.usage);
  }
  const weapon = optionValue(parsed, "weapon");
  const cellRaw = optionValue(parsed, "cell");
  const targetRef = optionValue(parsed, "target") ?? (cellRaw !== undefined ? `cell ${cellRaw}` : undefined);
  if (!weapon || !targetRef) {
    return ctx.r.fail("barrage needs --weapon <w> and --target <ref> (or --cell x,y)", EXIT.usage);
  }
  let cell: WireCell | undefined;
  if (cellRaw !== undefined) {
    if (optionValue(parsed, "target") !== undefined) return ctx.r.fail("barrage: pass --target <ref> or --cell x,y, not both", EXIT.usage);
    const mc = /^(-?\d+),(-?\d+)$/.exec(cellRaw.trim());
    if (!mc) return ctx.r.fail(`barrage: --cell must be "x,y" integers (got "${cellRaw}")`, EXIT.usage);
    cell = { grid: "square", x: Number(mc[1]), y: Number(mc[2]) };
  }
  const profile = optionValue(parsed, "profile");
  const accuracyRaw = optionValue(parsed, "accuracy");
  let accuracy = 0;
  if (accuracyRaw !== undefined) {
    const n = Number(accuracyRaw);
    if (!Number.isInteger(n)) {
      return ctx.r.fail(`barrage: --accuracy must be an integer (got "${accuracyRaw}")`, EXIT.usage);
    }
    accuracy = n;
  }
  const choices = parseChoices(parsed);
  // `--toward x,y` (Line/Cone aim) and `--site x,y` (repeatable, area deploy placement) — the
  // same flags `attack` takes, forwarded onto the shot.
  const towardRaw = optionValue(parsed, "toward");
  const siteRaws = optionValues(parsed, "site");
  const mountsRaw = optionValue(parsed, "mounts");
  // `--also <target>` (repeatable): a multi-target weapon's extra targets, as on `attack`.
  const alsoRaws = optionValues(parsed, "also");
  const mountRefs = mountsRaw === undefined ? undefined : mountsRaw.split(",").map((m) => m.trim()).filter((m) => m !== "");
  // `--react-toward x,y` answers a mid-resolution SPATIAL `needs_decision` raised by this shot's
  // own declared-phase clause (`t_hunter:1`'s "fly up to 3" Lunge, `t_siege_specialist:2`'s
  // Impact) — the same flag, parse and semantics as `attack`'s. It must stay accepted here as
  // well as printed in the hint below: a Barrage that halts for a direction cannot be completed
  // without it.
  const reactTowardRaw = optionValue(parsed, "react-toward");
  let reactionToward: WireCell | undefined;
  if (reactTowardRaw !== undefined) {
    const mr = /^(-?\d+),(-?\d+)$/.exec(reactTowardRaw.trim());
    if (!mr) return ctx.r.fail(`barrage: --react-toward must be "x,y" integers (got "${reactTowardRaw}")`, EXIT.usage);
    reactionToward = { grid: "square", x: Number(mr[1]), y: Number(mr[2]) };
  }

  return drive(
    ctx,
    (_actorId, state) => {
      const atk = findCombatant(state, attackerRef);
      if (!atk) throw new EncounterSessionError(`barrage: no attacker matching "${attackerRef}"`);
      // Humane weapon addressing — same resolution
      // `attack` uses, LOCAL before any round-trip; `checkBarrageOpener`/`checkBarrageContinuation`
      // (the pre-existing wall) stay the backstop.
      const weaponRes = resolveWeaponRef(state, atk, weapon);
      if (!weaponRes.ok) throw new EncounterSessionError(`barrage: ${weaponRes.error}`);
      let target: AttackTarget;
      if (cell !== undefined) {
        target = { kind: "cell", cell };
      } else {
        const tgt = findCombatant(state, targetRef);
        if (!tgt) throw new EncounterSessionError(`barrage: no target matching "${targetRef}"`);
        target = { kind: "unit", id: tgt.id };
      }
      const alsoTargets = alsoRaws.map((raw) => {
        const also = findCombatant(state, raw);
        if (!also) throw new EncounterSessionError(`barrage: no --also target matching "${raw}"`);
        return also.id;
      });
      // The opener commits its mounts (required; a weaponless Barrage's fallback strike has none).
      const opening = activeAttack(state.activation)?.action !== "barrage";
      if (opening && mountRefs === undefined && (atk.base.weapons ?? []).length > 0) {
        throw new EncounterSessionError(`barrage: the opener names its committed mounts — pass --mounts <m>,<m> (a mount key like mount:1, a bare index like 1, or a weapon on it)`);
      }
      const mounts = mountRefs?.map((ref) => {
        if (/^mount:\d+$/.test(ref)) return ref;
        if (/^\d+$/.test(ref)) return `mount:${ref}`;
        const w = resolveWeaponRef(state, atk, ref);
        if (!w.ok || w.key === undefined) throw new EncounterSessionError(`barrage: --mounts entry "${ref}" is not a mount or a weapon: ${w.ok ? "unresolved" : w.error}`);
        return mountKeyOf(atk.base.mounts, w.key);
      });
      const sites = siteRaws.length > 0 ? siteRaws.map((raw) => cellArg(state, raw, "barrage --site")) : undefined;
      const toward = towardRaw !== undefined ? cellArg(state, towardRaw, "barrage --toward") : undefined;
      return {
        type: "intent",
        // `weapon` is required for barrage (checked above), so `resolveWeaponRef` never takes
        // its `ref === undefined` passthrough branch here — `?? weapon` just satisfies the
        // (always-defined-in-practice) type without a non-null assertion.
        intent: requestBarrage({ attacker: atk.id, weapon: weaponRes.key ?? weapon, target, alsoTargets, accuracy, profile, choices, reactionToward, mounts, toward, sites }),
      };
    },
    (res) => {
      // The shot halted on an unanswered `needs_decision` (a real hit against a mech always
      // offers Brace) — mirror `attack`'s guard (~line 1270) rather than reading `toHit`/`dealt`/
      // the mid-attack lock off zero applied steps, which would misreport a pending decision as
      // a false "NO RESOLUTION" `ok:true` no-op. The prompt path deliberately omits `midAttack`/
      // `fired` (those describe a *resolved* shot's lock state, meaningless for a halted one).
      if (res.prompt) {
        const hint =
          res.prompt.answerKind === "direction"
            ? `needs a direction "${res.prompt.promptId}" — re-run with --react-toward <x,y>`
            : `needs a choice "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<option>\n  options: ${res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ")}`;
        ctx.r.out(() => console.log(`barrage ${attackerRef} → ${targetRef}: ${hint}`), {
          ok: false,
          needsDecision: res.prompt,
          attacker: attackerRef,
          target: targetRef ?? null,
        });
        return;
      }
      // ONE shot resolves like a single attack: one to_hit per caught target (+ damage on a
      // hit) — a Blast weapon fired through a Barrage segments exactly like a plain `attack`
      // (aoe-attack-headline D3/D4), for the `--json` `targets[]` contract.
      const targets = attackTargets(res.resolutionSteps);
      const single = targets.length === 1 ? targets[0]! : undefined;
      const lock = activeAttack(res.state.activation);
      // The shared narrator (resolution-narration 2.4 wired this site; 2.2 put the Barrage facts
      // — `about.barrage`/`about.noBonus` — on the record so the narrator recognizes a Barrage
      // shot itself). One `barrage` invocation is exactly ONE shot and therefore exactly one
      // committed resolution (`barrage-sequential-resolution`, `decisions/0049`), so
      // `EncounterResult.about`'s first-wins capture holds the shot's own breadcrumb.
      const narrated = narrateAttackOutcome(res.resolutionSteps, res.about, (id) => res.state.combatants[id]?.name ?? id);
      ctx.r.out(
        () => {
          const fired = lock ? lock.weapons.length : 0;
          const on = lock?.mounts !== undefined && lock.mounts.length > 0 ? ` on ${lock.mounts.join(", ")}` : "";
          const phase = lock ? `mid-attack (${fired} fired${on}; end-attack to abandon)` : "Barrage complete";
          // The mid-attack LOCK is live activation state, not a recorded step — the narrator by
          // rule cannot read it, so it rides in as a `trailing` row rather than being folded
          // into the story line (see `narrationLines`' doc comment). `CHAIN`, not `BARRAGE`:
          // the narrator already owns a `BARRAGE   one shot of the Barrage` row (2.2), and two
          // rows sharing a label would read as one fact stated twice.
          for (const line of narrationLines({ narrated, warnings: res.warnings, trailing: [{ label: "CHAIN", text: phase }] })) console.log(line);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          attacker: attackerRef,
          targets,
          ...(single ? { result: single.outcome, damage: single.damage } : {}),
          midAttack: lock !== null,
          fired: lock ? lock.weapons : [],
          mounts: lock?.mounts ?? [],
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `end-attack <attacker>` — the explicit abandon-after-one path, for any multi-shot attack, not
 * just Barrage. Sends an **`end_attack` intent** that closes the in-progress attack's mid-attack lock (no
 * resolution, no further charge — the action was charged on the opener/primary). The authority
 * hard-rejects when the actor is not mid-attack. A one-weapon / Superheavy Barrage auto-closes on
 * its single shot (and the overwhelmingly common Skirmish never opens a lock at all), so this is
 * only needed for a two-weapon Barrage that fired one weapon and chooses not to fire the second, or
 * a lock-open Skirmish declining its one eligible Aux rider.
 */
export const vEndAttack = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const attackerRef = parsed.positionals[2];
  if (!attackerRef) {
    return ctx.r.fail("end-attack needs <attacker>", EXIT.usage);
  }
  // Captured pre-close so the report can name which action ended (Barrage vs Skirmish vs Full
  // Tech) — the lock is gone by the time the success callback reads the post-command state.
  let lockAction: "skirmish" | "barrage" | "full_tech" | undefined;
  return drive(
    ctx,
    (_actorId, state) => {
      const atk = findCombatant(state, attackerRef);
      if (!atk) throw new EncounterSessionError(`end-attack: no attacker matching "${attackerRef}"`);
      lockAction = activeAttack(state.activation)?.action;
      return { type: "intent", intent: endAttack(atk.id) };
    },
    (res) => {
      ctx.r.out(
        () => {
          const label = lockAction === "skirmish" ? "Skirmish" : lockAction === "full_tech" ? "Full Tech" : "Barrage";
          console.log(`end-attack ${attackerRef}: ${label} ended`);
          console.log(renderEncounter(res.state));
        },
        { ok: true, attacker: attackerRef, midAttack: activeAttack(res.state.activation) !== null, state: res.state, undoState: res.undoState },
      );
    },
  );
};

/**
 * `stop-as-skirmish <attacker>` — the Barrage's "Stop Firing, converts to Skirmish" exit
 * (`decisions/0049`, 2026-09-24 amendment). Sends a **`stop_barrage_as_skirmish` intent**: legal
 * only while the attacker's Barrage has fired on ONE mount. The authority re-prices the action
 * (the Full spend becomes a Quick — one action back; Skirmish marked used, Barrage not) and closes
 * the lock, as one undoable command. Once weapons on both mounts fired, use `end-attack`.
 */
export const vStopAsSkirmish = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const attackerRef = parsed.positionals[2];
  if (!attackerRef) {
    return ctx.r.fail("stop-as-skirmish needs <attacker>", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const atk = findCombatant(state, attackerRef);
      if (!atk) throw new EncounterSessionError(`stop-as-skirmish: no attacker matching "${attackerRef}"`);
      return { type: "intent", intent: stopBarrageAsSkirmish(atk.id) };
    },
    (res) => {
      const t = res.state.activation.turn;
      const actionsLeft = t.phase === "acting" ? t.budget.actions : 0;
      ctx.r.out(
        () => {
          console.log(`stop-as-skirmish ${attackerRef}: Barrage kept as a Skirmish — ${actionsLeft} action(s) left`);
          console.log(renderEncounter(res.state));
        },
        { ok: true, attacker: attackerRef, midAttack: activeAttack(res.state.activation) !== null, actionsLeft, state: res.state, undoState: res.undoState },
      );
    },
  );
};

/**
 * `activate <actor> <action> [--target <ref>] [--choice prompt=opt...]` — the action-activation
 * verb (effects-engine E2 — the `action` kind). Sends a **`request_activate` intent**; the
 * authority gathers the named overlay `action` off the actor, interprets its authored effect
 * (force_save / add_status / resource / if / choose) into resolved steps, applies them, logs, and
 * broadcasts. Like `attack` the CLI never resolves locally — it sends the intent and reports the
 * authoritative state.
 *
 * `<actor>` + `<action>` are positionals (`encounter activate <actor> <action>`); the actor is
 * resolved against the current state (id/name substring), the action is the overlay entity id (an
 * item/system id, e.g. `mw_overpower_caliber`). `--target` binds the action's `target` ref;
 * `--choice prompt=opt` scripts a `choose` decision.
 */
export const vActivate = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  const action = parsed.positionals[3];
  if (!actorRef || !action) {
    return ctx.r.fail("activate needs <actor> <action> (actor id/name + the overlay action id)", EXIT.usage);
  }
  const targetRef = optionValue(parsed, "target");
  const choices = parseChoices(parsed);
  // `--site x,y` (repeatable) / `--toward x,y` — the area template's recorded center/direction
  // (Q3), parsed mode-aware against the live encounter grid (a hex enc parses "q,r", a square enc
  // "x,y"), so an area `for_each` enumerates from the thrown point. `--site` doing double duty
  // a SINGLE occurrence still feeds the legacy singular
  // `site` (Smoke/HEX Charges thrown to one point) from its first value; EVERY occurrence, in
  // order, also feeds the plural `sites` (a directed multi-pick placement — Jericho's two cover
  // sections, `--site 6,5 --site 6,6`; the turret drone's one spawn cell, `--site 1,0`). Both fields
  // can ride the same intent harmlessly — `checkActivateSiteRange`/the directed-deploy room gate
  // (task 1.4) each stand down for an action that doesn't declare their own kind of reach/shape.
  const siteRaws = optionValues(parsed, "site");
  const towardRaw = optionValue(parsed, "toward");
  return drive(
    ctx,
    (actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`activate: no actor matching "${actorRef}"`);
      let targetId: CombatantId | undefined;
      if (targetRef !== undefined) {
        const tgt = findCombatant(state, targetRef);
        if (!tgt) throw new EncounterSessionError(`activate: no target matching "${targetRef}"`);
        targetId = tgt.id;
      }
      const sites = siteRaws.length > 0 ? siteRaws.map((raw) => cellArg(state, raw, "activate --site")) : undefined;
      const site = sites?.[0];
      const toward = towardRaw !== undefined ? cellArg(state, towardRaw, "activate --toward") : undefined;
      return { type: "intent", intent: requestActivate({ actor: actor.id, action, target: targetId, choices, site, toward, sites }) };
    },
    (res) => {
      // The action hit an unanswered `choose` (combat-resolution-ui, step 4): the CLI
      // is a one-shot driver, so it surfaces the prompt + the re-run hint rather than
      // resolving interactively (the modal round-trip is the browser's).
      if (res.prompt) {
        const opts = res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ");
        // A direction halt (Charge's, Impale's move) is answered with `--toward`, the field
        // `request_activate` carries it in; a combatant pick (Impale's target) with `--choice`
        // naming the combatant id.
        const hint =
          res.prompt.answerKind === "direction"
            ? `needs a direction "${res.prompt.promptId}" — re-run with --toward <x,y>`
            : res.prompt.answerKind === "combatant"
              ? `needs a pick "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<combatant id>\n  candidates: ${opts}`
              : res.prompt.answerKind === "combatants"
                ? `needs picks "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<id>,<id>… (empty for none)\n  candidates: ${opts}`
              : `needs a choice "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<option>\n  options: ${opts}`;
        return ctx.r.out(
          () => console.log(`activate ${actorRef} → ${action}: ${hint}`),
          { ok: false, needsDecision: res.prompt, actor: actorRef, action },
        );
      }
      return ctx.r.out(() => console.log(`activate ${actorRef} → ${action}\n${renderEncounter(res.state)}`), {
        ok: true,
        actor: actorRef,
        action,
        target: targetRef ?? null,
        // Advisory resolver warnings ride the SAME accumulation site every resolving verb reads
        // (`encounter-session.ts` — attack/barrage/activate/tech all get them for free), so an
        // action whose authored effect raises one (Impale's un-automated grapple-pull, Avalanche
        // Charge's random-target rule) must surface it here too. Omitted when empty, byte-identical
        // to the `attack` verb's own spread above — without this a `--json` driver could only read
        // the advisory back off `<world>/feed.jsonl`.
        ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
        events: res.events,
        state: res.state,
        undoState: res.undoState,
      });
    },
  );
};

/**
 * `quick-tech <actor> <option> --target <ref> [--accuracy <n>] [--choice prompt=opt...]` — the
 * **Quick Tech menu** verb. Quick Tech (RAW Core p. 67) is one Quick
 * action presenting a *choose-one* sub-menu; `<option>` picks one of the four built-ins ({@link
 * QUICK_TECH_OPTIONS} — `scan` | `lock_on` | `invade` | `bolster`) and the verb routes it through
 * the menu model (`quickTechIntent`) to the intent its **existing** resolver consumes:
 *
 *   - `invade` → a tech `request_attack { tech: true, weapon: "act_invade" }` (d20 vs E-DEFENSE →
 *     the FRAGMENT SIGNAL menu; `--choice invade_option=fragment_signal` records the default).
 *   - `lock_on` / `bolster` / `scan` → a `request_activate` over `act_lock_on` / `act_bolster` /
 *     `act_scan` (Scan mechanically reveals — sets the target's `disclosure` to `full`,
 *     Sensors-range + LoS gated, undoable).
 *
 * The CLI never resolves locally — it sends the model's intent and reports the authoritative state.
 * This is the *menu path* the surface will drive; the direct `attack --tech` / `activate` verbs
 * stay for the unmenued case. The option set is the shared legality seam (`legalQuickTechOptions`)
 * the NPC tech path will reuse — no Biological tech-immunity filter fires in v1 (no such trait
 * yet).
 */
export const vQuickTech = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  const optionId = parsed.positionals[3];
  if (!actorRef || !optionId) {
    const ids = QUICK_TECH_OPTIONS.map((o) => o.id).join(" | ");
    return ctx.r.fail(`quick-tech needs <actor> <option> (option: ${ids})`, EXIT.usage);
  }
  const option = quickTechOption(optionId);
  if (!option) {
    const ids = QUICK_TECH_OPTIONS.map((o) => o.id).join(" | ");
    return ctx.r.fail(`quick-tech: unknown option "${optionId}" (expected: ${ids})`, EXIT.usage);
  }
  const targetRef = optionValue(parsed, "target");
  if (targetRef === undefined) {
    return ctx.r.fail(`quick-tech ${option.name} needs --target <ref> (the combatant the option targets)`, EXIT.usage);
  }
  const choices = parseChoices(parsed);
  const accRaw = optionValue(parsed, "accuracy");
  let accuracy = 0;
  if (accRaw !== undefined) {
    const n = Number(accRaw);
    if (!Number.isInteger(n)) return ctx.r.fail(`quick-tech: --accuracy must be an integer (got "${accRaw}")`, EXIT.usage);
    accuracy = n;
  }

  // Captured across the round-trip so the Invade (tech-attack) route can report the resolved
  // outcome off the authoritative state diff, exactly like the `attack` verb.
  let targetId: CombatantId | null = null;
  let beforeHp = 0;

  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`quick-tech: no actor matching "${actorRef}"`);
      const tgt = findCombatant(state, targetRef);
      if (!tgt) throw new EncounterSessionError(`quick-tech: no target matching "${targetRef}"`);
      targetId = tgt.id;
      beforeHp = tgt.current.hp;
      // Route through the menu model — the SAME intent the direct verb would build.
      const intent = quickTechIntent(option.id, { actor: actor.id, target: tgt.id, accuracy, choices });
      return { type: "intent", intent };
    },
    (res) => {
      // The call halted on an unanswered `needs_decision` (Invade's on-hit FRAGMENT SIGNAL menu
      // when fired without a pre-answered `--choice invade_option=<opt>`) — mirror `full-tech`'s
      // guard (`cli-attack-prompt-reporting`): surface the pending decision, not a false
      // "resolved" `ok:true` no-op read off zero applied steps. A halted call never applies its
      // on-hit effect, so nothing below (hit/heat/menu) has actually landed yet.
      if (res.prompt) {
        const hint =
          res.prompt.answerKind === "direction"
            ? `needs a direction "${res.prompt.promptId}" — re-run with --react-toward <x,y>`
            : `needs a choice "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<option>\n  options: ${res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ")}`;
        return ctx.r.out(() => console.log(`quick-tech ${actorRef} → ${option.name} → ${targetRef}: ${hint}`), {
          ok: false,
          needsDecision: res.prompt,
          actor: actorRef,
          option: option.id,
          target: targetRef,
        });
      }
      if (option.route.kind === "tech_attack") {
        // Invade: report hit/miss + the on-hit menu effect off the recorded steps (mirrors `attack`).
        const tgt = targetId ? res.state.combatants[targetId] : undefined;
        const toHit = res.resolutionSteps.find((s) => s.op === "to_hit");
        const hitResult = toHit && toHit.op === "to_hit" ? toHit.result : undefined;
        const hit = hitResult === "hit" || hitResult === "crit";
        const outcome = toHit === undefined ? "NO RESOLUTION (resolved to no steps)" : hitResult === "crit" ? "CRIT" : hit ? "HIT" : "MISS";
        return ctx.r.out(
          () => {
            console.log(`quick-tech ${actorRef} → Invade → ${targetRef}: ${outcome}`);
            console.log(renderEncounter(res.state));
          },
          { ok: true, option: option.id, actor: actorRef, target: targetId, hit, events: res.events, state: res.state, undoState: res.undoState },
        );
      }
      // Lock On / Bolster / Scan: an activation — report the authoritative state (a successful
      // Scan's reveal — `disclosure` flipped to `full` on the target — is already IN
      // `res.state`).
      return ctx.r.out(
        () => {
          console.log(`quick-tech ${actorRef} → ${option.name} → ${targetRef}`);
          console.log(renderEncounter(res.state));
        },
        { ok: true, option: option.id, actor: actorRef, target: targetRef, events: res.events, state: res.state, undoState: res.undoState },
      );
    },
  );
};

/**
 * `full-tech <actor> --tech <option>:<target>[:acc] [--choice <prompt>=<opt>]` — the **Full Tech**
 * verb, resolved **sequentially, one pick per call**, mirroring `barrage`'s shape. Sends **ONE**
 * `request_full_tech` pick per call — the mech **Full action** that takes two Quick Tech options
 * (Core p.71: "may repeat the same one"), each pick routed through the `quickTechIntent` router to
 * its option's existing resolver and resolved **immediately**. The authority auto-detects opener (charge the Full action) vs
 * continuation (no second charge, off its mid-attack lock) exactly like `barrage`; run this verb
 * twice to complete a Full Tech (`end-attack` abandons after one).
 *
 * `--tech` names a Quick Tech option (`scan` | `lock_on` | `invade` | `bolster`, or the bare id of
 * a Quick Tech action the actor carries, e.g. `npcf_crush_targeting_goliath`), a target (id/name
 * substring), and an optional net accuracy (`<option>:<target>:<acc>`) — a mech may repeat the same
 * option across the two calls (e.g. `bolster:foo` then `bolster:bar` is legal); an NPC's two picks
 * must differ (Core p.280), and the authority refuses its repeat. `--choice <prompt>=<opt>`
 * scripts this pick's decision (e.g. `--choice invade_option=fragment_signal` — no longer
 * namespaced, since a call carries exactly one pick). The CLI never resolves locally — it sends the
 * intent and reports the pick's authoritative outcome.
 */
export const vFullTech = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    const ids = QUICK_TECH_OPTIONS.map((o) => o.id).join(" | ");
    return ctx.r.fail(`full-tech needs <actor> and --tech <option>:<target>[:acc] (option: ${ids})`, EXIT.usage);
  }
  const techRaw = optionValue(parsed, "tech");
  if (!techRaw) {
    return ctx.r.fail("full-tech needs --tech <option>:<target>[:acc] (run twice to complete a Full Tech)", EXIT.usage);
  }
  const choices = parseChoices(parsed);
  const parts = techRaw.split(":");
  if (parts.length < 2 || !parts[0] || !parts[1]) {
    return ctx.r.fail(`full-tech: --tech must be "<option>:<target>[:acc]" (got "${techRaw}")`, EXIT.usage);
  }
  // A carried Quick Tech action is checked by the authority, which knows what the actor carries.
  const option = parts[0];
  const targetRef = parts[1];
  let accuracy = 0;
  if (parts[2] !== undefined && parts[2] !== "") {
    const n = Number(parts[2]);
    if (!Number.isInteger(n)) {
      return ctx.r.fail(`full-tech: --tech accuracy must be an integer (got "${parts[2]}")`, EXIT.usage);
    }
    accuracy = n;
  }

  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`full-tech: no actor matching "${actorRef}"`);
      const tgt = findCombatant(state, targetRef);
      if (!tgt) throw new EncounterSessionError(`full-tech: no target matching "${targetRef}"`);
      return { type: "intent", intent: requestFullTech({ actor: actor.id, option, target: tgt.id, accuracy, choices }) };
    },
    (res) => {
      // The pick halted on an unanswered `needs_decision` (Invade's on-hit FRAGMENT SIGNAL menu
      // when fired without a pre-answered `--choice invade_option=<opt>`) — mirror `barrage`'s
      // guard (`cli-attack-prompt-reporting`): surface the pending decision, not a false
      // "Full Tech complete" `ok:true` no-op read off zero applied steps. A halted pick never
      // folds into the opener/continuation batch, so the lock/turn-economy are UNCHANGED —
      // deliberately omit `midAttack`/`fired` (they describe a *resolved* pick's lock state).
      if (res.prompt) {
        const hint =
          res.prompt.answerKind === "direction"
            ? `needs a direction "${res.prompt.promptId}" — re-run with --react-toward <x,y>`
            : `needs a choice "${res.prompt.promptId}" — re-run with --choice ${res.prompt.promptId}=<option>\n  options: ${res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ")}`;
        ctx.r.out(() => console.log(`full-tech ${actorRef}: ${quickTechOption(option)?.name ?? option} → ${targetRef}: ${hint}`), {
          ok: false,
          needsDecision: res.prompt,
          actor: actorRef,
          option,
          target: targetRef ?? null,
        });
        return;
      }
      // ONE pick resolves like a single Quick Tech: a tech-attack pick (Invade) contributes a
      // `to_hit`; an activate pick (Lock On / Bolster / Scan) contributes no `to_hit` — the
      // resulting status shows in the rendered state below.
      const toHit = res.resolutionSteps.find((s) => s.op === "to_hit");
      const lock = activeAttack(res.state.activation);
      ctx.r.out(
        () => {
          const label = toHit && toHit.op === "to_hit" ? (toHit.result === "crit" ? "CRIT" : toHit.result === "hit" ? "HIT" : "MISS") : undefined;
          const fired = lock ? lock.weapons.length : 0;
          const phase = lock ? ` — mid-attack (${fired} fired; end-attack to abandon)` : " — Full Tech complete";
          console.log(`full-tech ${actorRef}: ${quickTechOption(option)?.name ?? option} → ${targetRef}${label ? `: ${label}` : ""}${phase}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          option,
          target: targetRef,
          midAttack: lock !== null,
          fired: lock ? lock.weapons : [],
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `stabilize <actor> --primary <cool|patch> [--secondary <reload|clear-burn|clear-condition|end-save-effect>] [--status <name>]`
 * — the mech self-maintenance **Full action**. Sends a
 * **`request_stabilize` intent**: the authority resolves the chosen primary + secondary into one
 * `apply_resolved` charged as a single Full action, undoable as one logical unit.
 *
 * `--primary cool` clears all heat + removes Exposed; `--primary patch` spends one repair from the
 * Repair Cap to restore all HP (hard-rejected when no repairs remain). `--secondary` then picks one
 * of: `reload` (no-op stub — no Loading-weapon state yet), `clear-burn`, `clear-condition`, or
 * `end-save-effect`; the latter two name the status via `--status <name>` (e.g. `--status Stunned`).
 * Both choices ride one round-trip. The CLI never resolves locally — it sends the intent and reports
 * the authoritative outcome off the recorded steps.
 */
export const STABILIZE_SECONDARIES: Record<string, StabilizeSecondary> = {
  reload: "reload",
  "clear-burn": "clear_burn",
  clear_burn: "clear_burn",
  "clear-condition": "clear_condition",
  clear_condition: "clear_condition",
  "end-save-effect": "end_save_effect",
  end_save_effect: "end_save_effect",
};

export const vStabilize = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("stabilize needs <actor> and --primary <cool|patch>", EXIT.usage);
  }
  const primaryRaw = optionValue(parsed, "primary");
  if (primaryRaw !== "cool" && primaryRaw !== "patch") {
    return ctx.r.fail(`stabilize: --primary must be "cool" or "patch" (got "${primaryRaw ?? ""}")`, EXIT.usage);
  }
  const primary: StabilizePrimary = primaryRaw;
  const secondaryRaw = optionValue(parsed, "secondary");
  let secondary: StabilizeSecondary | undefined;
  if (secondaryRaw !== undefined) {
    const mapped = STABILIZE_SECONDARIES[secondaryRaw];
    if (mapped === undefined) {
      return ctx.r.fail(
        `stabilize: --secondary must be one of reload | clear-burn | clear-condition | end-save-effect (got "${secondaryRaw}")`,
        EXIT.usage,
      );
    }
    secondary = mapped;
  }
  const secondaryStatus = optionValue(parsed, "status");
  if ((secondary === "clear_condition" || secondary === "end_save_effect") && !secondaryStatus) {
    return ctx.r.fail(`stabilize: --secondary ${secondaryRaw} needs --status <name> (the condition/effect to clear)`, EXIT.usage);
  }

  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`stabilize: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestStabilize({ actor: actor.id, primary, secondary, secondaryStatus }) };
    },
    (res) => {
      // Summarize what the resolution actually changed off the recorded steps.
      const changes: string[] = [];
      for (const s of res.resolutionSteps) {
        if (s.op === "heat_delta") changes.push(`heat ${s.delta >= 0 ? "+" : ""}${s.delta}`);
        else if (s.op === "hp_delta") changes.push(`HP ${s.delta >= 0 ? "+" : ""}${s.delta}`);
        else if (s.op === "resource_delta") changes.push(`${s.key} ${s.delta >= 0 ? "+" : ""}${s.delta}`);
        else if (s.op === "status_remove") changes.push(`cleared ${s.status}`);
        else if (s.op === "burn_set") changes.push(`burn → ${s.burn}`);
      }
      ctx.r.out(
        () => {
          const sec = secondary ? ` + ${secondaryRaw}` : "";
          console.log(`stabilize ${actorRef}: ${primary}${sec} — ${changes.length > 0 ? changes.join(", ") : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          primary,
          secondary: secondary ?? null,
          secondaryStatus: secondaryStatus ?? null,
          changes,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `overcharge <actor>` — the mech reactor push (RAW Core p.78). Sends a
 * **`request_overcharge` intent**: the authority rolls the escalating self-heat at the actor's
 * current step (**1 → 1d3 → 1d6 → 1d6+4**), runs it through the heat / Overheating path,
 * advances the step, and grants **+1 Quick action** to the actor's turn — all one atomic, undoable
 * unit. **Once per turn**, mech-only (NPCs cannot Overcharge), on the actor's own turn — a second
 * Overcharge the same turn / an NPC / an off-turn call is hard-rejected before any dice. The CLI
 * never resolves locally — it reports the authoritative outcome off the recorded steps.
 */
export const vOvercharge = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("overcharge needs <actor> (the mech taking Overcharge)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`overcharge: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestOvercharge(actor.id) };
    },
    (res) => {
      // Summarize off the recorded steps: the heat taken (sum of positive heat_delta — the
      // self-heat before any overheating clear), whether the cascade fired (a stress_delta /
      // table_check witness), and the escalation step reached (the post-apply overcharge_count).
      let heatTaken = 0;
      let overheated = false;
      for (const s of res.resolutionSteps) {
        if (s.op === "heat_delta" && s.delta > 0) heatTaken += s.delta;
        if (s.op === "stress_delta" || s.op === "table_check") overheated = true;
      }
      const actorState = findCombatant(res.state, actorRef);
      const step = actorState?.current.resources?.[OVERCHARGE_COUNT_RESOURCE] ?? 0;
      ctx.r.out(
        () => {
          const oh = overheated ? " — OVERHEATING triggered" : "";
          console.log(`overcharge ${actorRef}: took ${heatTaken} heat (escalation step now ${step})${oh}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          heatTaken,
          overheated,
          step,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `forecast-attack --attacker <ref> (--target <ref> | --cell x,y) [--weapon <key>] [--profile <id>] [--accuracy N]
 * [--tech invade|<tech action id>] [--choice prompt=opt ...] [--viewer <slot>]` — READ-ONLY: what
 * the attack would roll against the target, or with `--cell` against every target an area weapon
 * aimed there catches, before anything commits
 * (`projects/target-hover-forecast.md` 2.1). It reads the session's state over one read-only
 * round-trip and the world's sidecars over REST, rebuilds the merged overlay the room resolves
 * with (the browser's pipeline: `parseSidecar` → `loadSidecarChain` → `mergeOverlays` over
 * `SEED_OVERLAY`), and prints `forecastAttack` masked for the session's own login. `--viewer`
 * (GM only) previews a player slot's mask instead. It sends nothing.
 */
export const vForecastAttack = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const verb = "forecast-attack";
  const attackerRef = optionValue(parsed, "attacker");
  const targetRef = optionValue(parsed, "target");
  // `--cell x,y` aims an area weapon at a bare cell, as `attack --cell` does, and forecasts every caught target.
  const cellRaw = optionValue(parsed, "cell");
  if (attackerRef === undefined || (targetRef === undefined && cellRaw === undefined)) return ctx.r.fail(`${verb} needs --attacker <ref> and --target <ref> or --cell x,y`, EXIT.usage);
  let cell: WireCell | undefined;
  if (cellRaw !== undefined) {
    const m = /^(-?\d+),(-?\d+)$/.exec(cellRaw.trim());
    if (!m) return ctx.r.fail(`${verb}: --cell must be "x,y" integers (got "${cellRaw}")`, EXIT.usage);
    cell = { grid: "square", x: Number(m[1]), y: Number(m[2]) };
  }
  const accRaw = optionValue(parsed, "accuracy");
  const accuracy = accRaw === undefined ? 0 : Number(accRaw);
  if (!Number.isInteger(accuracy)) return ctx.r.fail(`${verb}: --accuracy must be an integer (got "${accRaw}")`, EXIT.usage);
  // `--tech invade` names Invade; `--tech <id>` a system-granted tech attack; a bare `--tech`
  // takes the tech action from `--weapon`, as `attack --tech --weapon act_invade` does.
  const techValue = optionValue(parsed, "tech");
  const tech = techValue !== undefined || hasFlag(parsed, "tech");
  const weaponRef = techValue === "invade" ? "act_invade" : (techValue ?? optionValue(parsed, "weapon"));
  const isGm = "hostKey" in ctx.credential;
  const viewerSlot = optionValue(parsed, "viewer");
  if (viewerSlot !== undefined && !isGm) return ctx.r.fail(`${verb}: --viewer is GM-only (it previews another slot's mask)`, EXIT.usage);
  const viewer: ForecastViewer = viewerSlot !== undefined ? { role: "player", viewerSlot } : isGm ? { role: "gm", viewerSlot: null } : { role: "player", viewerSlot: ctx.actorId };

  const res = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });
  const atk = findCombatant(res.state, attackerRef);
  if (!atk) return ctx.r.fail(`${verb}: no attacker matching "${attackerRef}"`, EXIT.failed);
  const tgt = targetRef !== undefined ? findCombatant(res.state, targetRef) : undefined;
  if (targetRef !== undefined && !tgt) return ctx.r.fail(`${verb}: no target matching "${targetRef}"`, EXIT.failed);
  const weaponRes = resolveWeaponRef(res.state, atk, weaponRef);
  if (!weaponRes.ok) return ctx.r.fail(`${verb}: ${weaponRes.error}${tech ? ` — ${techAttackIdsHint(res.state, atk)}` : ""}`, EXIT.failed);

  const fetched = await fetchWorldOverlay(ctx);
  if (!fetched.ok) return ctx.r.fail(`${verb}: ${fetched.error}`, EXIT.failed);
  const overlay = fetched.value;

  const choices = parseChoices(parsed);
  const profile = optionValue(parsed, "profile");
  const attack = {
    attackerId: atk.id,
    accuracy,
    ...(weaponRes.key !== undefined ? { weapon: weaponRes.key } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(tech ? { tech: true } : {}),
    ...(choices !== undefined ? { choices } : {}),
    ...(cell !== undefined ? { cell } : {}),
  };
  if (tgt === undefined) {
    const reports = forecastAreaAttackReports({ state: res.state, overlay, viewer, attack });
    return emitAreaForecastAttack(ctx, { state: res.state, reports, attackerName: atk.name, cellText: cellRaw ?? "", viewerSlot });
  }
  const report = forecastAttackReport({ state: res.state, overlay, viewer, attack: { ...attack, targetId: tgt.id } });
  return emitForecastAttack(ctx, { report, attackerName: atk.name, targetName: tgt.name, viewerSlot });
};

/** Print an area forecast, one block per caught target; nothing caught is a failure. Split out so tests reach it without a server. */
export function emitAreaForecastAttack(
  ctx: Pick<EncCtx, "r">,
  args: { state: EncounterState; reports: { targetId: string; report: ForecastAttackReport }[]; attackerName: string; cellText: string; viewerSlot: string | undefined },
): number {
  const { state, reports, attackerName, cellText, viewerSlot } = args;
  if (reports.length === 0) return ctx.r.fail(`forecast-attack: the area at ${cellText} catches no one (or the weapon has no area)`, EXIT.failed);
  ctx.r.out(
    () => {
      console.log(`forecast: ${attackerName} → area at ${cellText}, ${reports.length} caught${viewerSlot !== undefined ? `  (as seen by ${viewerSlot})` : ""}`);
      for (const { targetId, report } of reports) {
        console.log(`  ${state.combatants[targetId]?.name ?? targetId}`);
        if (!report.ok) console.log(`    illegal — ${report.illegal}`);
        else for (const line of report.lines) console.log(`    ${line}`);
      }
    },
    {
      ok: true,
      targets: reports.map(({ targetId, report }) =>
        report.ok ? { targetId, forecast: report.forecast, ...(report.dependsOn !== undefined ? { dependsOn: report.dependsOn } : {}) } : { targetId, illegal: report.illegal },
      ),
    },
  );
  return EXIT.ok;
}

/** Print a forecast report (or its illegal reason, exit {@link EXIT.failed}). Split out so tests reach it without a server. */
export function emitForecastAttack(
  ctx: Pick<EncCtx, "r">,
  args: { report: ForecastAttackReport; attackerName: string; targetName: string; viewerSlot: string | undefined },
): number {
  const { report, attackerName, targetName, viewerSlot } = args;
  if (!report.ok) return ctx.r.fail(`forecast-attack: illegal — ${report.illegal}`, EXIT.failed);
  ctx.r.out(
    () => {
      console.log(`forecast: ${attackerName} → ${targetName}${viewerSlot !== undefined ? `  (as seen by ${viewerSlot})` : ""}`);
      for (const line of report.lines) console.log(`  ${line}`);
    },
    { ok: true, forecast: report.forecast, ...(report.dependsOn !== undefined ? { dependsOn: report.dependsOn } : {}) },
  );
  return EXIT.ok;
}
