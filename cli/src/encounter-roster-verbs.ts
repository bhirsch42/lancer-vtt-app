import { NPC_FEATURE_GM_RULED, applyNpcStatBonuses, composeNpcFeatures, freezeWeaponProfile, isGmRuledNpcFeature, resolveNpcStats, planCommit, resolveOriginFeatures, spawnDrone, spawnMech, spawnMine, spawnAsset, spawnNpc, spawnObject, spawnPilot, type AssetAxis, type CommitPayload, type NpcTemplateBlock, type NpcTier, type RawWeapon, type SpawnResult } from "@lancer-vtt/rules";
import { squareCell, type Combatant, type CombatantBase, type DamageType, type NpcWear, type ObjectProfile, type Side, type WeaponProfile } from "@lancer-vtt/domain";
import { hasFlag, optionValue, optionValues, type ParsedArgs } from "./args";
import { addCombatant, editCombatantBase, endCombat, removeCombatant, reopenCombat } from "./encounter-commands";
import { equipWeapon } from "./roster-commands";
import { loadWorldPacks, resolvePacksDir, buildCompendium } from "./roster";
import { EncounterSessionError, runEncounterOnce } from "./encounter-session";
import { combatantSummary, findCombatant, renderEncounter } from "./encounter-view";
import { findPilot } from "./roster-view";
import { EXIT } from "./report";
import { need, needInt } from "./argHelpers";
import { findNpcClass, findNpcTemplate, resolveOptionalFeatureRef, computeNpcDeployAdvisories } from "./encounter-npc-info";
import { type EncCtx, cellArg, drive, connectRoster, fetchWorldOverlay } from "./encounter-verb-context";

/**
 * `add --object`'s profile flags → the `ObjectProfile` it spawns with, or the usage error for a bad
 * `--cover`. The flags mirror `terrain set`'s vocabulary on purpose (same seam, same names).
 */
export function objectProfileFromArgs(parsed: ParsedArgs): ObjectProfile | { error: string } {
  const objectProfile: ObjectProfile = {};
  if (hasFlag(parsed, "blocks-movement")) objectProfile.blocksMovement = true;
  if (hasFlag(parsed, "blocks-flight")) objectProfile.blocksFlight = true;
  if (hasFlag(parsed, "blocks-sight")) objectProfile.blocksSight = true;
  const cover = optionValue(parsed, "cover");
  if (cover !== undefined) {
    if (cover !== "soft" && cover !== "hard") return { error: `add --object: --cover must be soft|hard (got "${cover}")` };
    objectProfile.cover = cover;
  }
  if (hasFlag(parsed, "door")) objectProfile.door = true;
  return objectProfile;
}

/**
 * `add` — spawn a combatant and add it. Six source paths, all freezing the base
 * locally before the ws round-trip, because the reducer reads no compendium:
 *
 *   **mech** (default): `--pilot <ref> [--mech <n>]` → read the pilot off the
 *   authoritative server roster → `spawnMech`.
 *
 *   **npc**: `--npc <class> [--tier 1|2|3] [--template <ref>]... [--feature <ref>]...`
 *   → load the GM world packs (the NPC `.lcp` from `<world>/packs/`, via `--packs
 *   <dir>`/`LVTT_WORLD`) into the compendium → resolve the class (id or name
 *   substring) → resolve each `--template`/`--feature` ref the same way → `spawnNpc`.
 *   This is the GM "drop an enemy onto the board" path. The NPC pack is the GM's own
 *   purchased content and is never shipped with the app; the CLI loads the same file
 *   the server serves so ids resolve identically.
 *
 *   `--template`/`--feature` are repeatable. An unresolvable ref, or a `--feature` not
 *   offered by the class's or an applied template's optional list, is a hard structural
 *   fail — that is typo protection, and it is deliberately stricter than the budget
 *   checks. Optional-feature-budget over/under and `prohibitTemplates` conflicts are by
 *   contrast ADVISORY: printed as warnings, never blocking the deploy. An
 *   unmapped-but-recognized bonus id gets its own one-line note when the spawn skips
 *   one, so a silent skip is impossible. `lvtt encounter npc-info` is the
 *   discoverability read that lists what a class/template actually offers.
 *
 *   **Born owned** (`unit-control-assignment` Phase E): `[--slot <id> | --gm] [--side pc|npc]`
 *   sets the NPC's owner of record and side at spawn — the same end state as a GM-owned deploy
 *   followed by `set-controller`, in one command. The flags, and the guard, are
 *   `set-controller`'s verbatim: `--slot` and `--gm` are mutually exclusive (neither ⇒ GM, today's
 *   default), `--side` must be `pc|npc` (omitted ⇒ `npc`), and `--slot` with no `--side` is a usage
 *   error, because the NPC would be born player-owned but activating in the hostile bucket. The
 *   co-controller guard has nothing to guard at birth (no co-drivers exist yet). NPC-only: the
 *   three flags are a usage error on any other source path.
 *
 *   **pilot, direct on-foot deploy**: `--pilot <ref> --on-foot` → read the roster pilot
 *   (same server round-trip as the mech path) → `spawnPilot` freezes the pilot's own
 *   `ComputedPilot.combat` block, with no mech/frame resolution at all — a GM dropping an
 *   NPC pilot or infantry with no mech in play. `--mech` is meaningless with `--on-foot`
 *   and is rejected if both are given.
 *
 *   **object**: `--object <name> --size <n> [--kind object|deployable] [--armor 0-4]
 *   [--blocks-movement] [--blocks-flight] [--blocks-sight] [--cover soft|hard] [--door] [--group <id>]` →
 *   `spawnObject`, no compendium/roster lookup at all — a plain RAW-default stat block
 *   (5 Evasion, 10 HP×SIZE) the caller shapes directly. The `objectProfile` flags mirror
 *   `terrain set`'s own vocabulary (`--solid`/`--blocks-flight`/`--blocks-sight`/`--cover`) on purpose:
 *   same seam, same names. `--blocks-flight` makes the object full-height (solid even to a
 *   Flying mover); like the terrain flag it only counts beside `--blocks-movement`, and
 *   `spawnObject` drops it otherwise. `--door` stamps `objectProfile.door: true`, the target
 *   `set_door_state` toggles. `--group <id>` stamps the shared `objectGroupId` directly,
 *   so several `add --object --door --group <id>` calls with distinct
 *   `--combatant-id`/cells author a multi-section door the same way `spawnObjectGroup`
 *   mints one — no picker geometry needed here, since the caller places each section
 *   with its own `place`, same as any other object.
 *
 *   **asset**: `--asset <id> --at <x,y> [--sections <n> --axis h|v]` → `spawnAsset`, a `MAP_ASSETS`
 *   catalogue entry (`decisions/0193`) added AND placed in one atomic batch, the same command the
 *   BUILD Objects presets dispatch. `--sections`/`--axis` lay out a sectioned asset (the fallen
 *   trunk). The terrain under it is left alone. An unknown id or a bad `--sections`/`--axis` is a
 *   usage error. See {@link vAddAsset}.
 *
 *   **drone**: `--drone <name> [--owner <slot>]` → `spawnDrone`, RAW's own flat
 *   DRONE-tag defaults (SIZE 1/2, 10 Evasion, 5 HP, 0 Armor, +0 saves) — no
 *   compendium/roster lookup, same plain-authored-shape discipline as `--object`.
 *   **This is a GM/testing direct spawn, NOT the economy-gated owner deploy**
 *   (`deploy_drone`, which costs the owner a quick action and hard-gates placement).
 *   `--owner <slot>` freezes `controllerSlotId`, which drives `sideOf`: a set slot reads
 *   `"pc"`, omitted or `null` reads `"npc"` (a GM/NPC-owned drone).
 *
 *   **mine**: `--mine <name> --radius <n> --damage <n> [--damage-type
 *   kinetic|energy|explosive] [--save-axis <label> --save-dc <n>] [--deployed-by
 *   <combatantId>] [--owner <slot>]` → `spawnMine`, the SIZE-1 `deployable` primitive
 *   layered with a frozen detonation payload — again no compendium/roster lookup. Always
 *   spawns **`concealed: true`**, riding fog-of-war's redaction verbatim.
 *
 *   `--deployed-by <combatantId>` freezes `mineProfile.deployedBy`, so the turn-end arm
 *   sweep arms this mine when THAT combatant ends its turn; **omitted, the mine arms
 *   immediately at spawn**, which is the GM-setup-with-no-turn-in-progress case (Core
 *   p.106). `--owner <slot>` freezes `controllerSlotId` — a DIFFERENT namespace than
 *   `--deployed-by`'s combatant id — so `visibleTo`'s owner branch admits that PLAYER
 *   slot; omitted, only the GM sees the mine until it is detected. `--save-axis` requires
 *   `--save-dc`; omitting both makes the detonation auto-hit. This too is a GM/testing
 *   direct spawn, not the economy-gated `deploy_mine`.
 *
 * `--combatant-id` overrides the minted id; `--name` overrides the display name
 * (meaningless for `--object`/`--drone`/`--mine`, which already take their name as the flag value).
 */
export const vAdd = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const npcRef = optionValue(parsed, "npc");
  const objectName = optionValue(parsed, "object");
  const droneName = optionValue(parsed, "drone");
  const mineName = optionValue(parsed, "mine");
  const combatantId = optionValue(parsed, "combatant-id") ?? crypto.randomUUID();
  const assetId = optionValue(parsed, "asset");
  if (assetId !== undefined) return vAddAsset({ parsed, ctx, assetId, combatantId });
  const nameOverride = optionValue(parsed, "name");
  // Advisory notes printed alongside the "added ..." success line: the NPC path's composition
  // notes (decisions 4/9), and a Bonded pilot's missing-Bondmate note on any pilot-bearing path.
  let deployWarnings: string[] = [];

  // Born owned (Phase E) — `set-controller`'s flag vocabulary and `--side` guard, NPC path only.
  const slot = optionValue(parsed, "slot");
  const gmFlag = hasFlag(parsed, "gm");
  const sideRaw = optionValue(parsed, "side");
  if (npcRef === undefined && (slot !== undefined || gmFlag || sideRaw !== undefined)) {
    return ctx.r.fail("add: --slot/--gm/--side set an NPC's born owner and side — they need --npc <class>", EXIT.usage);
  }
  if (optionValue(parsed, "owner") !== undefined && droneName === undefined && mineName === undefined) {
    return ctx.r.fail("add: --owner sets a drone/mine controller — for an NPC use --slot, for a mech use 'encounter set-controller'", EXIT.usage);
  }
  if (slot !== undefined && gmFlag) {
    return ctx.r.fail("add --npc: needs at most one of --slot <id> or --gm", EXIT.usage);
  }
  let allegiance: Side | undefined;
  if (sideRaw !== undefined) {
    if (sideRaw !== "pc" && sideRaw !== "npc") {
      return ctx.r.fail(`add --npc: --side must be one of pc|npc (got "${sideRaw}")`, EXIT.usage);
    }
    allegiance = sideRaw;
  }
  if (slot !== undefined && allegiance === undefined) {
    return ctx.r.fail(
      `add --npc: --slot ${slot} with no --side would deploy it controlled by a player but still activating in the hostile bucket. Pass --side pc to make it that player's ally, or --side npc to knowingly keep it hostile.`,
      EXIT.usage,
    );
  }

  let spawn: SpawnResult;
  if (objectName !== undefined) {
    // ── object/deployable path: no compendium, no roster — a plain authored shape. ──
    const sizeRaw = optionValue(parsed, "size");
    const size = sizeRaw === undefined ? 1 : Number(sizeRaw);
    if (!Number.isFinite(size) || size <= 0) {
      return ctx.r.fail(`add --object: --size must be a positive number (got "${sizeRaw}")`, EXIT.usage);
    }
    const kindRaw = optionValue(parsed, "kind") ?? "object";
    if (kindRaw !== "object" && kindRaw !== "deployable") {
      return ctx.r.fail(`add --object: --kind must be "object" or "deployable" (got "${kindRaw}")`, EXIT.usage);
    }
    const armorRaw = optionValue(parsed, "armor");
    const armor = armorRaw === undefined ? 0 : Number(armorRaw);
    if (!Number.isInteger(armor) || armor < 0 || armor > 4) {
      return ctx.r.fail(`add --object: --armor must be an integer 0-4 (got "${armorRaw}")`, EXIT.usage);
    }
    const objectProfile = objectProfileFromArgs(parsed);
    if ("error" in objectProfile) return ctx.r.fail(objectProfile.error, EXIT.usage);
    const groupId = optionValue(parsed, "group");
    spawn = spawnObject({
      combatantId,
      name: objectName,
      size,
      kind: kindRaw,
      armor,
      ...(Object.keys(objectProfile).length > 0 ? { objectProfile } : {}),
    });
    if (spawn.ok && groupId !== undefined) {
      spawn = { ok: true, value: { ...spawn.value, objectGroupId: groupId } };
    }
  } else if (droneName !== undefined) {
    // ── drone path: no compendium, no roster — a plain RAW-default DRONE stat block.
    // GM/testing direct spawn only, never the economy-gated `deploy_drone`. ──
    const owner = optionValue(parsed, "owner");
    spawn = spawnDrone({ combatantId, name: droneName, controllerSlotId: owner ?? null });
  } else if (mineName !== undefined) {
    // ── mine path: no compendium, no roster — the deployable primitive + a frozen
    // detonation payload. GM/testing direct spawn only, never `deploy_mine`. ──
    const radiusRaw = optionValue(parsed, "radius");
    const burstRadius = radiusRaw === undefined ? NaN : Number(radiusRaw);
    if (!Number.isFinite(burstRadius) || burstRadius <= 0) {
      return ctx.r.fail(`add --mine: --radius must be a positive number (got "${radiusRaw}")`, EXIT.usage);
    }
    const damageRaw = optionValue(parsed, "damage");
    const damage = damageRaw === undefined ? NaN : Number(damageRaw);
    if (!Number.isFinite(damage) || damage < 0) {
      return ctx.r.fail(`add --mine: --damage must be a non-negative number (got "${damageRaw}")`, EXIT.usage);
    }
    const damageType = (optionValue(parsed, "damage-type") ?? "kinetic") as DamageType;
    const saveAxis = optionValue(parsed, "save-axis");
    const saveDcRaw = optionValue(parsed, "save-dc");
    if (saveAxis !== undefined && saveDcRaw === undefined) {
      return ctx.r.fail(`add --mine: --save-axis "${saveAxis}" requires --save-dc`, EXIT.usage);
    }
    const saveDc = saveDcRaw === undefined ? undefined : Number(saveDcRaw);
    if (saveDc !== undefined && !Number.isFinite(saveDc)) {
      return ctx.r.fail(`add --mine: --save-dc must be a number (got "${saveDcRaw}")`, EXIT.usage);
    }
    const deployedBy = optionValue(parsed, "deployed-by");
    const mineOwner = optionValue(parsed, "owner");
    spawn = spawnMine({
      combatantId,
      name: mineName,
      burstRadius,
      damage,
      damageType,
      ...(saveAxis !== undefined ? { saveAxis } : {}),
      ...(saveDc !== undefined ? { saveDc } : {}),
      ...(deployedBy !== undefined ? { deployedBy } : {}),
      controllerSlotId: mineOwner ?? null,
    });
  } else if (npcRef !== undefined) {
    // ── NPC path: load the GM world packs, resolve the class, spawn at tier. ──
    const tierRaw = optionValue(parsed, "tier");
    let tier: NpcTier = 1;
    if (tierRaw !== undefined) {
      const n = Number(tierRaw);
      if (n !== 1 && n !== 2 && n !== 3) {
        return ctx.r.fail(`add: --tier must be 1, 2, or 3 (got "${tierRaw}")`, EXIT.usage);
      }
      tier = n;
    }
    const packsDir = resolvePacksDir(optionValue(parsed, "packs"), ctx.env);
    const packs = await loadWorldPacks(packsDir);
    const compendium = buildCompendium(packs);
    if (compendium.count("npc_class") === 0) {
      const where = packsDir ?? "(none — pass --packs <dir> or set LVTT_WORLD)";
      return ctx.r.fail(`add --npc: no NPC classes loaded from ${where} — the CLI resolves NPC classes locally, not from the server; pass --packs <dir> or set LVTT_WORLD to a dir holding your NPC .lcp`, EXIT.failed);
    }
    const npcClass = findNpcClass(compendium, npcRef);
    if (!npcClass) {
      return ctx.r.fail(`add --npc: no NPC class matching "${npcRef}" in the loaded packs`, EXIT.failed);
    }

    // ── resolve --template refs (structural — an unresolved ref hard-fails, the same
    // tier as an unresolved class). ──
    const templateIds: string[] = [];
    for (const ref of optionValues(parsed, "template")) {
      const t = findNpcTemplate(compendium, ref);
      if (!t || t.id === undefined) {
        return ctx.r.fail(`add --npc: no NPC template matching "${ref}" in the loaded packs`, EXIT.failed);
      }
      templateIds.push(t.id);
    }
    const resolvedTemplates = templateIds.map((id) => compendium.getById("npc_template", id) as NpcTemplateBlock);

    // The pools every --feature ref may draw from: the class's own optional list, plus each
    // APPLIED template's own optional list — the typo-protection scope.
    const classPool = resolveOriginFeatures({
      originId: npcClass.id,
      explicitBase: npcClass.base_features,
      explicitOptional: npcClass.optional_features,
      compendium,
    });
    const templatePools = resolvedTemplates.map((t) =>
      resolveOriginFeatures({ originId: t.id, explicitBase: t.base_features, explicitOptional: t.optional_features, compendium }),
    );

    // ── resolve --feature refs (structural — unresolved OR not-offered-here both hard-fail). ──
    const optionalFeatureIds: string[] = [];
    for (const ref of optionValues(parsed, "feature")) {
      const resolved = resolveOptionalFeatureRef([classPool.optional, ...templatePools.map((p) => p.optional)], ref);
      if (resolved === undefined) {
        return ctx.r.fail(
          `add --npc: "${ref}" isn't offered as an optional feature by ${npcClass.name ?? npcClass.id} or its applied template(s) — run \`lvtt encounter npc-info ${npcClass.id}\` to see what's available`,
          EXIT.failed,
        );
      }
      optionalFeatureIds.push(resolved);
    }

    // ── advisory-only warnings — printed, never blocking. ──
    deployWarnings = computeNpcDeployAdvisories({
      npcClass,
      resolvedTemplates,
      optionalFeatureIds,
      classOptionalPool: classPool.optional,
      templateOptionalPools: templatePools.map((p) => p.optional),
      tier,
    });
    // The skipped-bonus-ids note: a preview using the SAME composition/bonus-pass `spawnNpc`
    // runs internally, so this needs no second full spawn.
    const previewComposition = composeNpcFeatures({ npcClass, templateIds, optionalFeatureIds, compendium });
    const { skippedBonusIds } = applyNpcStatBonuses({
      stats: resolveNpcStats(npcClass, tier),
      features: previewComposition.features,
      tier,
    });
    if (skippedBonusIds.length > 0) {
      deployWarnings.push(`unmapped bonus id(s) skipped by design (decision 4): ${skippedBonusIds.join(", ")}`);
    }

    // A keyed allied NPC (`--persistent <key>`, `decisions/0196`) reads its carried wear off the
    // server roster's `npcWear` ledger.
    const persistentKey = optionValue(parsed, "persistent");
    const persistent =
      persistentKey === undefined
        ? undefined
        : { key: persistentKey, wear: (await connectRoster(parsed, ctx)).state.npcWear?.[persistentKey] };

    // The world overlay names which actions of a Limited feature spend a charge (`SpawnNpcArgs.overlay`)
    // and which fielded features the GM rules by hand. A fetch failure deploys anyway: every Limited
    // feature's actions then share its `tg_limited` cap.
    const overlay = await fetchWorldOverlay(ctx);
    spawn = spawnNpc({
      combatantId,
      npcClass,
      tier,
      compendium,
      templateIds,
      optionalFeatureIds,
      ...(slot !== undefined ? { controllerSlotId: slot } : {}),
      ...(allegiance !== undefined ? { allegiance } : {}),
      ...(persistent ? { persistent } : {}),
      ...(overlay.ok ? { overlay: overlay.value } : {}),
    });
    // Name every fielded feature the engine does not carry out (the Sniper's Climber), so the GM
    // knows at deploy time which ones to rule by hand. Data-driven off the world overlay
    // (`isGmRuledNpcFeature`); advisory only, so an overlay fetch failure says so and deploys.
    if (spawn.ok) {
      if (!overlay.ok) {
        deployWarnings.push(`could not load the world overlay (${overlay.error}) — features the GM must rule by hand are not marked`);
      } else {
        for (const f of spawn.value.base.npcFeatures ?? []) {
          if (f.id !== undefined && isGmRuledNpcFeature({ featureId: f.id, compendium, overlay: overlay.value })) {
            deployWarnings.push(`${f.name} (${f.type}): ${NPC_FEATURE_GM_RULED}`);
          }
        }
        for (const w of spawn.value.base.weapons ?? []) {
          if (isGmRuledNpcFeature({ featureId: w.id, compendium, overlay: overlay.value })) deployWarnings.push(`${w.name} (Weapon): ${NPC_FEATURE_GM_RULED}`);
        }
      }
    }
  } else if (hasFlag(parsed, "on-foot")) {
    // ── pilot path (direct on-foot deploy): no mech. ──
    const pilotRef = need({ r: ctx.r, parsed, key: "pilot", verb: "add" });
    if (pilotRef === null) return EXIT.usage;
    if (optionValue(parsed, "mech") !== undefined) {
      return ctx.r.fail(`add --on-foot: --mech is meaningless for a direct on-foot pilot deploy (pick one)`, EXIT.usage);
    }
    const roster = await connectRoster(parsed, ctx);
    const pilot = findPilot(roster.state, pilotRef);
    if (!pilot) {
      return ctx.r.fail(`add: no pilot matching "${pilotRef}" in the server roster`, EXIT.failed);
    }
    spawn = spawnPilot({ combatantId, pilotData: pilot, compendium: roster.compendium });
  } else {
    // ── mech path (default): spawn from a roster pilot's mech. ──
    const pilotRef = need({ r: ctx.r, parsed, key: "pilot", verb: "add" });
    if (pilotRef === null) return EXIT.usage;
    const mechIdx = optionValue(parsed, "mech") === undefined ? 0 : needInt({ r: ctx.r, parsed, key: "mech", verb: "add" });
    if (mechIdx === null) return EXIT.usage;
    // Source the pilot from the authoritative server's roster over ws. The driver's
    // compendium is the same locally-resolved core+packs `buildCompendium()` yields.
    const roster = await connectRoster(parsed, ctx);
    const pilot = findPilot(roster.state, pilotRef);
    if (!pilot) {
      return ctx.r.fail(`add: no pilot matching "${pilotRef}" in the server roster`, EXIT.failed);
    }
    // The overlay freezes overlay-minted `limitedUses` caps (Custom Paint Job's charge) at
    // spawn; they are never repaired later, so a failed fetch fails the verb rather than
    // spawning uncapped (the browser holds deploy while its overlay loads for the same reason).
    const overlay = await fetchWorldOverlay(ctx);
    if (!overlay.ok) return ctx.r.fail(`add: ${overlay.error}`, EXIT.failed);
    spawn = spawnMech({ combatantId, pilotData: pilot, mechIdx, compendium: roster.compendium, overlay: overlay.value });
  }

  if (!spawn.ok) {
    return ctx.r.fail(spawn.error, EXIT.failed);
  }
  const combatant: Combatant = nameOverride ? { ...spawn.value, name: nameOverride } : spawn.value;

  return drive(
    ctx,
    (actorId) => addCombatant(actorId, combatant),
    (res) => {
      const added = res.state.combatants[combatantId];
      ctx.r.out(
        () => {
          for (const w of deployWarnings) console.log(`  ! ${w}`);
          if (added) console.log(`added ${combatantSummary(added)}`);
          else console.log(`add issued for ${combatantId} (server rejected — combatant absent in state)`);
        },
        { ok: true, combatantId, added: added ?? null, warnings: deployWarnings, state: res.state, undoState: res.undoState },
      );
    },
  );
};

/**
 * `add --asset <id> --at <x,y> [--sections <n>] [--axis h|v]` — spawn and place a map asset
 * (`decisions/0193`) as the one batch {@link spawnAsset} builds. `--combatant-id` names the asset,
 * or for a sectioned one the object group its `<id>:<i>` sections share.
 *
 * The id and section checks run before the server round-trip, against a placeholder anchor, so
 * they fail as usage errors; the real anchor needs the room's grid mode and is parsed in `drive`.
 */
async function vAddAsset(args: { parsed: ParsedArgs; ctx: EncCtx; assetId: string; combatantId: string }): Promise<number> {
  const { parsed, ctx, assetId, combatantId } = args;
  const atRaw = need({ r: ctx.r, parsed, key: "at", verb: "add --asset" });
  if (atRaw === null) return EXIT.usage;
  const sectionsRaw = optionValue(parsed, "sections");
  const sections = sectionsRaw === undefined ? undefined : Number(sectionsRaw);
  const axisRaw = optionValue(parsed, "axis") ?? "h";
  if (axisRaw !== "h" && axisRaw !== "v") return ctx.r.fail(`add --asset: --axis must be h or v (got "${axisRaw}")`, EXIT.usage);
  const axis: AssetAxis = axisRaw;
  const shape = { assetId, id: combatantId, axis, ...(sections !== undefined ? { sections } : {}) };
  const checked = spawnAsset({ ...shape, actorId: "", at: squareCell(0, 0) });
  if (!checked.ok) return ctx.r.fail(`add --asset: ${checked.error}`, EXIT.usage);

  let ids: string[] = [];
  return drive(
    ctx,
    (actorId, state) => {
      const spawned = spawnAsset({ ...shape, actorId, at: cellArg(state, atRaw, "add --asset --at") });
      if (!spawned.ok) throw new EncounterSessionError(`add --asset: ${spawned.error}`);
      ids = spawned.value.combatants.map((c) => c.id);
      return spawned.value.command;
    },
    (res) => {
      const added = ids.flatMap((id) => res.state.combatants[id] ?? []);
      ctx.r.out(
        () => {
          for (const c of added) console.log(`added ${combatantSummary(c)}`);
          if (added.length === 0) console.log(`add --asset issued for ${combatantId} (server rejected — absent in state)`);
        },
        { ok: true, combatantIds: ids, added, state: res.state, undoState: res.undoState },
      );
    },
  );
}

export const vRemove = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "remove" });
  if (ref === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId, state) => {
      const id = findCombatant(state, ref)?.id;
      if (!id) throw new EncounterSessionError(`remove: no combatant matching "${ref}"`);
      return removeCombatant(actorId, id);
    },
    (res) => ctx.r.out(() => console.log(`removed combatant matching "${ref}"`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `edit-base --combatant <ref> [--weapon <id>] [--max-hp <n>] [--persist-to-base]`
 * — the GM "edit a combatant's frozen base mid-fight" gesture. Replaces the live
 * combatant's frozen base wholesale: `--weapon <id>` splices a combat-only weapon (resolved + frozen from
 * the compendium) into the base's weapon list; `--max-hp <n>` overrides max HP;
 * `--save <n>`/`--armor <n>` override the combatant's **save roll bonus**
 * (`base.saveBonus` — the flat, axis-less override `saveBonusFor` reads first) / Armor stat,
 * combat-only, same re-clamp.
 *
 * **`--save` writes the roll BONUS, not the save target.** Before `decisions/0163` those were
 * one overloaded field and this flag wrote both at once. The DC a combatant *imposes* is
 * `base.saveTarget` and this flag does not touch it. Note the flag is a genuine GM knob, but
 * it is explicitly **disqualified as a way to keep a proof script's dice sequence alive**
 * across the save fix (`decisions/0163` Decision 4): pinning a save to preserve a total
 * re-institutionalizes the exact workaround that fix exists to delete.
 *
 * **The cross-domain write-back:** the base edit ALWAYS hits the encounter, and by default
 * ONLY the encounter — the source mech is untouched, and that divergence is the feature.
 * With `--persist-to-base` it ALSO equips the weapon to the **source mech** via the roster's
 * `equip_weapon`, so a future spawn carries it. `--pilot`/`--mech`/`--mount`/`--slot` name
 * the write-back target; the slot defaults to the first empty one on the active loadout.
 *
 * **This is a pair of commands against two domains, not a transaction.** The encounter half
 * goes over the encounter ws and the roster half over the roster ws, each to its own room and
 * its own persisted file; there is no rollback if the second one fails. The fully-synced
 * two-domain gesture is proven in `crossDomainEditBase.integration.test.ts`.
 */
export const vEditBase = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const ref = need({ r: ctx.r, parsed, key: "combatant", verb: "edit-base" });
  if (ref === null) return EXIT.usage;
  const weaponId = optionValue(parsed, "weapon");
  const maxHpRaw = optionValue(parsed, "max-hp");
  let maxHp: number | undefined;
  if (maxHpRaw !== undefined) {
    const n = Number(maxHpRaw);
    if (!Number.isInteger(n) || n < 0) return ctx.r.fail(`edit-base: --max-hp must be a non-negative integer (got "${maxHpRaw}")`, EXIT.usage);
    maxHp = n;
  }
  const saveRaw = optionValue(parsed, "save");
  let save: number | undefined;
  if (saveRaw !== undefined) {
    const n = Number(saveRaw);
    if (!Number.isInteger(n) || n < 0) return ctx.r.fail(`edit-base: --save must be a non-negative integer (got "${saveRaw}")`, EXIT.usage);
    save = n;
  }
  const armorRaw = optionValue(parsed, "armor");
  let armor: number | undefined;
  if (armorRaw !== undefined) {
    const n = Number(armorRaw);
    if (!Number.isInteger(n) || n < 0) return ctx.r.fail(`edit-base: --armor must be a non-negative integer (got "${armorRaw}")`, EXIT.usage);
    armor = n;
  }
  const teleportRangeRaw = optionValue(parsed, "teleport-range");
  let teleportRange: number | undefined;
  if (teleportRangeRaw !== undefined) {
    const n = Number(teleportRangeRaw);
    if (!Number.isInteger(n) || n < 0) return ctx.r.fail(`edit-base: --teleport-range must be a non-negative integer (got "${teleportRangeRaw}")`, EXIT.usage);
    teleportRange = n;
  }
  if (weaponId === undefined && maxHp === undefined && save === undefined && armor === undefined && teleportRange === undefined) {
    return ctx.r.fail("edit-base: nothing to edit — pass --weapon <id>, --max-hp <n>, --save <n> (the save roll bonus), --armor <n>, and/or --teleport-range <n>", EXIT.usage);
  }
  const persist = hasFlag(parsed, "persist-to-base");

  // Resolve (but don't freeze yet) the compendium weapon, if any — freezing needs the
  // target combatant's CURRENT weapons length for its instance id — a mid-fight append gets
  // `manual:${index}`, keyed on append position (`buildBaseEditCommands` in
  // `frontend/src/lib/encounter/baseEdit.ts` uses the same scheme). That length is only known
  // once `build` resolves the combatant below.
  let weapon: RawWeapon | undefined;
  if (weaponId !== undefined) {
    const compendium = buildCompendium();
    weapon = compendium.getById("weapon", weaponId) as RawWeapon | undefined;
    if (!weapon) return ctx.r.fail(`edit-base: weapon "${weaponId}" not found in the compendium`, EXIT.failed);
  }

  // Freeze happens inside `build` (it needs `c`); `build` runs exactly once, so this
  // outer binding is settled by the time it's read below/after `drive` returns.
  let profile: WeaponProfile | undefined;
  const code = await drive(
    ctx,
    (actorId, state) => {
      const c = findCombatant(state, ref);
      if (!c) throw new EncounterSessionError(`edit-base: no combatant matching "${ref}"`);
      if (weapon !== undefined) {
        profile = freezeWeaponProfile(weapon, weaponId!, `manual:${(c.base.weapons ?? []).length}`);
      }
      // Build the new base = current base + the edits (combat-only by default).
      const weapons: WeaponProfile[] = profile
        ? [...(c.base.weapons ?? []), profile]
        : (c.base.weapons ?? []);
      const base: CombatantBase = {
        ...c.base,
        ...(profile ? { weapons } : {}),
        ...(maxHp !== undefined ? { maxHp } : {}),
        // `--save` sets the flat, axis-less save ROLL BONUS (`decisions/0163`) — the field
        // `saveBonusFor` reads ahead of the HASE axis. It is NOT the imposed DC (`saveTarget`).
        ...(save !== undefined ? { saveBonus: save } : {}),
        ...(armor !== undefined ? { armor } : {}),
        // The only way a combatant acquires `base.teleport` today — there is no teleport-gear
        // authoring yet, and the reducer must own the range. `--teleport-range 0` clears the
        // capability back to `undefined`.
        ...(teleportRange !== undefined ? { teleport: teleportRange > 0 ? { range: teleportRange } : undefined } : {}),
      };
      return editCombatantBase(actorId, c.id, base);
    },
    (res) => {
      const edited = findCombatant(res.state, ref);
      ctx.r.out(
        () => {
          console.log(`edit-base: ${ref}${profile ? ` +weapon ${profile.name}` : ""}${maxHp !== undefined ? ` maxHp=${maxHp}` : ""}${save !== undefined ? ` saveBonus=${save}` : ""}${armor !== undefined ? ` armor=${armor}` : ""}${teleportRange !== undefined ? ` teleportRange=${teleportRange}` : ""} (combat${persist ? " + persisted to base mech" : " only"})`);
          if (edited) console.log(`  ${combatantSummary(edited)}`);
        },
        { ok: true, combatant: edited?.id, base: edited?.base, persisted: persist, state: res.state, undoState: res.undoState },
      );
    },
  );
  if (code !== EXIT.ok) return code;

  // The cross-domain write-back half, only when ticked: equip the weapon to the SOURCE mech
  // so a future spawn carries it.
  if (persist) {
    if (profile === undefined || weaponId === undefined) {
      return ctx.r.fail("edit-base: --persist-to-base needs a --weapon to write back to the source mech", EXIT.usage);
    }
    const writeBackWeaponId: string = weaponId;
    const pilotRef = need({ r: ctx.r, parsed, key: "pilot", verb: "edit-base --persist-to-base" });
    if (pilotRef === null) return EXIT.usage;
    // Read + write the source mech over the authoritative server's roster — the same
    // `equip_weapon` command the `lvtt roster` family sends.
    const roster = await connectRoster(parsed, ctx);
    const pilot = findPilot(roster.state, pilotRef);
    if (!pilot) return ctx.r.fail(`edit-base: no pilot matching "${pilotRef}" in the server roster`, EXIT.failed);
    const mechIdx = optionValue(parsed, "mech") === undefined ? 0 : needInt({ r: ctx.r, parsed, key: "mech", verb: "edit-base" });
    if (mechIdx === null) return EXIT.usage;
    const mech = pilot.mechs[mechIdx];
    if (!mech) return ctx.r.fail(`edit-base: pilot "${pilotRef}" has no mech at index ${mechIdx}`, EXIT.failed);
    const loadout = mech.loadouts[mech.activeLoadoutIndex];
    if (!loadout) return ctx.r.fail(`edit-base: mech "${mech.name}" has no active loadout to equip into`, EXIT.failed);
    // Resolve the write-back slot: explicit --mount/--slot, else the first empty slot.
    let mountIdx = optionValue(parsed, "mount") === undefined ? -1 : needInt({ r: ctx.r, parsed, key: "mount", verb: "edit-base" });
    if (mountIdx === null) return EXIT.usage;
    let slotIdx = optionValue(parsed, "slot") === undefined ? -1 : needInt({ r: ctx.r, parsed, key: "slot", verb: "edit-base" });
    if (slotIdx === null) return EXIT.usage;
    if (mountIdx < 0 || slotIdx < 0) {
      let found = false;
      for (let mi = 0; mi < loadout.mounts.length && !found; mi++) {
        const m = loadout.mounts[mi]!;
        for (let si = 0; si < m.slots.length; si++) {
          if (!m.slots[si]!.weaponId) { mountIdx = mi; slotIdx = si; found = true; break; }
        }
      }
      if (!found) return ctx.r.fail(`edit-base: mech "${mech.name}" has no empty weapon slot to persist into (pass --mount/--slot)`, EXIT.failed);
    }
    const persisted = await roster.apply(
      equipWeapon({ pilotId: pilot.id, mechId: mech.id, loadoutId: loadout.id, mountIdx, slotIdx, weaponId: writeBackWeaponId }),
    );
    if (!persisted.ok) {
      return ctx.r.fail(`edit-base: persist-to-base rejected: ${persisted.error}`, EXIT.failed);
    }
    ctx.r.out(() => console.log(`  persisted ${writeBackWeaponId} to ${pilot.callsign}'s ${mech.name} (mount ${mountIdx}/slot ${slotIdx})`), {
      ok: true, persistedTo: { pilotId: pilot.id, mechId: mech.id, mountIdx, slotIdx, weaponId: writeBackWeaponId },
    });
  }
  return EXIT.ok;
};

/**
 * `commit [--mech <combatant>]` — write printed mechs' post-fight state back to the roster.
 * `planCommit` extracts each committable mech combatant (mech-kind, spawned-from-printed) into
 * an `apply_printed_mech_state`, and the verb applies them as ONE roster batch together with a
 * `record_encounter_commit`, so `roster undo --commit <encounter>` reverts the whole commit. A
 * dangling or NPC combatant is **skipped with a warning, never a fault**. A keyed allied NPC
 * writes `npc-wear`, and a roster pilot on foot writes its HP (`set_pilot_hp`).
 *
 * **Explicit and one-directional, on purpose.** This is its own verb, deliberately separate from
 * any end-encounter step, so the two compose: commit then end, or end without committing. The
 * encounter is event-sourced and replayable; the roster is not, so a write-back must never
 * auto-couple to "the encounter ended". `--mech <ref>` commits just one combatant, else every
 * committable one.
 *
 * **Re-commit warns and still commits.** Commit writes absolute values, so committing an
 * encounter again overwrites any Repairs spent since; the roster's `encounterCommits` record is
 * what the `already committed at` warning reads.
 *
 * Cross-domain like `edit-base --persist-to-base`: reads the authoritative encounter over the
 * encounter ws and writes the roster over the roster ws, both as the GM.
 */
export const vCommit = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const commit = await commitWear(parsed, ctx);
  if (typeof commit === "number") return commit;
  ctx.r.out(() => printCommit(commit, ctx.encounterId), commit);
  return EXIT.ok;
};

/** What a commit wrote back, as `commit` (and `end --commit`) report it. */
type CommitReport = {
  ok: true;
  committed: { combatant: string; pilotId: string; mechId: string; record: ReturnType<typeof commitRecord> }[];
  npcs: { combatant: string; key: string; wear: NpcWear }[];
  pilots: { combatant: string; pilotId: string; hp: number; maxHp: number }[];
  skipped: { combatant: string; reason: string }[];
  alreadyCommittedAt?: string;
};

/** Plan and apply the commit (see {@link vCommit}); an exit code when it could not run. */
async function commitWear(parsed: ParsedArgs, ctx: EncCtx): Promise<CommitReport | number> {
  const onlyRef = optionValue(parsed, "mech");

  // 1. Read the authoritative encounter (a read-only ws round-trip).
  const enc = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: null, actorId: ctx.actorId, token: ctx.token });

  let combatantIds: string[] | undefined;
  if (onlyRef !== undefined) {
    const c = findCombatant(enc.state, onlyRef);
    if (!c) return ctx.r.fail(`commit: no combatant matching "${onlyRef}" in encounter ${ctx.encounterId}`, EXIT.failed);
    combatantIds = [c.id];
  }

  // 2. Connect the authoritative roster as the GM (the writeback target).
  const roster = await connectRoster(parsed, ctx);

  // 3. Plan the commit and apply it as one batch. A destroyed mech is committed too: its record
  // carries `destroyed` instead of the track fields.
  const plan = planCommit({
    state: enc.state,
    roster: roster.state,
    compendium: roster.compendium,
    encounterId: ctx.encounterId,
    now: new Date().toISOString(),
    actorId: ctx.actorId,
    ...(combatantIds ? { combatantIds } : {}),
  });
  const applied = await roster.apply(plan.batch);
  if (!applied.ok) return ctx.r.fail(`commit: roster rejected the commit: ${applied.error}`, EXIT.failed);

  return {
    ok: true,
    committed: plan.rows.map((row) => ({ combatant: row.combatantId, pilotId: row.pilotId, mechId: row.mechId, record: commitRecord(row.payload) })),
    npcs: plan.npcRows.map((row) => ({ combatant: row.combatantId, key: row.key, wear: row.wear })),
    pilots: plan.pilotRows.map((row) => ({ combatant: row.combatantId, pilotId: row.pilotId, hp: row.after, maxHp: row.maxHp })),
    skipped: plan.skipped.map((s) => ({ combatant: s.combatantId, reason: s.reason })),
    ...(plan.priorCommitAt !== undefined ? { alreadyCommittedAt: plan.priorCommitAt } : {}),
  };
}

function printCommit(commit: CommitReport, encounterId: string): void {
  const { committed, npcs, pilots, skipped } = commit;
  if (commit.alreadyCommittedAt !== undefined) {
    console.log(`commit: warning: ${encounterId} already committed at ${commit.alreadyCommittedAt}; this overwrites any Repairs spent since`);
  }
  console.log(`commit: ${committed.length} mech(s), ${npcs.length} keyed NPC(s) and ${pilots.length} pilot(s) on foot written back, ${skipped.length} skipped`);
  for (const w of committed) {
    const desc = w.record.destroyed !== undefined
      ? `DESTROYED (${w.record.destroyed})`
      : Object.keys(w.record).length === 0 ? "pristine (key cleared)" : JSON.stringify(w.record);
    console.log(`  ✓ ${w.combatant} → ${w.pilotId}/${w.mechId}: ${desc}`);
  }
  for (const n of npcs) {
    const desc = n.wear.destroyed ? "DESTROYED" : Object.keys(n.wear).length === 0 ? "pristine (key cleared)" : JSON.stringify(n.wear);
    console.log(`  ✓ ${n.combatant} → npc-wear ${n.key}: ${desc}`);
  }
  for (const p of pilots) console.log(`  ✓ ${p.combatant} → ${p.pilotId}: HP ${p.hp}/${p.maxHp}`);
  for (const s of skipped) console.log(`  · ${s.combatant} skipped: ${s.reason}`);
}

/**
 * `end [--commit [--mech <combatant>]]` — END COMBAT: mark the fight over (`end_combat`). The server
 * then switches the table to Narrative when this fight is on it; turn commands and resolution
 * intents are refused afterwards, GM edits stay open, and `undo` resumes the fight. `--commit` first writes the fight's wear back exactly as `commit`
 * does, and ends only if that commit landed (the browser's "Commit and end"); without it the
 * roster is untouched ("End without committing").
 */
export const vEnd = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  let commit: CommitReport | undefined;
  if (hasFlag(parsed, "commit")) {
    const c = await commitWear(parsed, ctx);
    if (typeof c === "number") return c;
    commit = c;
  }
  return drive(
    ctx,
    (actorId) => endCombat(actorId, new Date().toISOString()),
    (res) =>
      ctx.r.out(
        () => {
          if (commit) printCommit(commit, ctx.encounterId);
          console.log(`end\n${renderEncounter(res.state)}`);
        },
        { ok: true, combatEndedAt: res.state.combatEndedAt, ...(commit ? { commit } : {}), state: res.state, undoState: res.undoState },
      ),
  );
};

/**
 * `reopen` — REOPEN COMBAT: clear the fight-over marker (`reopen_combat`), so turn commands and
 * intents apply again, and put the fight back on the table. Rejected while the fight is live. Unlike `undo`, it works whatever the GM
 * has done since the end.
 */
export const vReopen = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> =>
  drive(
    ctx,
    (actorId) => reopenCombat(actorId),
    (res) => ctx.r.out(() => console.log(`reopen\n${renderEncounter(res.state)}`), { ok: true, state: res.state, undoState: res.undoState }),
  );

/** A commit payload's written fields, as `commit`'s JSON `record` reports them. */
function commitRecord(p: CommitPayload): Record<string, number | string | string[] | Record<string, number>> {
  const record: Record<string, number | string | string[] | Record<string, number>> = {};
  if (p.hp !== undefined) record.hp = p.hp;
  if (p.structure !== undefined) record.structure = p.structure;
  if (p.stress !== undefined) record.stress = p.stress;
  if (p.repairsRemaining !== undefined) record.repairsRemaining = p.repairsRemaining;
  if (p.destroyed !== undefined) record.destroyed = p.destroyed;
  if (p.ejectSpent !== undefined) record.ejectSpent = "true";
  if (p.destroyedItems !== undefined) record.destroyedItems = p.destroyedItems;
  if (p.limitedUsed !== undefined) record.limitedUsed = p.limitedUsed;
  if (p.limitedSystemUsed !== undefined) record.limitedSystemUsed = p.limitedSystemUsed;
  return record;
}
