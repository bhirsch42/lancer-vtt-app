/**
 * Deployables surface on the enforced activate rail.
 * Proves the `freezeActionIds` mint + the `enumerateActions` display + the
 * load-bearing advisory guard at the ONE seam the combat bar reads:
 *
 *   1. **Mint** — a deploy-only system (Jericho, turret; `deployables[]`, zero `actions[]`) mints
 *      exactly one composite deploy id; a both-arrays system (smoke, hex; an authored `actions[]`
 *      throw PLUS a separate unauthored `deployables[]` Mine) mints ONLY its actions id — no
 *      double-mint (the dedupe: every composite id resolves via the loader's bare-id fallback to the
 *      SAME single overlay entry, so a second row would fire the same clause).
 *   2. **Display** — a resolvable deploy row shows the deployable's name + the authored clause's
 *      Quick cost, self-targeted (Jericho places adjacent — no board target).
 *   3. **Advisory guard (load-bearing)** — the SAME minted id with NO authored overlay classifies
 *      `resolvable: false` (the universal-mint safety net) and `resolveActivate` REFUSES to fire it.
 *
 * Hermetic engine test: content faithfulness (the real overlay bodies) is the entry tests' job
 * (`packs/core-rulebook/entries/systems/<name>.test.ts`) — here a minimal bare-keyed deploy entry
 * exercises the resolvable-derivation mechanism, mirroring `actionRegistry.test.ts`'s convention.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, findAffordance, applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData, type SpawnObjectStep } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { spawnMech, spawnPilot } from "./spawn";
import { spawnDismountedPilot } from "./pilotBridge";
import { enumerateActions } from "./actionRegistry";
import { resolveActivate, diceInputSource } from "./resolve";
import { checkActivateSiteRange, isActivateActionLegal } from "./economy";
import { scriptedDiceSource } from "../dice";
import {
  SEED_OVERLAY,
  parseOverlayEntry,
  parseSidecar,
  loadSidecarChain,
  mergeOverlays,
  type OverlayEntry,
  type SidecarFiles,
} from "./effects";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Load a shipped sidecar overlay entry (byte-real — smoke/hex bodies live in the pack sidecar, not the hand-authored seed). */
function loadShipped(id: string): OverlayEntry {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${id}.json`), "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped sidecar entry ${id} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const JERICHO = "ms_pattern_a_jericho_deployable_cover";
const SMOKE = "ms_pattern_a_smoke_charges";
const HEX = "ms_pattern_b_hex_charges";
const TURRET = "ms_turret_drones";

function pilotWithSystems(systemIds: string[]): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: systemIds }],
      },
    ],
    owner: "actor-1",
  };
}

function spawn(systemIds: string[]): Combatant {
  const r = spawnMech({ combatantId: "c1", pilotData: pilotWithSystems(systemIds), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawnMech failed: ${r.error}`);
  return r.value;
}

function arena(c: Combatant): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...c, pos: squareCell(0, 0) } })).state;
  return state;
}

/** A minimal authored deploy clause under the bare key — enough for `resolvable` to derive true via the bare-id fallback. */
const jerichoDeployEntry: OverlayEntry = {
  id: JERICHO,
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_object",
          name: "Jericho Deployable Cover",
          sectionCount: 2,
          kind: "object",
          armor: 0,
          objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
          groupId: "jericho_cover",
        },
      ],
    },
  ],
};
const authoredOverlay = { ...SEED_OVERLAY, [JERICHO]: jerichoDeployEntry };

describe("Phase 1: freezeActionIds mints a deploy affordance per deployables[] entry", () => {
  test("a deploy-only system (Jericho) mints exactly one deploy id", () => {
    expect(grantedAffordanceKeys(spawn([JERICHO]).base.affordances)).toEqual([`${JERICHO}:0`]);
  });

  test("a deploy-only system (turret) mints exactly one deploy id", () => {
    expect(grantedAffordanceKeys(spawn([TURRET]).base.affordances)).toEqual([`${TURRET}:0`]);
  });

  // Superseding the "no double-mint" dedupe described in this file's header: a both-arrays system
  // mints BOTH its actions[] id AND an OFFSET deployable id — `:N` addresses a position in the
  // item's unified affordance space (`actions[]` first, then `deployables[]`), so the two ids are
  // distinct and each resolves to its own clause (`gatherActions`' `:N` indexing) rather than
  // colliding on the same overlay entry.
  test("OFFSET: a both-arrays system (Smoke) mints BOTH its actions[] id and its offset deployable id", () => {
    const ids = grantedAffordanceKeys(spawn([SMOKE]).base.affordances) ?? [];
    expect(ids).toEqual([`${SMOKE}:0`, `${SMOKE}:1`]); // :0 the authored "Smoke Grenade" throw; :1 the "Smoke Mine" deployable, offset past actions.length (1)
  });

  test("OFFSET: a both-arrays system (Hex) mints BOTH its actions[] id and its offset deployable id", () => {
    const ids = grantedAffordanceKeys(spawn([HEX]).base.affordances) ?? [];
    expect(ids).toEqual([`${HEX}:0`, `${HEX}:1`]);
  });
});

describe("Phase 1: enumerateActions surfaces the minted deploy row", () => {
  // `targeting: "sites"`: directed placement is atom-wide, so this is a multi-pick row (count 2)
  // like every other `deploy_object` carrier rather than a one-click auto-placed deploy. Intended,
  // not a regression.
  test("resolvable deploy row: deployable name + authored Quick cost + directed multi-pick targeting", () => {
    const rows = enumerateActions({ combatant: spawn([JERICHO]), compendium, overlay: authoredOverlay });
    const deploy = rows.find((r) => r.id === `${JERICHO}:0`);
    expect(deploy).toBeDefined();
    expect(deploy).toMatchObject({
      source: "granted",
      name: "Jericho Deployable Cover",
      sourceName: "Pattern-A Jericho Deployable Cover",
      cost: "Quick",
      resolvable: true,
      targeting: "sites",
    });
  });
});

describe("Phase 1: the universal-mint advisory guard is load-bearing", () => {
  test("an unauthored deploy row (no overlay entry) classifies advisory and displays the deployable name", () => {
    // SEED_OVERLAY carries no Jericho entry — the resolvable-derivation net that makes an
    // unauthored deployables[] system degrade to the "GM adjudicates" row rather than error.
    const rows = enumerateActions({ combatant: spawn([JERICHO]), compendium, overlay: SEED_OVERLAY });
    const deploy = rows.find((r) => r.id === `${JERICHO}:0`);
    expect(deploy).toBeDefined();
    expect(deploy!.resolvable).toBe(false);
    expect(deploy!.name).toBe("Jericho Deployable Cover");
  });

  test("an advisory deploy row CANNOT fire — resolveActivate refuses the unauthored id", () => {
    const state = arena(spawn([JERICHO]));
    const intent: RequestActivate = { type: "request_activate", actor: "c1", action: `${JERICHO}:0` };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow();
  });
});

describe("Phase 3: the browser cell-pick aim mode reads `targeting` off the overlay selector", () => {
  // The frontend `fireGranted` (`CombatWindows.tsx`) branches on this `targeting`: `"cell"` arms the
  // board-wide `activate_cell` aim so the next bare-cell click supplies `RequestActivate.site`; a
  // point-blanket `for_each origin:"site"` overlay (Smoke/HEX thrown to a cell) is exactly that case.
  // Read off the REAL shipped sidecar bodies (the exact `for_each origin:"site"` clause the rail resolves).
  const siteOverlay = { ...SEED_OVERLAY, [SMOKE]: loadShipped(SMOKE), [HEX]: loadShipped(HEX) };

  test("Smoke's throw row classifies targeting: 'cell' (for_each origin:site)", () => {
    const rows = enumerateActions({ combatant: spawn([SMOKE]), compendium, overlay: siteOverlay });
    const throwRow = rows.find((r) => r.id === `${SMOKE}:0`);
    expect(throwRow).toBeDefined();
    expect(throwRow!.resolvable).toBe(true);
    expect(throwRow!.targeting).toBe("cell");
  });

  test("Hex's throw row classifies targeting: 'cell' (for_each origin:site)", () => {
    const rows = enumerateActions({ combatant: spawn([HEX]), compendium, overlay: siteOverlay });
    const throwRow = rows.find((r) => r.id === `${HEX}:0`);
    expect(throwRow).toBeDefined();
    expect(throwRow!.resolvable).toBe(true);
    expect(throwRow!.targeting).toBe("cell");
  });

  test("Jericho's adjacent-placement deploy row is a directed multi-pick, NOT cell-targeted (`jericho-directed-placement` D8)", () => {
    const rows = enumerateActions({ combatant: spawn([JERICHO]), compendium, overlay: authoredOverlay });
    const deploy = rows.find((r) => r.id === `${JERICHO}:0`);
    expect(deploy).toBeDefined();
    expect(deploy!.targeting).not.toBe("cell");
    expect(deploy!.targeting).toBe("sites");
  });
});

/**
 * The REAL client-side sidecar-overlay merge. Every test above this point proves the
 * classification MECHANISM against a hand-injected/`loadShipped`-single-entry overlay — exactly
 * the "mechanized ≠ reachable" trap a browser e2e session tripped: the BROWSER derives
 * `resolvable` off `enumerateActions({ ..., overlay })` with NO overlay argument, silently
 * defaulting to bare `SEED_OVERLAY` (no deployables), because the client had no way to load the
 * pack sidecar the server merges in. `frontend/src/lib/compendium.ts`'s `useCompendium` fetches
 * every world sidecar pack (`fetchWorldSidecars`) and runs it through the SAME
 * `parseSidecar`/`loadSidecarChain`/`mergeOverlays(SEED_OVERLAY, ...)` pipeline `WorldRooms.boot`
 * runs server-side (`backend/src/world/rooms.ts`). This block reproduces that EXACT client-side
 * merge — reading the real `packs/core-rulebook/sidecar/` directory tree (the same files a booted
 * server validates and serves over `/api/world/sidecars`) rather than injecting a single
 * hand-picked overlay entry — so a green result here proves the real browser code path, not just
 * the mechanism.
 */
describe("Phase 4: the real client-side sidecar-overlay merge (the actual browser reachability path)", () => {
  /**
   * Build the `SidecarFiles` map exactly as the browser now builds it: fetch every world sidecar's
   * `manifest.json` + `overlay/<slug>.json` files (plain JSON text, per `WORLD_SIDECARS_PATH`'s
   * response shape) and hand them to `parseSidecar`. Reading the real on-disk tree with sync `fs`
   * calls is fine here (test code, not the frontend bundle) — it's standing in for the fetch.
   */
  function realSidecarFiles(): SidecarFiles {
    const root = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar");
    const files: SidecarFiles = { "manifest.json": readFileSync(join(root, "manifest.json"), "utf8") };
    for (const name of readdirSync(join(root, "overlay"))) {
      if (name.endsWith(".json")) files[`overlay/${name}`] = readFileSync(join(root, "overlay", name), "utf8");
    }
    return files;
  }

  // The REAL merged overlay a browser tab now builds at app-load: SEED_OVERLAY + every validated
  // world sidecar pack (here, the one shipped `core-rulebook` sidecar) — `loadSidecarChain` takes
  // the chain of every world sidecar (a world may install several); a single-pack world is a
  // one-element chain.
  const realOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(realSidecarFiles())]));

  test("Jericho's deploy row classifies resolvable:true + targeting:'sites' through the REAL merged overlay (`jericho-directed-placement` D8)", () => {
    const rows = enumerateActions({ combatant: spawn([JERICHO]), compendium, overlay: realOverlay });
    const deploy = rows.find((r) => r.id === `${JERICHO}:0`);
    expect(deploy).toBeDefined();
    expect(deploy!.resolvable).toBe(true);
    expect(deploy!.targeting).not.toBe("cell");
    expect(deploy!.targeting).toBe("sites");
  });

  // Turret's shipped one-click deploy is a 1-pick directed placement here — intended; do not
  // "restore" `"self"`.
  test("Turret's deploy row classifies resolvable:true + targeting:'sites' through the REAL merged overlay (`jericho-directed-placement` D8 — converts from its old one-click `self`)", () => {
    const rows = enumerateActions({ combatant: spawn([TURRET]), compendium, overlay: realOverlay });
    const deploy = rows.find((r) => r.id === `${TURRET}:0`);
    expect(deploy).toBeDefined();
    expect(deploy!.resolvable).toBe(true);
    expect(deploy!.targeting).toBe("sites");
  });

  test("Smoke's throw row classifies resolvable:true + targeting:'cell' through the REAL merged overlay", () => {
    const rows = enumerateActions({ combatant: spawn([SMOKE]), compendium, overlay: realOverlay });
    const throwRow = rows.find((r) => r.id === `${SMOKE}:0`);
    expect(throwRow).toBeDefined();
    expect(throwRow!.resolvable).toBe(true);
    expect(throwRow!.targeting).toBe("cell");
  });

  test("Hex's throw row classifies resolvable:true + targeting:'cell' through the REAL merged overlay", () => {
    const rows = enumerateActions({ combatant: spawn([HEX]), compendium, overlay: realOverlay });
    const throwRow = rows.find((r) => r.id === `${HEX}:0`);
    expect(throwRow).toBeDefined();
    expect(throwRow!.resolvable).toBe(true);
    expect(throwRow!.targeting).toBe("cell");
  });

  // HEX's mine clause is authored. This is the REAL-sidecar, REAL-atom counterpart to the
  // fixture-tier proof `loader.test.ts` already carries.
  test("Hex's mine row (`:1`) classifies resolvable:true + targeting:'sites' through the REAL merged overlay (D6, a 1-pick directed placement)", () => {
    const rows = enumerateActions({ combatant: spawn([HEX]), compendium, overlay: realOverlay });
    const mineRow = rows.find((r) => r.id === `${HEX}:1`);
    expect(mineRow).toBeDefined();
    expect(mineRow!.name).toBe("Explosive Mine");
    expect(mineRow!.sourceName).toBe("Pattern-B HEX Charges");
    expect(mineRow!.resolvable).toBe(true);
    expect(mineRow!.targeting).toBe("sites");
  });

  describe("row separation, BOTH directions, against the REAL shipped sidecar (1.9 — rot-check 5's `gatherActions` :N indexing)", () => {
    function npc(id: string, pos: ReturnType<typeof squareCell>): Combatant {
      return {
        id,
        kind: "mech",
        name: id,
        base: { allegiance: "npc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
        current: { hp: 10, heat: 0 },
        statuses: [],
        pos,
      };
    }

    function twoActorArena(deployer: Combatant, bystander: Combatant): EncounterState {
      let state = emptyEncounter("enc", "Arena");
      state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: deployer })).state;
      state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: bystander })).state;
      return state;
    }

    // Every intent below carries BOTH a `site` (the grenade blast's origin, with a bystander
    // sitting exactly on it) AND a `sites` pick (a legal mine placement) — regardless of
    // which row is actually fired. That is what makes the negative half of each test a real
    // discriminator rather than a vacuous one: if `gatherActions` ever regressed to firing
    // BOTH clauses for a composite id, the OTHER clause's steps would have everything they
    // need to actually produce output (a target in blast, a legal site to deploy to) — so
    // their absence here is genuine proof of separation, not an artifact of missing inputs.
    const HEX_CARRIER = { ...spawn([HEX]), pos: squareCell(0, 0) };
    const BLAST_ORIGIN = squareCell(5, 5);
    const MINE_SITE = squareCell(1, 0); // adjacent + free to the carrier at (0,0)

    test("firing the mine row (:1) deploys a mine and does NOT resolve the grenade's blast, even with a bystander sitting in Blast 1 of the (unused) `site`", () => {
      const state = twoActorArena(HEX_CARRIER, npc("BYSTANDER", BLAST_ORIGIN));
      const intent: RequestActivate = {
        type: "request_activate",
        actor: HEX_CARRIER.id,
        action: `${HEX}:1`,
        site: BLAST_ORIGIN,
        sites: [MINE_SITE],
      };
      const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: realOverlay } });
      if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

      const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
      expect(spawned).toHaveLength(1);
      expect(spawned[0]!.combatant.mineProfile?.damage).toEqual({ count: 2, sides: 6 });

      // The bystander sitting exactly on `site` took NO save/damage — the grenade clause
      // never ran off the mine row, even though a target for it was right there.
      expect(r.steps.some((s) => s.op === "save")).toBe(false);
      expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false);
    });

    test("firing the grenade row (:0) resolves the blast and does NOT deploy a mine, even with a legal `sites` pick supplied on the same intent", () => {
      const state = twoActorArena(HEX_CARRIER, npc("BYSTANDER", BLAST_ORIGIN));
      const intent: RequestActivate = {
        type: "request_activate",
        actor: HEX_CARRIER.id,
        action: `${HEX}:0`,
        site: BLAST_ORIGIN,
        sites: [MINE_SITE],
      };
      const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([10, 4])), effects: { overlay: realOverlay } });
      if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

      expect(r.steps.some((s) => s.op === "save")).toBe(true);
      expect(r.steps.some((s) => s.op === "hp_delta")).toBe(true);

      // No mine deployed off the grenade row, even though a legal `sites` pick was right
      // there for the mine clause to consume if it leaked through.
      expect(r.steps.filter((s) => s.op === "spawn_object")).toHaveLength(0);
    });
  });

  // The load-bearing advisory guard, RE-PROVEN against the REAL merged overlay (not SEED_OVERLAY
  // alone, and not a synthetic id) — a genuinely unauthored `deployables[]` system must still
  // degrade to advisory even once the real pack sidecar is folded in. `ms_aegis_shield_generator`
  // (IPS-N, LL2) is a real, out-of-v1-scope licensed deployable: deploy-only (0 `actions[]`, 1
  // `deployables[]`, exactly Jericho/turret's shape) and, verified above, carries NO
  // `packs/core-rulebook/sidecar/overlay/*.json` entry — the universal mint (`freezeActionIds`)
  // still surfaces its deploy row, so this is the real, live "unauthored deployable" case the
  // guard exists for, not a hand-picked stand-in id.
  const AEGIS = "ms_aegis_shield_generator";

  test("an unauthored real licensed deployable (Aegis Shield Generator) still classifies advisory through the REAL merged overlay", () => {
    const ids = grantedAffordanceKeys(spawn([AEGIS]).base.affordances) ?? [];
    expect(ids).toEqual([`${AEGIS}:0`]); // universal mint still surfaces the row
    const rows = enumerateActions({ combatant: spawn([AEGIS]), compendium, overlay: realOverlay });
    const deploy = rows.find((r) => r.id === `${AEGIS}:0`);
    expect(deploy).toBeDefined();
    expect(deploy!.resolvable).toBe(false); // no overlay entry for it in the real shipped sidecar
  });

  test("that advisory row CANNOT fire — resolveActivate refuses it against the REAL merged overlay", () => {
    const state = arena(spawn([AEGIS]));
    const intent: RequestActivate = { type: "request_activate", actor: "c1", action: `${AEGIS}:0` };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: realOverlay } }),
    ).toThrow();
  });

  // The Smoke Mine's `deploy_mine` clause is authored (entry module + built sidecar + entry test), so
  // these two tests assert the resolved reality rather than the unauthored-advisory shape a
  // clause-less row degrades to. Coverage is inverted, not deleted: a regression back to an
  // unauthored/mis-indexed clause 1 would show up here as a `resolvable:false` row or a throw.
  test("the now-authored Smoke Mine row (`:1`) classifies resolvable:true + targeting:'sites' through the REAL merged overlay (D6, a 1-pick directed placement)", () => {
    const rows = enumerateActions({ combatant: spawn([SMOKE]), compendium, overlay: realOverlay });
    const mineRow = rows.find((r) => r.id === `${SMOKE}:1`);
    expect(mineRow).toBeDefined();
    // It renders as ITS OWN row — the real RAW "Smoke Mine" name/blurb off `deployables[0]`,
    // distinct from "Smoke Grenade" — via `lookupDeployable`'s offset subtraction, not a
    // duplicate of the grenade row.
    expect(mineRow!.name).toBe("Smoke Mine");
    expect(mineRow!.sourceName).toBe("Pattern-A Smoke Charges");
    // `gatherActions` finds a REAL clause at index 1 ⇒ resolvable, not advisory.
    expect(mineRow!.resolvable).toBe(true);
    expect(mineRow!.targeting).toBe("sites");
    // It shares Smoke Charges' `Limited 3` pool with the grenade row.
    expect(findAffordance(spawn([SMOKE]).base.affordances, `${SMOKE}:1`)?.limited).toMatchObject({ pool: SMOKE });
  });

  describe("Smoke's row separation, BOTH directions, against the REAL shipped sidecar (deployable-mine-affordances 2.4 — mirrors HEX's 1.9 proof above)", () => {
    // Same adversarial-input shape as HEX's own row-separation block above: every intent below
    // carries BOTH a `site` (the grenade's origin, with a bystander sitting exactly on it) AND a
    // `sites` pick (a legal mine placement), regardless of which row actually fires — so the
    // absent clause's steps are genuine proof of separation, not an artifact of missing inputs.
    const SMOKE_CARRIER = { ...spawn([SMOKE]), pos: squareCell(0, 0) };
    const BLAST_ORIGIN = squareCell(5, 5);
    const MINE_SITE = squareCell(1, 0); // adjacent + free to the carrier at (0,0)

    function npc(id: string, pos: ReturnType<typeof squareCell>): Combatant {
      return {
        id,
        kind: "mech",
        name: id,
        base: { allegiance: "npc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
        current: { hp: 10, heat: 0 },
        statuses: [],
        pos,
      };
    }

    function twoActorArena(deployer: Combatant, bystander: Combatant): EncounterState {
      let state = emptyEncounter("enc", "Arena");
      state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: deployer })).state;
      state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: bystander })).state;
      return state;
    }

    test("firing the mine row (:1) deploys a REAL, damageless Smoke Mine and does NOT create the grenade's area, even with a bystander sitting on the (unused) `site`", () => {
      const state = twoActorArena(SMOKE_CARRIER, npc("BYSTANDER", BLAST_ORIGIN));
      const intent: RequestActivate = {
        type: "request_activate",
        actor: SMOKE_CARRIER.id,
        action: `${SMOKE}:1`,
        site: BLAST_ORIGIN,
        sites: [MINE_SITE],
      };
      const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: realOverlay } });
      if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

      const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
      expect(spawned).toHaveLength(1);
      expect(spawned[0]!.combatant.mineProfile).toMatchObject({ burstRadius: 3, trigger: "ally", areaGrants: "soft_cover" });
      expect(spawned[0]!.combatant.mineProfile).not.toHaveProperty("damage");

      // The grenade clause never ran off the mine row, even though its `site` was right there.
      expect(r.steps.some((s) => s.op === "area_add")).toBe(false);
    });

    test("firing the grenade row (:0) creates the area and does NOT deploy a mine, even with a legal `sites` pick supplied on the same intent", () => {
      const state = twoActorArena(SMOKE_CARRIER, npc("BYSTANDER", BLAST_ORIGIN));
      const intent: RequestActivate = {
        type: "request_activate",
        actor: SMOKE_CARRIER.id,
        action: `${SMOKE}:0`,
        site: BLAST_ORIGIN,
        sites: [MINE_SITE],
      };
      const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: realOverlay } });
      if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

      expect(r.steps.some((s) => s.op === "area_add")).toBe(true);

      // No mine deployed off the grenade row, even though a legal `sites` pick was right there
      // for the mine clause to consume if it leaked through.
      expect(r.steps.filter((s) => s.op === "spawn_object")).toHaveLength(0);
    });
  });

  test("meanwhile Smoke's grenade row (`:0`) is UNCHANGED — still resolvable, still its own clause, unaffected by the sibling mine row's presence", () => {
    const rows = enumerateActions({ combatant: spawn([SMOKE]), compendium, overlay: realOverlay });
    const grenadeRow = rows.find((r) => r.id === `${SMOKE}:0`);
    expect(grenadeRow).toBeDefined();
    expect(grenadeRow!.name).toBe("Smoke Grenade");
    expect(grenadeRow!.resolvable).toBe(true);
  });
});

/**
 * `pg_thermite_charge` reaches the bar off a REAL on-foot pilot carrier, through BOTH the paths
 * that freeze a pilot's `base.affordances`: a direct `spawnPilot` deploy, and a
 * Dismount/Eject-minted pilot (`spawnDismountedPilot`, which reads the SAME two helpers off a
 * mech's frozen `pilotBlock` — a different code path onto the same block). This is a
 * dismount-first RAW feature, and the dismount path is the one the table actually uses.
 *
 * `pg_thermite_charge` (`reference/lancer-data/lib/pilot_gear.json`) carries ZERO top-level
 * `actions[]` and ONE `deployables[0]` ("Thermite Charge", `tg_limited val 1`) — the exact shape
 * `freezePilotGearActionIds`/`freezePilotGearActionCaps` bail out on entirely without a
 * deployables arm (`if (!item || !Array.isArray(item.actions)) continue`), minting no row at all.
 *
 * The row's own `deploy_mine` clause is authored, so the display test below asserts the row IS
 * resolvable — a directed-placement, mine-adjacency-excluded, Quick-cost row, same shape as the
 * shipped HEX/Smoke mine rows. The mint/cap/anti-forgery tests never read the overlay at all.
 */
describe("thermite-charge-deploy-path Phase 1: pg_thermite_charge reaches the bar (pilot-gear deployables[] offset mint)", () => {
  const THERMITE = "pg_thermite_charge";
  const THERMITE_ID = `${THERMITE}:0`;

  // The REAL client/server merged overlay, loaded exactly as the Phase 4 block above does —
  // thermite's own entry is still `{"effects": []}`, so a green result here proves the row is
  // correctly named and advisory off the REAL shipped pack, not a hand-injected fixture.
  const sidecarRoot = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar");
  const sidecarFiles: SidecarFiles = { "manifest.json": readFileSync(join(sidecarRoot, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(sidecarRoot, "overlay"))) {
    if (name.endsWith(".json")) sidecarFiles[`overlay/${name}`] = readFileSync(join(sidecarRoot, "overlay", name), "utf8");
  }
  const realOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(sidecarFiles)]));

  function pilotWithGear(gearIds: string[]): PilotData {
    return {
      id: "wp1",
      callsign: "WARBLER",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
      skills: {},
      talents: {},
      licenses: [],
      coreBonuses: [],
      gear: gearIds,
      printedMechs: {},
      mechs: [
        {
          id: "wm1",
          name: "Everest One",
          frameId: EVEREST,
          activeLoadoutIndex: 0,
          loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [] }],
        },
      ],
      owner: "actor-1",
    };
  }

  /** Direct on-foot deploy — `spawnPilot`, no mech (the plain GM drop). */
  function directPilot(): Combatant {
    const r = spawnPilot({ combatantId: "warbler", pilotData: pilotWithGear([THERMITE]), compendium });
    if (!r.ok) throw new Error(`spawnPilot failed: ${r.error}`);
    return r.value;
  }

  /** Dismount/Eject-minted on-foot pilot: the mech spawn freezes `pilotBlock` (via
   * `freezePilotBlock`, which calls the SAME two helpers `spawnPilot` calls), then
   * `spawnDismountedPilot` mints the on-foot combatant purely from that frozen snapshot — no
   * roster/compendium re-read, per `pilotBridge.ts`'s own doc. */
  function dismountedPilot(): Combatant {
    const mechR = spawnMech({ combatantId: "warbler-mech", pilotData: pilotWithGear([THERMITE]), mechIdx: 0, compendium });
    if (!mechR.ok) throw new Error(`spawnMech failed: ${mechR.error}`);
    return spawnDismountedPilot(mechR.value, "warbler-pilot", squareCell(1, 0));
  }

  describe.each([
    ["direct spawnPilot", directPilot],
    ["Dismount/Eject-minted (spawnDismountedPilot)", dismountedPilot],
  ] as const)("%s", (_label, spawnFn) => {
    test("mint: freezes the composite deploy id off the item's sole deployables[0] entry (zero actions[])", () => {
      expect(grantedAffordanceKeys(spawnFn().base.affordances)).toEqual([THERMITE_ID]);
    });

    test("charge pool: freezes the item-level Limited 1 as a {max:1} Limited pool on that same id", () => {
      expect(findAffordance(spawnFn().base.affordances, THERMITE_ID)?.limited).toEqual({ max: 1 });
    });

    test("display: enumerateActions renders 'Thermite Charge' (not the raw composite id `pg_thermite_charge:0` at cost `Granted`), RESOLVABLE off the REAL shipped overlay (Phase 2.2's authored clause)", () => {
      const rows = enumerateActions({ combatant: spawnFn(), compendium, overlay: realOverlay });
      const row = rows.find((r) => r.id === THERMITE_ID);
      expect(row).toBeDefined();
      expect(row).toMatchObject({
        source: "granted",
        name: "Thermite Charge",
        resolvable: true,
        cost: "Quick",
        targeting: "sites",
        sites: { count: 1, size: 1, mine: true },
      });
    });

    test("exactly one granted row is minted — thermite has zero actions[] to also mint from, so no double-mint/duplicate", () => {
      const rows = enumerateActions({ combatant: spawnFn(), compendium, overlay: realOverlay });
      expect(rows.filter((r) => r.id.startsWith(THERMITE))).toHaveLength(1);
    });

    test("anti-forgery wall follows the mint automatically (decisions/0143): isActivateActionLegal admits the minted id and refuses an un-minted sibling index", () => {
      let state = emptyEncounter("enc", "Arena");
      const c = spawnFn();
      state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...c, pos: squareCell(0, 0) } })).state;
      expect(isActivateActionLegal({ state, actorId: c.id, queriedId: THERMITE_ID, overlay: realOverlay })).toBe(true);
      expect(isActivateActionLegal({ state, actorId: c.id, queriedId: `${THERMITE}:1`, overlay: realOverlay })).toBe(false);
    });
  });
});

/**
 * The **thrown-deployable reach gate**. RAW gives both charge systems a
 * throw range — "Throw a Smoke Grenade **within Range 5**" / "Throw a Frag Grenade within Range 5"
 * (`actions[0].range` = `[Range 5, Blast N]`) — but nothing carried that number past the compendium:
 * the descriptor dropped it, `base` never froze it, and `resolveActivate`'s own comment declared
 * site range "GM-adjudicated and not gated here". A charge could therefore be thrown to any cell on
 * the board, and the browser had no reach to wash.
 *
 * These pin the whole chain off the REAL shipped data (no hand-authored range fixture): the RAW
 * record → the spawn freeze → the enumerated descriptor → the room-tier gate's accept/reject.
 */
describe("thrown deployables enforce their RAW throw range", () => {
  // Same real on-disk sidecar the Phase-4 block reads (its helper is scoped to that describe).
  const sidecarRoot = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar");
  const sidecarFiles: SidecarFiles = { "manifest.json": readFileSync(join(sidecarRoot, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(sidecarRoot, "overlay"))) {
    if (name.endsWith(".json")) sidecarFiles[`overlay/${name}`] = readFileSync(join(sidecarRoot, "overlay", name), "utf8");
  }
  const realOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(sidecarFiles)]));

  test("spawn freezes the RAW Range 5 onto base.actionRanges for both charge systems", () => {
    for (const sys of [SMOKE, HEX]) {
      const ranges = spawn([sys]).base.actionRanges ?? {};
      expect(ranges[`${sys}:0`]).toContainEqual({ kind: "range", val: 5 });
    }
  });

  test("a deploy-only system (Jericho) freezes NO reach — absent means ungated, never an empty array", () => {
    const base = spawn([JERICHO]).base;
    expect(base.actionRanges?.[`${JERICHO}:0`]).toBeUndefined();
  });

  test("the enumerated descriptor carries the same reach the freeze did", () => {
    const rows = enumerateActions({ combatant: spawn([SMOKE]), compendium, overlay: realOverlay });
    const throwRow = rows.find((r) => r.id === `${SMOKE}:0`);
    expect(throwRow!.range).toContainEqual({ kind: "range", val: 5 });
  });

  // The wall itself. The thrower sits at (0,0) (`arena`), so (0,5) is exactly at reach and (0,9) is
  // well outside it — the case that silently resolved before this gate existed.
  test("a site inside Range 5 is accepted, and one outside it is REJECTED", () => {
    const state = arena(spawn([SMOKE]));
    const inRange = checkActivateSiteRange({ state, actor: "c1", action: `${SMOKE}:0`, site: squareCell(0, 5) });
    expect(inRange.ok).toBe(true);

    const outOfRange = checkActivateSiteRange({ state, actor: "c1", action: `${SMOKE}:0`, site: squareCell(0, 9) });
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.error).toContain("outside");
  });

  // The carve-out: a Jericho deploy declares no reach, so the same gate must stand down rather than
  // reject — otherwise adding the wall would break every deploy-only row on the bar.
  test("an action with no frozen reach is ungated at any distance", () => {
    const state = arena(spawn([JERICHO]));
    const far = checkActivateSiteRange({ state, actor: "c1", action: `${JERICHO}:0`, site: squareCell(0, 40) });
    expect(far.ok).toBe(true);
  });
});
