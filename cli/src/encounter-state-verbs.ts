import { grantOvershieldStep } from "@lancer-vtt/rules";
import { type CombatantId, type Side, type StatusExpiry, type RulingSpec, ATTACK_VERBS, OVERSHIELD_RESOURCE, isAttackVerb, sideOf } from "@lancer-vtt/domain";
import { hasFlag, optionValue, optionValues, type ParsedArgs } from "./args";
import { applyStatus, grantActionAllowance, requestGmDamage, grantMove, grantRuling, removeStatus, resourceDelta, resourceSet, setCombatantName, setController, setAffordanceState, setWeaponLoaded, setBurn, setDisclosure, setHeat, setHp, setHpDisclosure, setStress, setStructure, setTokenImage } from "./encounter-commands";
import { narrateAttackOutcome, narrationLines } from "./attackOutcome";
import { uploadImageFile } from "./uploadImage";
import { TOKEN_IMAGES_CATEGORY, newTokenImageVersion, tokenImageUploadId } from "@lancer-vtt/shared";
import { EncounterSessionError, runEncounterOnce, type EncounterDrive } from "./encounter-session";
import { combatantSummary, findCombatant, renderEncounter, resolveWeaponRef } from "./encounter-view";
import { EXIT } from "./report";
import { need, needEnum, needInt } from "./argHelpers";
import { type EncCtx, resolveCombatantId, requireCombatantId, drive, parseChoices } from "./encounter-verb-context";

/** The GM-adjudicable damage types — `GmDamageType`'s members as a runtime tuple for `needEnum`. Kept in this one place so the CLI, the help text and the type stay one list. */
const GM_DAMAGE_TYPES = ["kinetic", "energy", "explosive", "burn", "heat"] as const;

export const vLs = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> =>
  drive(ctx, null, (res) => {
    const combatants = Object.values(res.state.combatants);
    ctx.r.out(
      () => {
        console.log(`encounter ${res.encounterId} — ${combatants.length} combatant(s)`);
        for (const id of res.state.order) {
          const c = res.state.combatants[id];
          if (c) console.log(`  ${combatantSummary(c)}`);
        }
      },
      { ok: true, encounterId: res.encounterId, you: res.you.id, state: res.state },
    );
  });

export const vShow = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> =>
  drive(ctx, null, (res) => {
    ctx.r.out(() => console.log(renderEncounter(res.state)), {
      ok: true,
      encounterId: res.encounterId,
      state: res.state,
      undoState: res.undoState,
    });
  });

/** Build a value-set verb (set-hp / set-heat): resolve combatant, send absolute set. */
export function makeSetValueVerb(
  verb: string,
  valueKey: string,
  build: (actorId: string, id: CombatantId, value: number) => EncounterDrive,
) {
  return async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
    const ref = need({ r: ctx.r, parsed, key: "combatant", verb: verb });
    if (ref === null) return EXIT.usage;
    const value = needInt({ r: ctx.r, parsed, key: valueKey, verb: verb });
    if (value === null) return EXIT.usage;
    return drive(
      ctx,
      (actorId, state) => {
        const id = requireCombatantId({ ctx, state, ref, verb: verb });
        return build(actorId, id, value);
      },
      (res) => ctx.r.out(() => console.log(`${verb}: ${ref} → ${value}\n${renderEncounter(res.state)}`), {
        ok: true,
        state: res.state,
        undoState: res.undoState,
      }),
    );
  };
}

export const vSetHp = makeSetValueVerb("set-hp", "hp", (a, id, v) => setHp(a, id, v));

export const vSetHeat = makeSetValueVerb("set-heat", "heat", (a, id, v) => setHeat(a, id, v));

export const vSetStructure = makeSetValueVerb("set-structure", "structure", (a, id, v) => setStructure(a, id, v));

export const vSetStress = makeSetValueVerb("set-stress", "stress", (a, id, v) => setStress(a, id, v));

export const vSetBurn = makeSetValueVerb("set-burn", "burn", (a, id, v) => setBurn(a, id, v));

/**
 * `set-charge --combatant <ref> --key <key> [--uses <n>] [--discharged | --recharged]` — the GM
 * setter for one `current.affordanceState` entry (`set_affordance_state`): consumed uses against
 * the affordance's cap, and whether it is discharged awaiting Recharge. The flags left out are
 * cleared, so the entry becomes exactly what the call names; with neither `--uses` nor
 * `--discharged` the key is cleared. `--key` is the affordance record's `key` (the
 * `affordanceState` key `encounter show --json` prints) or a weapon instance key.
 */
export const vSetCharge = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "set-charge" });
  if (ref === null) return EXIT.usage;
  const key = need({ r: ctx.r, parsed, key: "key", verb: "set-charge" });
  if (key === null) return EXIT.usage;
  const usesRaw = optionValue(parsed, "uses");
  const uses = usesRaw === undefined ? undefined : Number(usesRaw);
  if (uses !== undefined && (!Number.isInteger(uses) || uses < 0)) {
    return ctx.r.fail(`set-charge: --uses must be a non-negative integer (got "${usesRaw}")`, EXIT.usage);
  }
  if (hasFlag(parsed, "discharged") && hasFlag(parsed, "recharged")) {
    return ctx.r.fail("set-charge: --discharged and --recharged are opposites; pass one", EXIT.usage);
  }
  const discharged = hasFlag(parsed, "discharged");
  const entry = uses === undefined && !discharged ? undefined : { ...(uses !== undefined ? { uses } : {}), ...(discharged ? { discharged: true as const } : {}) };
  return drive(
    ctx,
    (actorId, state) => setAffordanceState(actorId, requireCombatantId({ ctx, state, ref, verb: "set-charge" }), { key, ...(entry !== undefined ? { entry } : {}) }),
    (res) =>
      ctx.r.out(() => console.log(`set-charge: ${ref} ${key} → ${entry === undefined ? "cleared" : JSON.stringify(entry)}\n${renderEncounter(res.state)}`), {
        ok: true,
        state: res.state,
        undoState: res.undoState,
      }),
  );
};

/**
 * `set-loaded --combatant <ref> --weapon <ref> [--unloaded]` — the GM reload setter
 * (`set_weapon_loaded`, `decisions/0209`): mark a Loading weapon loaded ("the reload didn't go
 * through"), or unloaded with `--unloaded`. `--weapon` takes an instance key, compendium id or name.
 */
export const vSetLoaded = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "set-loaded" });
  if (ref === null) return EXIT.usage;
  const weaponRef = need({ r: ctx.r, parsed, key: "weapon", verb: "set-loaded" });
  if (weaponRef === null) return EXIT.usage;
  const loaded = !hasFlag(parsed, "unloaded");
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "set-loaded" });
      const weapon = resolveWeaponRef(state, state.combatants[id]!, weaponRef);
      if (!weapon.ok) throw new EncounterSessionError(`set-loaded: ${weapon.error}`);
      return setWeaponLoaded(actorId, id, { weapon: weapon.key ?? weaponRef, loaded });
    },
    (res) =>
      ctx.r.out(() => console.log(`set-loaded: ${ref} ${weaponRef} → ${loaded ? "loaded" : "unloaded"}\n${renderEncounter(res.state)}`), {
        ok: true,
        state: res.state,
        undoState: res.undoState,
      }),
  );
};

/**
 * The `--expiry <token>` flag's human-friendly flat-string vocabulary → the object-shaped
 * {@link StatusExpiry}. The CLI keeps the terse flat tokens because typing JSON on a flag is
 * bad ergonomics; the object shape is the persisted one.
 */
export const CLI_EXPIRY_ALIASES: Readonly<Record<string, StatusExpiry>> = {
  save_ends: { kind: "save_ends" },
  end_of_round: { kind: "end_of_round" },
  until_removed: { kind: "until_removed" },
  scene: { kind: "scene" },
  movement: { kind: "movement" },
  this_turn: { kind: "this_turn" },
  target_next_turn_end: { kind: "turn", edge: "end", who: "target" },
  source_next_turn_end: { kind: "turn", edge: "end", who: "source" },
  target_next_turn_start: { kind: "turn", edge: "start", who: "target" },
  source_next_turn_start: { kind: "turn", edge: "start", who: "source" },
};

/**
 * `status add|remove --combatant <ref> --status <name> [--partner <ref>] [--source <ref>]
 * [--stat <axis>]` — apply/remove a status. The first positional after `status` selects the
 * sub-action. `--partner` stamps the applied instance's relationship pointer — how the
 * Bondmate / Type-3-nominee pairing gets set. The binding is one-directional per call, so a
 * mutual pair needs `status add --status Bondmate --partner <other>` run on EACH side.
 *
 * `--source` stamps the applied instance's `source` (the applying combatant, mirroring
 * `add_status`'s own auto-stamp). Set it when standing up a source-scoped third-party mark by
 * hand: a source-less instance has no one to route a third-party offer to.
 *
 * `--stat <axis>` (only meaningful with `--expiry save_ends`) stamps the HASE axis the
 * re-save rolls against (`decisions/0163` Decision 2 — a free string, mirroring
 * `ForceSaveAtom.stat`, e.g. `hull`/`agility`/`systems`/`engineering`). Every OTHER path that
 * mints a `save_ends` status derives its axis automatically from the forcing effect
 * (`interpretForceSaveRoll`'s stamping); this flag exists so a GM hand-minting one directly
 * from the CLI isn't stuck on the axis-less `+0` fallback (D5) when a real axis is known.
 * Omitted → a bare `save_ends` with no `stat`, same as before this flag existed.
 */
export const vStatus = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2];
  if (sub !== "add" && sub !== "remove") {
    return ctx.r.fail(`status: needs a sub-action "add" or "remove" (got "${sub ?? ""}")`, EXIT.usage);
  }
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: `status ${sub}` });
  if (ref === null) return EXIT.usage;
  const status = need({ r: ctx.r, parsed, key: "status", verb: `status ${sub}` });
  if (status === null) return EXIT.usage;
  // `--expiry` sets the applied status's duration descriptor; omitted, the reducer uses the
  // status's fixed RAW duration if it has one (Braced, Power Up) and `until_removed` otherwise. The flag is a flat string for CLI ergonomics, not the persisted shape —
  // {@link CLI_EXPIRY_ALIASES} translates it before it reaches the command.
  const expiryRaw = optionValue(parsed, "expiry");
  if (sub === "add" && expiryRaw !== undefined && !(expiryRaw in CLI_EXPIRY_ALIASES)) {
    return ctx.r.fail(`status add: --expiry must be one of ${Object.keys(CLI_EXPIRY_ALIASES).join(", ")} (got "${expiryRaw}")`, EXIT.usage);
  }
  const statRaw = sub === "add" ? optionValue(parsed, "stat") : undefined;
  if (statRaw !== undefined && expiryRaw !== "save_ends") {
    return ctx.r.fail(`status add: --stat only applies with --expiry save_ends (got --expiry ${expiryRaw ?? "(default)"})`, EXIT.usage);
  }
  const expiry =
    sub === "add" && expiryRaw !== undefined
      ? expiryRaw === "save_ends" && statRaw !== undefined
        ? ({ kind: "save_ends", stat: statRaw } as const)
        : CLI_EXPIRY_ALIASES[expiryRaw]
      : undefined;
  const partnerRef = sub === "add" ? optionValue(parsed, "partner") : undefined;
  const sourceRef = sub === "add" ? optionValue(parsed, "source") : undefined;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: `status ${sub}` });
      if (sub === "remove") return removeStatus(actorId, id, status);
      let partner: string | undefined;
      if (partnerRef !== undefined) {
        partner = requireCombatantId({ ctx, state, ref: partnerRef, verb: "status add", flag: "partner" });
      }
      let source: string | undefined;
      if (sourceRef !== undefined) {
        source = requireCombatantId({ ctx, state, ref: sourceRef, verb: "status add", flag: "source" });
      }
      return applyStatus({ actorId, combatantId: id, status, expiry, partner, source });
    },
    (res) => ctx.r.out(() => console.log(`status ${sub} "${status}" on ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `grant-move --combatant <ref> --cells <n>` — grant the acting unit extra movement
 * (`ad-hoc-gm-rulings` 2.3). GM-only, hard-rejected by the reducer when <ref> is not the acting
 * unit (the move budget only exists for the unit mid-turn — a structural invariant, not a
 * tactical one, so the GM grant does not bypass it).
 */
export const vGrantMove = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "grant-move" });
  if (ref === null) return EXIT.usage;
  const cellsRaw = need({ r: ctx.r, parsed, key: "cells", verb: "grant-move" });
  if (cellsRaw === null) return EXIT.usage;
  if (!/^\d+$/.test(cellsRaw) || Number(cellsRaw) <= 0) {
    return ctx.r.fail(`grant-move: --cells must be a positive whole number (got "${cellsRaw}")`, EXIT.usage);
  }
  const cells = Number(cellsRaw);
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "grant-move" });
      return grantMove(actorId, id, cells);
    },
    (res) => ctx.r.out(() => console.log(`granted ${cells} extra movement to ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `grant-action --combatant <ref>` — grant the acting unit one extra Quick action
 * (`ad-hoc-gm-rulings` 2.2). GM-only. Rejected by the referee when the named unit is not the one
 * currently taking a turn, rather than silently granting the action to whoever IS acting.
 */
export const vGrantAction = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "grant-action" });
  if (ref === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "grant-action" });
      return grantActionAllowance(actorId, id);
    },
    (res) => ctx.r.out(() => console.log(`granted an extra Quick action to ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `ruling --combatant <ref> --status <name> --reason <text> [--accuracy N] [--verb <raw-verb>]
 *  [--consume-on-attack] [--expiry <alias>] [--stack]` — mint an ad-hoc GM ruling.
 *
 * The flags ARE the `RulingSpec`, one per field. There is deliberately no expression flag: a
 * ruling is assembled from named atoms, and a facet the compiler cannot reach yet is rejected
 * loudly at the referee tier rather than accepted and silently ignored. `--reason` is required — a ruling with no stated reason is the verbal
 * ruling everyone forgets by round 3, which is the thing this feature replaces.
 */
export const vRuling = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "ruling" });
  if (ref === null) return EXIT.usage;
  const status = need({ r: ctx.r, parsed, key: "status", verb: "ruling" });
  if (status === null) return EXIT.usage;
  const reason = need({ r: ctx.r, parsed, key: "reason", verb: "ruling" });
  if (reason === null) return EXIT.usage;

  const accuracyRaw = optionValue(parsed, "accuracy");
  if (accuracyRaw !== undefined && !/^-?\d+$/.test(accuracyRaw)) {
    return ctx.r.fail(`ruling: --accuracy must be a whole number (got "${accuracyRaw}")`, EXIT.usage);
  }
  const accuracy = accuracyRaw === undefined ? undefined : Number(accuracyRaw);
  // `--verb` is the closed attack-verb space: a verb no attack presents as (`barrage`, a typo)
  // would mint a ruling that silently never applies.
  const verb = optionValue(parsed, "verb");
  if (verb !== undefined && !isAttackVerb(verb)) {
    return ctx.r.fail(`ruling: --verb must be one of ${ATTACK_VERBS.join(", ")} (got "${verb}")`, EXIT.usage);
  }
  const consumeOnAttack = parsed.flags.has("consume-on-attack") ? true : undefined;
  const stack = parsed.flags.has("stack");

  // `--damage-dice NdM` (e.g. `1d6`) and/or `--damage <n>` — the `extra_damage` atom's two halves
  // (`ad-hoc-gm-rulings` 2.1). Both optional, at least one required if either is given.
  const diceRaw = optionValue(parsed, "damage-dice");
  let dice: { count: number; sides: number } | undefined;
  if (diceRaw !== undefined) {
    const m = /^(\d+)[dD](\d+)$/.exec(diceRaw);
    if (!m) return ctx.r.fail(`ruling: --damage-dice must look like NdM (got "${diceRaw}")`, EXIT.usage);
    dice = { count: Number(m[1]), sides: Number(m[2]) };
  }
  const flatRaw = optionValue(parsed, "damage");
  if (flatRaw !== undefined && !/^\d+$/.test(flatRaw)) {
    return ctx.r.fail(`ruling: --damage must be a whole number (got "${flatRaw}")`, EXIT.usage);
  }
  const amount = flatRaw === undefined ? undefined : Number(flatRaw);
  const extraDamage = dice === undefined && amount === undefined ? undefined : { ...(dice ? { dice } : {}), ...(amount !== undefined ? { amount } : {}) };

  const expiryRaw = optionValue(parsed, "expiry");
  if (expiryRaw !== undefined && !(expiryRaw in CLI_EXPIRY_ALIASES)) {
    return ctx.r.fail(`ruling: --expiry must be one of ${Object.keys(CLI_EXPIRY_ALIASES).join(", ")} (got "${expiryRaw}")`, EXIT.usage);
  }
  const expiry = expiryRaw === undefined ? undefined : CLI_EXPIRY_ALIASES[expiryRaw];

  const ruling: RulingSpec = {
    reason,
    ...(accuracy !== undefined ? { accuracy } : {}),
    ...(extraDamage !== undefined ? { extraDamage } : {}),
    ...(verb !== undefined ? { verb } : {}),
    ...(consumeOnAttack !== undefined ? { consumeOnAttack } : {}),
  };

  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "ruling" });
      return grantRuling({ actorId, combatantId: id, status, ruling, expiry, stack });
    },
    (res) => ctx.r.out(() => console.log(`ruling "${status}" on ${ref} — ${reason}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

export const vSetName = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "set-name" });
  if (ref === null) return EXIT.usage;
  const name = need({ r: ctx.r, parsed, key: "name-to", verb: "set-name" });
  if (name === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "set-name" });
      return setCombatantName(actorId, id, name);
    },
    (res) => ctx.r.out(() => console.log(`renamed ${ref} → "${name}"`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `set-controller <combatant> --slot <id> | --gm [--side pc|npc]` — the GM-only
 * "reassign control" gesture. Exactly one of
 * `--slot <id>` (hand the combatant to that player slot) or `--gm` (hand it back to
 * the GM — `controllerSlotId: null`) is required; the two are mutually exclusive.
 * `--side pc|npc` is optional and, when given, flips the combatant's side in the
 * SAME command (never split — see {@link setController}/`SetControllerCommand`'s
 * doc comment for why: a control-only reassignment could otherwise leave a unit
 * controlled by a player but still activating in the hostile bucket).
 *
 * **CLI-only guard (`unit-control-assignment` 1.4):** `SetControllerCommand`'s own
 * docstring says both fields ride one command precisely to prevent "control with no
 * turn to use it" — but `allegiance` is *optional* on the command itself (load-bearing
 * for the lossless inverse, so the primitive stays untouched), which means omitting
 * `--side` at THIS tier can silently reproduce that exact incoherence: `--slot <id>`
 * on a combatant whose current side is still `"npc"` hands a player a unit that keeps
 * activating in the hostile bucket. Handing to `--slot` while the current side reads
 * `"npc"` and no `--side` was given is therefore a usage error here, naming the fix
 * (`--side pc` to make it a player ally, `--side npc` to knowingly keep it hostile).
 * `--gm` needs no such guard — handing a unit back to the GM is never incoherent
 * regardless of its side. The check reads the LIVE current side via a plain read
 * (mirrors `autoplay`'s "resolve against live state first" precedent) before the
 * mutating command is even built, so a rejected call never reaches the wire.
 *
 * **Shared control:** `--add-controller <slot>` /
 * `--remove-controller <slot>` (both repeatable) and `--clear-controllers` manage the
 * co-driver list. The *command* carries a whole replacement list — add/remove is a
 * read-modify-write resolved here against the same pre-flight read the `--side` guard
 * uses, which is why the ergonomics live at this tier and the primitive stays a simple
 * replace. The lost-update window under a concurrent second writer is real and deliberately
 * not engineered around — this is one GM at one table.
 *
 * **The second CLI-only guard:** omitting the co-list means the co-drivers
 * SURVIVE a reassignment of the owner of record. That is the correct primitive — omitted
 * means omitted, exactly as `allegiance` behaves — but it is not necessarily what a GM
 * expects when handing a unit to someone else, and silently keeping a departed crew on a
 * reassigned unit is the kind of thing discovered mid-fight. So reassigning the owner of a
 * unit that HAS co-controllers is a usage error unless the GM says which they mean:
 * `--keep-controllers` (they stay) or `--clear-controllers` (they go, in the same
 * command). An explicit `--add-controller`/`--remove-controller` counts as saying it —
 * the hazard is silence, not the reassignment.
 */
export const vSetController = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
  if (ref === undefined) {
    return ctx.r.fail("set-controller needs <combatant> (or --combatant <ref>)", EXIT.usage);
  }
  const slot = optionValue(parsed, "slot");
  const gmFlag = hasFlag(parsed, "gm");
  if ((slot !== undefined) === gmFlag) {
    return ctx.r.fail(
      `set-controller: needs exactly one of --slot <id> or --gm (got slot=${slot !== undefined}, gm=${gmFlag})`,
      EXIT.usage,
    );
  }
  const sideRaw = optionValue(parsed, "side");
  let allegiance: Side | undefined;
  if (sideRaw !== undefined) {
    if (sideRaw !== "pc" && sideRaw !== "npc") {
      return ctx.r.fail(`set-controller: --side must be one of pc|npc (got "${sideRaw}")`, EXIT.usage);
    }
    allegiance = sideRaw;
  }
  const controllerSlotId: string | null = gmFlag ? null : (slot as string);

  const addCo = optionValues(parsed, "add-controller");
  const removeCo = optionValues(parsed, "remove-controller");
  const clearCo = hasFlag(parsed, "clear-controllers");
  const keepCo = hasFlag(parsed, "keep-controllers");
  if (clearCo && keepCo) {
    return ctx.r.fail("set-controller: --clear-controllers and --keep-controllers contradict each other", EXIT.usage);
  }
  if (clearCo && addCo.length > 0) {
    return ctx.r.fail("set-controller: --clear-controllers and --add-controller contradict each other", EXIT.usage);
  }

  // One pre-flight read serves all three guards below plus the add/remove
  // read-modify-write — the command itself carries a whole replacement list, so resolving
  // add/remove against live state has to happen somewhere, and this is the read that was
  // already here for the `--side` guard.
  const preflight = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });
  const preId = resolveCombatantId({ ctx, state: preflight.state, ref, verb: "set-controller" });
  if (preId === null) return EXIT.failed;
  const current = preflight.state.combatants[preId];

  if (!gmFlag && allegiance === undefined && current !== undefined && sideOf(current) === "npc") {
    return ctx.r.fail(
      `set-controller: ${ref} is currently allegiance "npc" — handing it to --slot ${slot} with no --side would leave it controlled by a player but still activating in the hostile bucket. Pass --side pc to make it that player's ally, or --side npc to knowingly keep it hostile.`,
      EXIT.usage,
    );
  }

  const currentCo = current?.coControllerSlotIds ?? [];
  let coControllerSlotIds: string[] | undefined;
  if (clearCo) {
    coControllerSlotIds = [];
  } else if (addCo.length > 0 || removeCo.length > 0) {
    // Read-modify-write. The reducer still dedupes and drops the owner of record, so this
    // doesn't have to be careful about either. The concurrent-RMW lost-update window is real
    // and deliberately not engineered around — this is one GM at one table.
    coControllerSlotIds = [...currentCo.filter((s) => !removeCo.includes(s)), ...addCo];
  }

  // No implicit anything. Omitting the co-list means the co-drivers SURVIVE a
  // reassignment of the owner, which is the correct primitive but is not what a GM
  // necessarily expects when handing a unit to someone else. So say which you mean. An
  // explicit co-list operation counts as saying it — the hazard being guarded is silence,
  // not the reassignment itself.
  const ownerChanging = (current?.controllerSlotId ?? null) !== controllerSlotId;
  if (ownerChanging && currentCo.length > 0 && coControllerSlotIds === undefined && !keepCo) {
    return ctx.r.fail(
      `set-controller: ${ref} has ${currentCo.length} co-controller(s) [${currentCo.join(", ")}] and you are reassigning its owner of record. They do NOT come off automatically. Pass --keep-controllers to leave them driving it, or --clear-controllers to drop them in the same command.`,
      EXIT.usage,
    );
  }

  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "set-controller" });
      return setController({ actorId, combatantId: id, controllerSlotId, allegiance, coControllerSlotIds });
    },
    (res) => ctx.r.out(
      () => {
        const co = res.state.combatants[preId]?.coControllerSlotIds ?? [];
        const coNote = co.length > 0 ? ` +co[${co.join(", ")}]` : "";
        console.log(`set-controller ${ref} → ${controllerSlotId ?? "GM"}${allegiance !== undefined ? ` (${allegiance})` : ""}${coNote}\n${renderEncounter(res.state)}`);
      },
      {
        ok: true,
        state: res.state,
        undoState: res.undoState,
      },
    ),
  );
};

/**
 * The two grant verbs' shared body — `grant`/`revoke` differ only in which direction
 * each list moves, so they are one factory rather than two near-identical handlers.
 *
 * `grant <combatant> --slot <id> [--control-only | --view-only]`
 * `revoke <combatant> --slot <id> [--control-only | --view-only]`
 *
 * **These are the ARBITRARY-CONTROL-GRANT verbs (`decisions/0179`, `unit-control-
 * assignment` G-D6), and they are deliberately NOT `set-controller`.** `set-controller`
 * re-homes a unit: it writes the OWNER of record (and optionally the side), which moves
 * turn order, attribution, party size and deploy inheritance with it. `grant`/`revoke`
 * write only the two additive lists — the co-driver list (CTRL) and the visibility-grant
 * list (EYES) — and pass `controllerSlotId` through **verbatim** from the pre-flight
 * read. Nothing about allegiance, side, activation phase, token colour or ownership
 * moves. That is exactly what the developer's 2026-09-19 ruling asked for: "a control
 * grant changes who may drive a unit and nothing else."
 *
 * Because the owner is never written, **neither of `set-controller`'s two CLI-only
 * guards applies here**: the `--side` guard fires only when a unit is handed to a
 * `--slot` (it cannot fire on a pass-through), and the C1.4 "your co-drivers do not come
 * off automatically" guard fires only when the owner changes. Granting a hostile NPC to a
 * player is the *intended* gesture, not an incoherence to warn about — it leaves the unit
 * hostile and activating in the NPC bucket on purpose.
 *
 * **CTRL and EYES are separate axes** (`decisions/0179` point 6: visibility is NOT
 * derived from control). The default is both — "nine times out of ten they go together"
 * — and each `-only` flag narrows it to one. The consequence worth knowing at the table
 * is recorded in 0179 and G-D4: a CTRL grant with no EYES can activate and end a turn but
 * cannot fire, because you cannot aim a weapon on a sheet you cannot see.
 *
 * Like `set-controller`'s add/remove ergonomics, this is a read-modify-write over the
 * same pre-flight read (the command carries whole replacement lists), so the same
 * lost-update window under a concurrent second writer exists and is the same deliberate
 * non-problem: one GM at one table.
 */
function makeGrantVerb(mode: "grant" | "revoke") {
  return async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
    const ref = parsed.positionals[2] ?? optionValue(parsed, "combatant");
    if (ref === undefined) {
      return ctx.r.fail(`${mode} needs <combatant> (or --combatant <ref>)`, EXIT.usage);
    }
    const slot = optionValue(parsed, "slot");
    if (slot === undefined) {
      return ctx.r.fail(`${mode}: needs --slot <id> — the player slot the grant is for`, EXIT.usage);
    }
    const controlOnly = hasFlag(parsed, "control-only");
    const viewOnly = hasFlag(parsed, "view-only");
    if (controlOnly && viewOnly) {
      return ctx.r.fail(
        `${mode}: --control-only and --view-only contradict each other — omit both to ${mode} CTRL and EYES together (the default)`,
        EXIT.usage,
      );
    }
    // Default = both axes. Each `-only` flag narrows to one; a narrowed axis is left
    // `undefined` on the command, which is the primitive's "leave this list alone".
    const touchCtrl = !viewOnly;
    const touchEyes = !controlOnly;

    // One pre-flight read serves the read-modify-write AND the verbatim owner pass-through.
    // Same shape as `vSetController`'s: a plain `build: null` round trip before anything
    // mutating is built (`vAutoplay`'s "resolve against live state first" precedent).
    const preflight = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });
    const preId = resolveCombatantId({ ctx, state: preflight.state, ref, verb: mode });
    if (preId === null) return EXIT.failed;
    const current = preflight.state.combatants[preId];

    const currentCtrl = current?.coControllerSlotIds ?? [];
    const currentEyes = current?.visibilityGrantSlotIds ?? [];
    const next = (list: readonly string[]): string[] =>
      mode === "grant" ? [...list, slot] : list.filter((s) => s !== slot);
    // The reducer dedupes both lists (and drops the owner of record from the CTRL list
    // only — `decisions/0179`'s deliberate asymmetry), so neither needs care here.
    const coControllerSlotIds = touchCtrl ? next(currentCtrl) : undefined;
    const visibilityGrantSlotIds = touchEyes ? next(currentEyes) : undefined;
    // VERBATIM. The owner of record is read, not decided: `controllerSlotId` is a required
    // field on `SetControllerCommand`, so a grant-only command still has to carry one, and
    // carrying anything but the current value would make this a re-home in disguise.
    const controllerSlotId: string | null = current?.controllerSlotId ?? null;

    const axes = touchCtrl && touchEyes ? "CTRL+EYES" : touchCtrl ? "CTRL" : "EYES";
    return drive(
      ctx,
      (actorId, state) => {
        const id = requireCombatantId({ ctx, state, ref, verb: mode });
        return setController({ actorId, combatantId: id, controllerSlotId, coControllerSlotIds, visibilityGrantSlotIds });
      },
      (res) => ctx.r.out(
        () => console.log(`${mode} ${axes} ${mode === "grant" ? "→" : "←"} ${slot} on ${ref}\n${renderEncounter(res.state)}`),
        { ok: true, state: res.state, undoState: res.undoState },
      ),
    );
  };
}

/** `grant <combatant> --slot <id> [--control-only | --view-only]` — see {@link makeGrantVerb}. */
export const vGrant = makeGrantVerb("grant");

/** `revoke <combatant> --slot <id> [--control-only | --view-only]` — see {@link makeGrantVerb}. */
export const vRevoke = makeGrantVerb("revoke");

/**
 * `disclosure --combatant <ref> --level class|loadout|full` — the GM manual disclosure
 * control: GM-only, sets a combatant's manual reveal level. **Nothing reads it yet** — no
 * projection masks on it — so today this only exercises the reducer/permissions/undo
 * round-trip.
 */
export const vDisclosure = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "disclosure" });
  if (ref === null) return EXIT.usage;
  const level = needEnum({ r: ctx.r, parsed, key: "level", verb: "disclosure", allowed: ["class", "loadout", "full"] as const });
  if (level === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "disclosure" });
      return setDisclosure(actorId, id, level);
    },
    (res) => ctx.r.out(() => console.log(`disclosure: ${ref} → ${level}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `token-image --combatant <ref> (--image <url> | --file <path> | --clear)` — set or clear the
 * GM-set board token image (`set_token_image`, GM-only, `projects/token-art.md` Phase 3).
 * `--file` uploads the image to the world's upload service first (the same
 * `POST /api/uploads/token-images/<id>` the unit inspector uses), then writes the returned URL.
 */
export const vTokenImage = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "token-image" });
  if (ref === null) return EXIT.usage;
  const url = optionValue(parsed, "image");
  const file = optionValue(parsed, "file");
  const clear = hasFlag(parsed, "clear");
  if ([url !== undefined, file !== undefined, clear].filter(Boolean).length !== 1) {
    return ctx.r.fail("token-image: needs exactly one of --image <url>, --file <path> or --clear", EXIT.usage);
  }
  let image = url;
  if (file !== undefined) {
    const preflight = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });
    const id = resolveCombatantId({ ctx, state: preflight.state, ref, verb: "token-image" });
    if (id === null) return EXIT.failed;
    const uploaded = await uploadImageFile({
      serverUrl: ctx.url,
      category: TOKEN_IMAGES_CATEGORY,
      id: tokenImageUploadId(ctx.encounterId, id, newTokenImageVersion()),
      path: file,
    });
    if (!uploaded.ok) return ctx.r.fail(`token-image: ${uploaded.error}`, EXIT.failed);
    image = uploaded.value;
  }
  return drive(
    ctx,
    (actorId, state) => setTokenImage(actorId, requireCombatantId({ ctx, state, ref, verb: "token-image" }), image),
    (res) => ctx.r.out(() => console.log(`token-image: ${ref} → ${image ?? "cleared"}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `hp-disclosure --show|--hide` — the per-encounter live-HP policy toggle
 * — GM-only, whether a fully-disclosed hostile's current HP streams live to players.
 * Encounter-level, so it takes no `--combatant`. **Nothing reads it yet.**
 */
export const vHpDisclosure = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const showFlag = hasFlag(parsed, "show");
  const hideFlag = hasFlag(parsed, "hide");
  if (showFlag === hideFlag) {
    return ctx.r.fail(`hp-disclosure: needs exactly one of --show or --hide (got show=${showFlag}, hide=${hideFlag})`, EXIT.usage);
  }
  const showEnemyHp = showFlag;
  return drive(
    ctx,
    (actorId) => setHpDisclosure(actorId, showEnemyHp),
    (res) => ctx.r.out(() => console.log(`hp-disclosure: ${showEnemyHp ? "shown" : "hidden"}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `resource <set|delta> --combatant <ref> --key <k> (--value <n> | --delta <n>)`
 * — drive a grounded **resource** step directly through the authority. Unlike `attack` (an
 * intent), this submits an `apply_resolved` command carrying a single
 * `resource_set`/`resource_delta` step — the thinnest path that round-trips the primitive
 * through the real ws → reducer → broadcast → undo flow. `set` reads the live prior value off
 * the welcome snapshot so the step's inverse restores it exactly.
 */
export const vResource = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2];
  if (sub !== "set" && sub !== "delta") {
    return ctx.r.fail(`resource: needs a sub-action "set" or "delta" (got "${sub ?? ""}")`, EXIT.usage);
  }
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: `resource ${sub}` });
  if (ref === null) return EXIT.usage;
  const key = need({ r: ctx.r, parsed, key: "key", verb: `resource ${sub}` });
  if (key === null) return EXIT.usage;
  const amount = needInt({ r: ctx.r, parsed, key: sub === "set" ? "value" : "delta", verb: `resource ${sub}` });
  if (amount === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: `resource ${sub}` });
      if (sub === "set") {
        const prev = state.combatants[id]?.current.resources?.[key] ?? 0;
        return resourceSet({ actorId, combatantId: id, key, val: amount, prev });
      }
      return resourceDelta({ actorId, combatantId: id, key, delta: amount });
    },
    (res) => ctx.r.out(() => console.log(`resource ${sub} ${key} on ${ref}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `overshield <ref> --value <n>` — the GM/CLI **Overshield grant** (RAW Core p.105).
 *
 * Unlike the raw `resource set` (an absolute write), this drives the rules-layer keep-highest
 * helper `grantOvershieldStep`: the submitted `resource_set overshield` carries
 * `max(current, value)` computed at emit time, so a lower grant does NOT stack down an
 * existing shield — "The user only retains the highest value of OVERSHIELD applied — it does
 * not stack". A no-stack grant (keep-highest kept the existing value) still submits an
 * idempotent same-value set, so the attempt logs and broadcasts through the same
 * authoritative channel rather than vanishing.
 */
export const vOvershield = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2];
  if (!ref) return ctx.r.fail("overshield needs <combatant> --value <n>", EXIT.usage);
  const value = needInt({ r: ctx.r, parsed, key: "value", verb: "overshield" });
  if (value === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId, state) => {
      const id = requireCombatantId({ ctx, state, ref, verb: "overshield" });
      const combatant = state.combatants[id]!;
      const prev = combatant.current.resources?.[OVERSHIELD_RESOURCE] ?? 0;
      const step =
        grantOvershieldStep({ combatant, value }) ??
        // Keep-highest kept the existing value (the RAW no-stack case) — an idempotent set.
        ({ op: "resource_set", target: id, key: OVERSHIELD_RESOURCE, val: prev, prev } as const);
      return { type: "apply_resolved", actorId, kind: "resource", steps: [step] };
    },
    (res) => {
      const c = findCombatant(res.state, ref);
      const after = c?.current.resources?.[OVERSHIELD_RESOURCE] ?? 0;
      ctx.r.out(() => console.log(`overshield ${ref}: granted ${value}, keep-highest → ${after}\n${renderEncounter(res.state)}`), {
        ok: true,
        combatant: ref,
        granted: value,
        overshield: after,
        state: res.state,
        undoState: res.undoState,
      });
    },
  );
};

/**
 * `damage <combatant> --amount <n> --type kinetic|energy|explosive|burn|heat [--ap] [--choice p=o ...]`
 * — **GM-adjudicated damage, through the engine's real damage path.**
 *
 * The principled alternative to reaching for `set-hp` when the GM has adjudicated damage at the
 * table. `set-hp` writes a number and skips every rule that makes damage mean something; this
 * sends a **`request_gm_damage` intent** and the authority runs the same path an attack runs —
 * armor (unless `--ap`, and always off for burn/heat), Resistance, the Overshield drain, the Burn
 * mark, the Heat→Overheating cascade, the Structure cascade, and **destruction as a consequence**
 * rather than as a separate verb. `--amount` is PRE-mitigation, exactly like a weapon's rolled
 * damage. GM-only; there is no attacker.
 *
 * **A lethal hit on a multi-Structure target can raise a System Trauma prompt** ("which mount or
 * system is destroyed"), because this path threads `interactive: true` rather than silently
 * auto-picking. Answer it with `--choice <promptId>=<optionId>` and re-run, the same round-trip
 * `attack`/`activate` use. Like every other prompting verb, an UNANSWERED prompt reports
 * `{ok:false, needsDecision}` on stdout and exits `EXIT.needsDecision` (4) having applied
 * nothing, so a script under `set -euo pipefail` stops at the halt rather than sailing past it.
 */
export const vGmDamage = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = parsed.positionals[2];
  if (!ref) {
    return ctx.r.fail("damage needs <combatant> (the unit taking the damage)", EXIT.usage);
  }
  // `needInt`/`needEnum` report their own usage error and return null — the `EXIT.usage` code is
  // already returned by their internal `r.fail`, so these just propagate it.
  const amount = needInt({ r: ctx.r, parsed, key: "amount", verb: "damage" });
  if (amount === null) return EXIT.usage;
  if (amount < 0) return ctx.r.fail(`damage: --amount must not be negative (got ${amount})`, EXIT.usage);
  const dtype = needEnum({ r: ctx.r, parsed, key: "type", verb: "damage", allowed: GM_DAMAGE_TYPES });
  if (dtype === null) return EXIT.usage;
  const ap = hasFlag(parsed, "ap");
  const choices = parseChoices(parsed);

  return drive(
    ctx,
    (_actorId, state) => {
      const target = findCombatant(state, ref);
      if (!target) throw new EncounterSessionError(`damage: no combatant matching "${ref}"`);
      return { type: "intent", intent: requestGmDamage({ target: target.id, amount, damageType: dtype, ap, ...(choices ? { choices } : {}) }) };
    },
    (res) => {
      if (res.prompt) {
        const opts = res.prompt.options.map((o) => `${o.id} (${o.label})`).join(", ");
        ctx.r.out(
          () => console.log(`damage ${ref}: needs a choice "${res.prompt!.promptId}" — re-run with --choice ${res.prompt!.promptId}=<option>\n  options: ${opts}`),
          { ok: false, needsDecision: res.prompt },
        );
        return;
      }
      ctx.r.out(
        () => {
          // The shared narrator, like the other five CLI sites (`narration-ledger-retirement` 4.1):
          // `GM deals 5 kinetic to Grunt.` over the DAMAGE/ARMOR/RESULT rows and whatever the
          // cascade recorded. An adjudication that routed nothing (armor ate it all) commits no
          // resolution, so there is nothing to narrate.
          if (res.resolutionSteps.length === 0) console.log(`damage ${ref}: ${amount} ${dtype}${ap ? " (AP)" : ""} → no effect`);
          else {
            const narrated = narrateAttackOutcome(res.resolutionSteps, res.about, (id) => res.state.combatants[id]?.name ?? id);
            for (const line of narrationLines({ narrated, warnings: res.warnings })) console.log(line);
          }
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          target: ref,
          amount,
          damageType: dtype,
          ap,
          events: res.events,
          resolutionSteps: res.resolutionSteps,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};
