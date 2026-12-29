import type { CombatantId } from "@lancer-vtt/domain";
import type { MineDamageType } from "@lancer-vtt/shared";
import { optionValue, type ParsedArgs } from "./args";
import { requestDeployDrone, requestDeployMine, requestDetectMine, requestDetonateMine, requestDisarmMine } from "./encounter-commands";
import { EncounterSessionError } from "./encounter-session";
import { findCombatant, renderEncounter } from "./encounter-view";
import { EXIT } from "./report";
import { need } from "./argHelpers";
import { type EncCtx, cellArg, drive } from "./encounter-verb-context";

/**
 * `deploy-drone <actor> --to <cell> [--name <name>] [--combatant-id <id>]` — the owner's
 * economy-gated **Quick action** (Core Book p.105). Sends a **`request_deploy_drone` intent**: the
 * authority hard-rejects (before any spawn) on budget → placement (adjacent free cell), then mints
 * a fresh SIZE-½ drone controlled by the SAME slot that controls `<actor>` and splices it in as a
 * step of the same atomic batch as the Quick-action spend. `--combatant-id` defaults to a fresh
 * UUID (mirrors `add`'s own convention). The CLI never resolves locally — it sends the intent and
 * reports the authoritative outcome.
 */
export const vDeployDrone = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("deploy-drone needs <actor> (the mech/pilot spending its Quick action)", EXIT.usage);
  }
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "deploy-drone" });
  if (toRaw === null) return EXIT.usage;
  const name = optionValue(parsed, "name") ?? "Drone";
  const combatantId = optionValue(parsed, "combatant-id") ?? crypto.randomUUID();
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`deploy-drone: no actor matching "${actorRef}"`);
      const at = cellArg(state, toRaw, "deploy-drone --to");
      return { type: "intent", intent: requestDeployDrone(actor.id, { mintedId: combatantId, name, at }) };
    },
    (res) => {
      const spawned = res.state.combatants[combatantId] !== undefined;
      ctx.r.out(
        () => {
          console.log(`deploy-drone ${actorRef}: ${spawned ? `drone ${combatantId} (${name}) on the board` : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          combatantId: spawned ? combatantId : undefined,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `deploy-mine <actor> --to <cell> (--gear <pilot-gear-id> | --radius <n> --damage <n>
 * [--damage-type kinetic|energy|explosive] [--save-axis <label> --save-dc <n>]) [--name <name>]
 * [--combatant-id <id>]` — the owner's economy-gated **Quick action** (Core Book p.106, `--gear`
 * added). Sends a **`request_deploy_mine` intent**: the authority hard-rejects on budget →
 * placement (adjacent free cell, ALSO not adjacent to another mine), then mints a fresh hidden
 * (`concealed: true`) mine — `mineProfile.deployedBy` and `controllerSlotId` both stamped
 * server-side from `<actor>`, never client-supplied — and splices it in alongside the Quick-action
 * spend. `--gear <pilot-gear-id>` (e.g. `pg_thermite_charge`) sends the item's compendium id as
 * `gearId`; the authority DERIVES the detonation payload from that item's own `deployables[0]` data
 * — `--radius`/`--damage`/`--damage-type`/`--save-axis`/`--save-dc` are rejected alongside it (a
 * genuinely ambiguous double-source, not a silent-ignore). Without `--gear`, the flag vocabulary
 * mirrors `add --mine`'s authored-payload shape (the generic GM/testing deploy).
 */
export const vDeployMine = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("deploy-mine needs <actor> (the mech/pilot spending its Quick action)", EXIT.usage);
  }
  const toRaw = need({ r: ctx.r, parsed, key: "to", verb: "deploy-mine" });
  if (toRaw === null) return EXIT.usage;
  const name = optionValue(parsed, "name") ?? "Mine";
  const combatantId = optionValue(parsed, "combatant-id") ?? crypto.randomUUID();
  const gearId = optionValue(parsed, "gear");
  const radiusRaw = optionValue(parsed, "radius");
  const damageRaw = optionValue(parsed, "damage");
  const damageTypeRaw = optionValue(parsed, "damage-type");
  const saveAxis = optionValue(parsed, "save-axis");
  const saveDcRaw = optionValue(parsed, "save-dc");
  if (gearId !== undefined) {
    if (radiusRaw !== undefined || damageRaw !== undefined || damageTypeRaw !== undefined || saveAxis !== undefined || saveDcRaw !== undefined) {
      return ctx.r.fail("deploy-mine: --gear derives the detonation payload from the item — --radius/--damage/--damage-type/--save-axis/--save-dc are not allowed alongside it", EXIT.usage);
    }
    return drive(
      ctx,
      (_actorId, state) => {
        const actor = findCombatant(state, actorRef);
        if (!actor) throw new EncounterSessionError(`deploy-mine: no actor matching "${actorRef}"`);
        const at = cellArg(state, toRaw, "deploy-mine --to");
        return { type: "intent", intent: requestDeployMine(actor.id, { mintedId: combatantId, name, at, gearId }) };
      },
      (res) => {
        const spawned = res.state.combatants[combatantId] !== undefined;
        ctx.r.out(
          () => {
            console.log(`deploy-mine ${actorRef}: ${spawned ? `mine ${combatantId} (${name}) planted, hidden` : "no change"}`);
            console.log(renderEncounter(res.state));
          },
          {
            ok: true,
            actor: actorRef,
            combatantId: spawned ? combatantId : undefined,
            events: res.events,
            state: res.state,
            undoState: res.undoState,
          },
        );
      },
    );
  }
  const burstRadius = radiusRaw === undefined ? NaN : Number(radiusRaw);
  if (!Number.isFinite(burstRadius) || burstRadius <= 0) {
    return ctx.r.fail(`deploy-mine: --radius must be a positive number (got "${radiusRaw}")`, EXIT.usage);
  }
  const damage = damageRaw === undefined ? NaN : Number(damageRaw);
  if (!Number.isFinite(damage) || damage < 0) {
    return ctx.r.fail(`deploy-mine: --damage must be a non-negative number (got "${damageRaw}")`, EXIT.usage);
  }
  const damageType = (damageTypeRaw ?? "kinetic") as MineDamageType;
  if (saveAxis !== undefined && saveDcRaw === undefined) {
    return ctx.r.fail(`deploy-mine: --save-axis "${saveAxis}" requires --save-dc`, EXIT.usage);
  }
  const saveDc = saveDcRaw === undefined ? undefined : Number(saveDcRaw);
  if (saveDc !== undefined && !Number.isFinite(saveDc)) {
    return ctx.r.fail(`deploy-mine: --save-dc must be a number (got "${saveDcRaw}")`, EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`deploy-mine: no actor matching "${actorRef}"`);
      const at = cellArg(state, toRaw, "deploy-mine --to");
      return {
        type: "intent",
        intent: requestDeployMine(actor.id, {
          mintedId: combatantId,
          name,
          at,
          burstRadius,
          damage,
          damageType,
          ...(saveAxis !== undefined ? { saveAxis } : {}),
          ...(saveDc !== undefined ? { saveDc } : {}),
        }),
      };
    },
    (res) => {
      const spawned = res.state.combatants[combatantId] !== undefined;
      ctx.r.out(
        () => {
          console.log(`deploy-mine ${actorRef}: ${spawned ? `mine ${combatantId} (${name}) planted, hidden` : "no change"}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          combatantId: spawned ? combatantId : undefined,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `detect-mine <actor>` — the searcher's **Quick action** (Core Book p.106). Sends a
 * **`request_detect_mine` intent**: an AREA-shaped SYSTEMS-vs-DC sweep within `<actor>`'s own
 * Sensors, carrying NO mine id — the authority resolves against full authoritative state and
 * reveals whatever concealed mine qualifies on a pass. The CLI never resolves locally; it reports
 * the authoritative `save` roll + any `concealed_set` reveals off the recorded steps.
 */
export const vDetectMine = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  if (!actorRef) {
    return ctx.r.fail("detect-mine needs <actor> (the searcher spending its Quick action)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`detect-mine: no actor matching "${actorRef}"`);
      return { type: "intent", intent: requestDetectMine(actor.id) };
    },
    (res) => {
      const save = res.resolutionSteps.find((s) => s.op === "save");
      const passed = save !== undefined && save.op === "save" && save.result === "pass";
      const revealedIds: string[] = [];
      for (const s of res.resolutionSteps) {
        if (s.op === "concealed_set" && s.concealed === false) revealedIds.push(s.target);
      }
      ctx.r.out(
        () => {
          const verdict = !passed
            ? "SYSTEMS check failed — detects nothing"
            : revealedIds.length > 0
              ? `SYSTEMS check passed — revealed ${revealedIds.join(", ")}`
              : "SYSTEMS check passed — nothing within Sensors";
          console.log(`detect-mine ${actorRef}: ${verdict}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          passed,
          revealed: revealedIds,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `disarm-mine <actor> <mine>` — the disarmer's **Quick action** (Core Book p.106). Sends a
 * **`request_disarm_mine` intent**: a SYSTEMS-vs-DC check against the adjacent `<mine>`. A pass
 * removes it cleanly; a **fail detonates it** (the IDENTICAL Phase-2 burst, centered on the mine,
 * catching the disarmer if in range). Either way the mine is spent — gone from the board. The CLI
 * never resolves locally; it reports the authoritative roll + outcome off the recorded steps.
 */
export const vDisarmMine = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  const targetRef = parsed.positionals[3];
  if (!actorRef || !targetRef) {
    return ctx.r.fail("disarm-mine needs <actor> <mine> (the disarmer and the adjacent mine)", EXIT.usage);
  }
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`disarm-mine: no actor matching "${actorRef}"`);
      const target = findCombatant(state, targetRef);
      if (!target) throw new EncounterSessionError(`disarm-mine: no mine matching "${targetRef}"`);
      return { type: "intent", intent: requestDisarmMine(actor.id, target.id) };
    },
    (res) => {
      const save = res.resolutionSteps.find((s) => s.op === "save");
      const passed = save !== undefined && save.op === "save" && save.result === "pass";
      const detonated = res.resolutionSteps.some((s) => s.op === "damage" || (s.op === "destroy" && s.destroyed));
      ctx.r.out(
        () => {
          const verdict = passed ? "disarmed" : `DETONATES${detonated ? " — casualties" : ""}`;
          console.log(`disarm-mine ${actorRef} → ${targetRef}: SYSTEMS check ${passed ? "passed" : "failed"} — ${verdict}`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          target: targetRef,
          passed,
          detonated: !passed,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};

/**
 * `detonate-mine <actor> <mine>` — the deployer's own remote-detonation **Quick action** (MINE
 * tag, Core Book p.106: "This charge must be remotely detonated as a quick action"). Sends a
 * **`request_detonate_mine` intent** — no
 * adjacency/range requirement (RAW: "remotely"). The authority verifies `<mine>` is a LIVE mine
 * that `<actor>` itself deployed (`mineProfile.deployedBy === actor`, server-verified — only the
 * deployer may detonate; a non-deployer's attempt is rejected with the server's own reason), then
 * fires the SAME `resolveMineDetonation` burst the proximity-trigger sweep uses and spends the mine
 * unconditionally (`remove_combatant`). The CLI never resolves locally; it reports the
 * authoritative reveal/damage/save steps off the recorded resolution.
 */
export const vDetonateMine = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const actorRef = parsed.positionals[2];
  const targetRef = parsed.positionals[3];
  if (!actorRef || !targetRef) {
    return ctx.r.fail("detonate-mine needs <actor> <mine> (the deployer and its own placed mine)", EXIT.usage);
  }
  let targetId: CombatantId | undefined;
  return drive(
    ctx,
    (_actorId, state) => {
      const actor = findCombatant(state, actorRef);
      if (!actor) throw new EncounterSessionError(`detonate-mine: no actor matching "${actorRef}"`);
      const target = findCombatant(state, targetRef);
      if (!target) throw new EncounterSessionError(`detonate-mine: no mine matching "${targetRef}"`);
      targetId = target.id;
      return { type: "intent", intent: requestDetonateMine(actor.id, target.id) };
    },
    (res) => {
      // `hp_delta` steps are the positive witness of an actual burst landing on a target
      // (each carries the hit `target` + signed `delta`) — a `save` step alone only proves a
      // roll happened, not that damage was applied.
      const hits = res.resolutionSteps.filter((s) => s.op === "hp_delta").map((s) => (s as { target: string; delta: number }));
      // The mine is unconditionally spent (`remove_combatant`) on a resolved detonation — its
      // combatant id must be gone from the resulting state. This is the positive witness that
      // the detonation actually applied, not merely that the wire round-trip returned `ok`.
      const mineRemoved = targetId !== undefined && res.state.combatants[targetId] === undefined;
      ctx.r.out(
        () => {
          console.log(`detonate-mine ${actorRef} → ${targetRef}: DETONATES — ${hits.length} hit(s), mine ${mineRemoved ? "gone" : "STILL PRESENT"}`);
          for (const h of hits) console.log(`  ${h.target}: ${h.delta} HP`);
          console.log(renderEncounter(res.state));
        },
        {
          ok: true,
          actor: actorRef,
          target: targetRef,
          hits,
          mineRemoved,
          events: res.events,
          state: res.state,
          undoState: res.undoState,
        },
      );
    },
  );
};
