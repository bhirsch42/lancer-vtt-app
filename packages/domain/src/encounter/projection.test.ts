/**
 * Projection tests — fog-of-war, the field-redaction matrix, and Recon's True-CZ
 * concealment. Covers the `visibleTo` predicate matrix (GM / owner / other-player), the
 * `projectEncounterFor` broadcast-time view (dropped combatants, scrubbed `order` +
 * activation per-unit records, the redacted `sitrep`), projection idempotence, and the
 * no-concealed-combatants/no-redaction identity guarantee that keeps every other suite
 * green.
 */
import { describe, expect, test } from "bun:test";
import { projectCombatantFor, visibleTo, projectEncounterFor, omissionTriggered } from "./projection";
import type { HpHiddenCombatant, ProjectedCombatant } from "./projection";
import { applyEncounter } from "./reducer";
import { unwrap } from "@lancer-vtt/shared";
import { emptyEncounter } from "./migrate";
import { controlsCombatant, hasFullView } from "./types";
import type { Combatant, DisclosureLevel, EncounterState, SitrepConfig, StatusInstance } from "./types";
import type { ResolvedStep } from "./steps";

const GM = "gm";
const OWNER = "p-owner";
const OTHER = "p-other";

function mech(
  id: string,
  opts: { controllerSlotId?: string | null; concealed?: boolean; statuses?: StatusInstance[] } = {},
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp: 10, heat: 0 },
    statuses: opts.statuses ?? [],
    concealed: opts.concealed ?? false,
    controllerSlotId: opts.controllerSlotId ?? null,
  };
}

const HIDDEN: StatusInstance = { name: "Hidden", expiry: { kind: "until_removed" } };

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return s;
}

describe("visibleTo — the predicate matrix", () => {
  test("GM sees a concealed combatant", () => {
    const s = arena(mech("A", { concealed: true }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "gm", state: s })).toBe(true);
  });

  test("the owner sees its OWN concealed combatant", () => {
    const s = arena(mech("A", { controllerSlotId: OWNER, concealed: true }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OWNER, role: "player", state: s })).toBe(true);
  });

  test("another player does NOT see a concealed combatant, even one it doesn't own", () => {
    const s = arena(mech("A", { controllerSlotId: OWNER, concealed: true }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s })).toBe(false);
  });

  test("another player DOES see a non-concealed combatant it doesn't own", () => {
    const s = arena(mech("A", { controllerSlotId: OWNER, concealed: false }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s })).toBe(true);
  });

  test("a viewer with no slot (null) sees a non-concealed combatant", () => {
    const s = arena(mech("A"));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: null, role: "player", state: s })).toBe(true);
  });

  test("a viewer with no slot (null) does NOT see a concealed combatant", () => {
    const s = arena(mech("A", { concealed: true }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: null, role: "player", state: s })).toBe(false);
  });

  test("an unauthenticated actor (undefined role) is treated as a non-GM player", () => {
    const s = arena(mech("A", { concealed: true }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: null, role: undefined, state: s })).toBe(false);
  });
});

// ── RAW Hidden never omits (decisions/0188, superseding decisions/0092) ─────────────
// HIDDEN takes away targeting, not knowledge: a born-Hidden enemy is on every player's wire
// at its exact position from spawn. Only `concealed` omits.

describe("visibleTo — RAW Hidden stays on the board (decisions/0188)", () => {
  test("a born-Hidden enemy is visible to another player", () => {
    const s = arena(mech("A", { statuses: [HIDDEN] }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s })).toBe(true);
  });

  test("an enemy that Hides mid-combat stays visible, and so does a re-hide after a reveal", () => {
    let s = arena(mech("A"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: GM, combatantId: "A", status: "Hidden" })).state;
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s })).toBe(true);
    s = unwrap(applyEncounter(s, { type: "remove_status", actorId: GM, combatantId: "A", status: "Hidden" })).state;
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: GM, combatantId: "A", status: "Hidden" })).state;
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s })).toBe(true);
  });

  test("concealed still omits a Hidden unit: the GM's tool for a genuinely unknown ambusher", () => {
    const s = arena(mech("A", { concealed: true, statuses: [HIDDEN] }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s })).toBe(false);
  });
});

// ── The extracted audience-less core (`hidden-visibility-predicate-drift`). `visibleTo` above
// is this predicate plus the GM/controllers audience; `encounterRoom.ts`'s `feedOmitted` is this
// predicate plus an existence check. These cases pin the CORE, so a change to the trigger has
// exactly one place to be wrong.

describe("omissionTriggered — the shared unit-omission trigger", () => {
  test("a plain combatant does not trigger omission", () => {
    const s = arena(mech("A"));
    expect(omissionTriggered(s.combatants.A!)).toBe(false);
  });

  test("concealed triggers omission", () => {
    const s = arena(mech("A", { concealed: true }));
    expect(omissionTriggered(s.combatants.A!)).toBe(true);
  });

  test("RAW Hidden does not trigger omission, born-Hidden or hand-built", () => {
    expect(omissionTriggered(arena(mech("A", { statuses: [HIDDEN] })).combatants.A!)).toBe(false);
    expect(omissionTriggered(mech("A", { statuses: [HIDDEN] }))).toBe(false);
  });

  test("the core is audience-LESS: a controller's own concealed unit still triggers it", () => {
    // The GM/controllers exemptions are `visibleTo`'s audience layer, NOT part of the core —
    // which is exactly why `feedOmitted` can consume the core without inheriting them. Same
    // combatant, opposite answers, and that difference is the whole design.
    const s = arena(mech("A", { controllerSlotId: OWNER, concealed: true }));
    expect(omissionTriggered(s.combatants.A!)).toBe(true);
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OWNER, role: "player", state: s })).toBe(true);
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: GM, role: "gm", state: s })).toBe(true);
  });
});

describe("Hidden reveal undo is byte-identical", () => {
  test("domain path: undo of remove_status restores the born-Hidden spawn exactly", () => {
    const s0 = arena(mech("A", { statuses: [HIDDEN] }));
    const r = unwrap(applyEncounter(s0, { type: "remove_status", actorId: GM, combatantId: "A", status: "Hidden" }));
    expect(unwrap(applyEncounter(r.state, r.inverse)).state).toEqual(s0);
  });

  test("atom path: undo of an apply_resolved status_remove restores the born-Hidden spawn exactly", () => {
    const s0 = arena(mech("A", { statuses: [HIDDEN] }));
    const steps: ResolvedStep[] = [{ op: "status_remove", target: "A", status: "Hidden" }];
    const r = unwrap(applyEncounter(s0, { type: "apply_resolved", actorId: GM, steps }));
    expect(unwrap(applyEncounter(r.state, r.inverse)).state).toEqual(s0);
  });
});

describe("projectEncounterFor — a born-Hidden enemy ships to every player", () => {
  test("present in combatants + order for another player, with its HIDDEN status", () => {
    const s = arena(mech("A", { statuses: [HIDDEN] }), mech("B"));
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected.combatants.A).toEqual(s.combatants.A);
    expect(projected.combatants.A!.statuses.some((st) => st.name === "Hidden")).toBe(true);
    expect(projected.order).toContain("A");
    expect(projectEncounterFor(s, GM, "gm")).toBe(s);
  });
});

describe("projectEncounterFor — GM/identity projection is pure identity", () => {
  test("returns the EXACT same state reference for a GM viewer, concealed combatants and all", () => {
    const s = arena(mech("A", { concealed: true }), mech("B"));
    expect(projectEncounterFor(s, GM, "gm")).toBe(s);
  });
});

describe("projectEncounterFor — dropping concealed combatants", () => {
  test("a concealed combatant is absent from combatants + order for another player", () => {
    const s = arena(mech("A", { concealed: true }), mech("B"));
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected.combatants.A).toBeUndefined();
    expect(projected.order).not.toContain("A");
    expect(projected.combatants.B).toEqual(s.combatants.B);
    expect(projected.order).toContain("B");
  });

  test("the owner still sees its own concealed combatant", () => {
    const s = arena(mech("A", { controllerSlotId: OWNER, concealed: true }));
    const projected = projectEncounterFor(s, OWNER, "player");
    expect(projected.combatants.A).toEqual(s.combatants.A);
  });

  test("drones-and-mines D6: a hidden mine is absent from a non-owner/non-GM player's projected view", () => {
    const mine: Combatant = {
      id: "mine1",
      kind: "deployable",
      name: "Mine",
      base: {
        maxHp: 10,
        armor: 0,
        evasion: 5,
        edef: 0,
        speed: 0,
        size: 1,
        maxStructure: undefined,
        maxStress: undefined,
        // `capabilities-over-kinds` 2.4: a deployable is always NPC-side, even
        // player-deployed (mirrors `spawnObject`) — `controllerSlotId` below drives
        // visibility only, never side.
        allegiance: "npc",
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
      concealed: true, // spawnMine always deploys concealed: true.
      controllerSlotId: OWNER, // the deploying player's slot (D6 — a DIFFERENT namespace than mineProfile.deployedBy's combatant id).
      mineProfile: { armed: true, burstRadius: 1, damage: 5, damageType: "kinetic", deployedBy: "deployer-combatant" },
    };
    const s = arena(mine, mech("A", { controllerSlotId: OWNER }));
    // Every OTHER player (including an ally on the same controllerSlotId-less side) has it concealed.
    const projectedForOther = projectEncounterFor(s, OTHER, "player");
    expect(projectedForOther.combatants.mine1).toBeUndefined();
    expect(projectedForOther.order).not.toContain("mine1");
    // The deploying PLAYER sees its own mine — straight out of visibleTo's owner branch.
    const projectedForDeployer = projectEncounterFor(s, OWNER, "player");
    expect(projectedForDeployer.combatants.mine1).toEqual(s.combatants.mine1);
    // The GM always sees it.
    const projectedForGm = projectEncounterFor(s, GM, "gm");
    expect(projectedForGm.combatants.mine1).toEqual(s.combatants.mine1);
  });
});

describe("projectEncounterFor — activation scrub shape", () => {
  test("concealed ids are scrubbed from activated / reactionSlot / reactionUses / activationsUsed", () => {
    let s = arena(mech("A", { concealed: true }), mech("B"));
    // Drive A through activate→endTurn so it lands in `activated`, and stamp both a
    // reactionSlot + reactionUses entry directly (activation is an opaque state
    // machine at this layer; hand-shaping it here keeps this a pure projection unit
    // test rather than re-deriving the RAW activation sequence). `activationsUsed` is a
    // per-unit round tally, scrubbed the same id-keyed-map way as `reactionUses`.
    s = {
      ...s,
      activation: {
        ...s.activation,
        activated: ["A", "B"],
        reactionSlot: { A: 1, B: 1 },
        reactionUses: { A: { overwatch: 1 }, B: { overwatch: 1 } },
        activationsUsed: { A: 1, B: 2 },
      },
    };
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected.activation.activated).toEqual(["B"]);
    expect(projected.activation.reactionSlot).toEqual({ B: 1 });
    expect(projected.activation.reactionUses).toEqual({ B: { overwatch: 1 } });
    expect(projected.activation.activationsUsed).toEqual({ B: 2 });
  });

  test("activation is untouched when nothing is concealed", () => {
    let s = arena(mech("A"), mech("B"));
    s = {
      ...s,
      activation: { ...s.activation, activated: ["A"], reactionSlot: { A: 1 } },
    };
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected.activation).toEqual(s.activation);
  });
});

describe("projectEncounterFor — idempotence", () => {
  test("projecting a projection equals projecting once", () => {
    const s = arena(mech("A", { concealed: true }), mech("B", { controllerSlotId: OWNER, concealed: true }), mech("C"));
    const once = projectEncounterFor(s, OTHER, "player");
    // Feeding an already-projected state back in is an idempotence-only proof (`projectEncounterFor`'s
    // real callers always project the authoritative `EncounterState`, never a re-projection) — the
    // cast is honest about that.
    const twice = projectEncounterFor(once as EncounterState, OTHER, "player");
    expect(twice).toEqual(once);
  });

  test("idempotent for the owner's own view too", () => {
    const s = arena(mech("A", { controllerSlotId: OWNER, concealed: true }), mech("B", { concealed: true }));
    const once = projectEncounterFor(s, OWNER, "player");
    const twice = projectEncounterFor(once as EncounterState, OWNER, "player");
    expect(twice).toEqual(once);
  });
});

describe("projectEncounterFor — identity when there are NO concealed combatants", () => {
  test("returns the exact same state reference — invisible to every pre-fog-of-war suite", () => {
    const s = arena(mech("A"), mech("B", { controllerSlotId: OWNER }));
    expect(projectEncounterFor(s, OTHER, "player")).toBe(s);
    expect(projectEncounterFor(s, OWNER, "player")).toBe(s);
  });

  test("an empty encounter projects to itself", () => {
    const s = emptyEncounter("enc", "Empty");
    expect(projectEncounterFor(s, OTHER, "player")).toBe(s);
  });
});

// ── field-level redaction ─────────────────────────────────────────────────────────────

/** A fully-loaded hostile NPC — every KEEP/STRIP field the disclosure matrix cares about is populated. */
function hostileNpc(id: string, opts: { disclosure?: DisclosureLevel; concealed?: boolean } = {}): Combatant {
  return {
    id,
    kind: "npc",
    name: "Nelson the Sentinel",
    sourceRef: "npc_sentinel",
    tier: 2,
    templateIds: ["tmpl_veteran"],
    controllerSlotId: null,
    concealed: opts.concealed ?? false,
    pos: { grid: "square", x: 3, y: 4 },
    statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }],
    disclosure: opts.disclosure,
    base: {
      maxHp: 30,
      maxHeat: 8,
      armor: 2,
      evasion: 10,
      edef: 10,
      speed: 3,
      size: 1,
      saveTarget: 15,
      attackBonus: 3,
      sensors: 10,
      agility: 2,
      systems: 3,
      hull: 2,
      engineering: 1,
      maxStructure: 4,
      maxStress: 4,
      allegiance: "npc",
      weapons: [{
        id: "w_sentinel_rifle",
        name: "Sentinel Rifle",
        damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
        ap: false,
        overkill: false,
        reliable: 0,
      }],
      mounts: [{ type: "Main", slots: [{ weaponInstanceId: "0:0" }] }],
      equippedSystems: [{ id: "sys_shield", instanceId: "system:0", name: "Reactive Armor" }],
      npcFeatures: [{ name: "Overwatch Protocol", type: "Trait", effect: "Once per round…" }],
    },
    current: { hp: 22, heat: 3, structure: 4, stress: 4 },
  };
}

/**
 * Narrow a projection to its unmasked arms by `current`'s presence, the discriminator
 * `MaskedCombatant`'s doc names. A masked result fails here, loudly, rather than reading
 * `undefined` off a stripped field. `hp` stays unreadable on the result by type, because an
 * `HpHiddenCombatant` really lacks it; assert it with `toHaveProperty("hp", n)`.
 */
function unmaskedArm(p: ProjectedCombatant): Combatant | HpHiddenCombatant {
  if (!("current" in p)) throw new Error(`${p.id} projected to a masked tier`);
  return p;
}

function arenaWithShowHp(showEnemyHp: boolean, ...cs: Combatant[]): EncounterState {
  let s = arena(...cs);
  return { ...s, showEnemyHp };
}

describe("projectCombatantFor — GM/owner/ally identity (no redaction)", () => {
  test("GM sees an explicitly class-disclosed hostile untouched (reference-identity)", () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }));
    const projected = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: GM, role: "gm", state: s });
    expect(projected).toBe(s.combatants.N!);
  });

  test("the combatant's own controller sees it untouched even though it's npc-side + class-disclosed", () => {
    const npc = { ...hostileNpc("N", { disclosure: "class" }), controllerSlotId: OWNER };
    const s = arena(npc);
    const projected = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OWNER, role: "player", state: s });
    expect(projected).toBe(s.combatants.N!);
  });

  test("an ally (pc-side) is never redacted, even with an explicit disclosure field set on it", () => {
    // pc-side combatants are never the redaction target — disclosure on a pc-side
    // unit would be a no-op even if someone stamped it; the ally arm short-circuits first.
    const ally = { ...mech("A"), disclosure: "class" as DisclosureLevel };
    const s = arena(ally);
    const projected = projectCombatantFor({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s });
    expect(projected).toBe(s.combatants.A!);
  });

  test("a hostile with disclosure never explicitly set now masks to 'class' for a player (Phase 4.3's RAW default flip)", () => {
    // A never-`set_disclosure`d hostile is the COMMON case, and it defaults to the RAW-faithful
    // class/template floor for a player viewer, exactly as if the GM had explicitly disclosed it
    // at `"class"`.
    const s = arena(hostileNpc("N"));
    expect(s.combatants.N!.disclosure).toBeUndefined(); // the raw stored field is still genuinely unset
    const projected = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OTHER, role: "player", state: s });
    expect(projected).not.toBe(s.combatants.N!);
    expect(projected).toEqual({
      id: "N",
      kind: "npc",
      pos: { grid: "square", x: 3, y: 4 },
      sourceRef: "npc_sentinel",
      tier: 2,
      templateIds: ["tmpl_veteran"],
      name: "Nelson the Sentinel",
      controllerSlotId: null,
      concealed: false,
      statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }],
      disclosure: "class",
      base: { size: 1, allegiance: "npc" },
      redactedCounts: { weapons: 1, features: 1 },
    });
    // The GM's own view is untouched — identity, always (GM never sees the default flip either).
    expect(projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: GM, role: "gm", state: s })).toBe(s.combatants.N!);
  });
});

describe("projectCombatantFor — the class/loadout/full × {gm, owner, other-player} matrix", () => {
  const LEVELS: DisclosureLevel[] = ["class", "loadout", "full"];

  for (const level of LEVELS) {
    test(`level="${level}": GM identity, owner identity, other-player redacted per D6`, () => {
      const s = arena(hostileNpc("N", { disclosure: level }));
      const raw = s.combatants.N!;

      // GM — identity.
      expect(projectCombatantFor({ combatant: raw, viewerSlot: GM, role: "gm", state: s })).toBe(raw);

      // A player who happens to be this combatant's controller (edge case, but the owner
      // exemption fires regardless of allegiance) — identity.
      const owned = { ...raw, controllerSlotId: OWNER };
      expect(projectCombatantFor({ combatant: owned, viewerSlot: OWNER, role: "player", state: s })).toBe(owned);

      // Another player — redacted per the level (asserted in detail below); here just
      // confirm it's NOT reference-identical except for the "full" + showEnemyHp-on case.
      const projected = projectCombatantFor({ combatant: raw, viewerSlot: OTHER, role: "player", state: s });
      if (level === "full") {
        // default showEnemyHp is false ⇒ redacted (HP hidden), not reference-identical.
        expect(projected).not.toBe(raw);
      } else {
        expect(projected).not.toBe(raw);
      }
    });
  }

  test('level="class": exact kept/stripped field set', () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }));
    const projected = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OTHER, role: "player", state: s });
    expect(projected).toEqual({
      id: "N",
      kind: "npc",
      pos: { grid: "square", x: 3, y: 4 },
      sourceRef: "npc_sentinel",
      tier: 2,
      templateIds: ["tmpl_veteran"],
      name: "Nelson the Sentinel",
      controllerSlotId: null,
      concealed: false,
      statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }],
      disclosure: "class",
      base: { size: 1, allegiance: "npc" },
      // The deliberate one-field widening of this masking function. `hostileNpc`'s fixture
      // carries one frozen weapon and one npcFeature.
      redactedCounts: { weapons: 1, features: 1 },
    });
    // Explicitly confirm the stat/loadout/current fields are ABSENT, not nulled.
    expect("maxHp" in (projected as { base: object }).base).toBe(false);
    expect("weapons" in (projected as { base: object }).base).toBe(false);
    expect("current" in projected).toBe(false);
  });

  test('level="class": redactedCounts is 0/0 for a weaponless, featureless hostile — not a truthy-only path', () => {
    const bare = arena(hostileNpc("N", { disclosure: "class" }));
    const stripped: Combatant = {
      ...bare.combatants.N!,
      base: { ...bare.combatants.N!.base, weapons: undefined, npcFeatures: undefined },
    };
    const s = { ...bare, combatants: { ...bare.combatants, N: stripped } };
    const projected = projectCombatantFor({ combatant: stripped, viewerSlot: OTHER, role: "player", state: s });
    expect((projected as { redactedCounts: { weapons: number; features: number } }).redactedCounts).toEqual({
      weapons: 0,
      features: 0,
    });
  });

  test('level="loadout": exact kept/stripped field set — adds weapons/systems/mounts, still no stat block/current', () => {
    const s = arena(hostileNpc("N", { disclosure: "loadout" }));
    const projected = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OTHER, role: "player", state: s });
    expect(projected).toEqual({
      id: "N",
      kind: "npc",
      pos: { grid: "square", x: 3, y: 4 },
      sourceRef: "npc_sentinel",
      tier: 2,
      templateIds: ["tmpl_veteran"],
      name: "Nelson the Sentinel",
      controllerSlotId: null,
      concealed: false,
      statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }],
      disclosure: "loadout",
      base: {
        size: 1,
        allegiance: "npc",
        mounts: [{ type: "Main", slots: [{ weaponInstanceId: "0:0" }] }],
        equippedSystems: [{ id: "sys_shield", instanceId: "system:0", name: "Reactive Armor" }],
        weapons: [{
          id: "w_sentinel_rifle",
          name: "Sentinel Rifle",
          damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
          ap: false,
          overkill: false,
          reliable: 0,
        }],
        npcFeatures: [{ name: "Overwatch Protocol", type: "Trait", effect: "Once per round…" }],
      },
    });
    expect("maxHp" in (projected as { base: object }).base).toBe(false);
    expect("current" in projected).toBe(false);
    // Deliberately NOT carried at "loadout" — the real weapons/npcFeatures arrays are already
    // present in full at this tier, so a caller derives the same counts via `.length` directly;
    // see `ClassMaskedCombatant.redactedCounts`'s doc for the full reasoning.
    expect("redactedCounts" in projected).toBe(false);
  });

  test('level="full", showEnemyHp=false (default): base kept in full, current.hp absent', () => {
    const s = arena(hostileNpc("N", { disclosure: "full" }));
    expect(s.showEnemyHp).toBeUndefined(); // the field itself is inert/unset — default reads false
    const projected = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OTHER, role: "player", state: s });
    const raw = s.combatants.N!;
    expect(unmaskedArm(projected).base).toEqual(raw.base);
    expect("hp" in unmaskedArm(projected).current).toBe(false);
    expect(unmaskedArm(projected).current.heat).toBe(3);
    expect(unmaskedArm(projected).current.structure).toBe(4);
    expect(unmaskedArm(projected).current.stress).toBe(4);
    expect("disclosure" in (projected as object)).toBe(true); // still the raw `Combatant.disclosure` field, not a masked-tier tag conflict
  });

  test('level="full", showEnemyHp=true: identity — the fully-permissive shape is reachable', () => {
    const s = arenaWithShowHp(true, hostileNpc("N", { disclosure: "full" }));
    const raw = s.combatants.N!;
    const projected = projectCombatantFor({ combatant: raw, viewerSlot: OTHER, role: "player", state: s });
    expect(projected).toBe(raw);
    expect(unmaskedArm(projected).current).toHaveProperty("hp", 22);
  });

  test('level="full", showEnemyHp=false explicitly set false: still redacts (same as unset)', () => {
    const s = arenaWithShowHp(false, hostileNpc("N", { disclosure: "full" }));
    const projected = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OTHER, role: "player", state: s });
    expect("hp" in unmaskedArm(projected).current).toBe(false);
  });
});

/**
 * Per-combatant FIELD redaction is off the wire entirely — the client ships the full data and
 * displays only what has been revealed, so `projectEncounterFor` never calls
 * `projectCombatantFor`. These cases assert that: the full, unredacted combatant reaches a
 * non-owning/non-GM player, and — since nothing else in the encounter is concealed or
 * sitrep-redacted — the WHOLE projected state comes back reference-identical to the source
 * `state` (the identity short-circuit `projectEncounterFor`'s own doc describes). The other
 * axes (omission/sitrep/event filtering) are untouched — see the sibling describe blocks above
 * and below this one.
 */
describe("projectEncounterFor — the disclosure axis moved to render (masking-display-only Phase 2, D1/D2)", () => {
  test("an explicitly class-disclosed hostile ships FULL data to another player — the whole state is reference-identical", () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }), mech("Ally"));
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected).toBe(s);
    expect(projected.combatants.N).toBe(s.combatants.N);
    expect(unmaskedArm(projected.combatants.N!).base).toEqual(s.combatants.N!.base);
    expect(projected.combatants.Ally).toBe(s.combatants.Ally);
  });

  test("the GM's projected state is the SAME reference with an explicitly-disclosed hostile present", () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }));
    expect(projectEncounterFor(s, GM, "gm")).toBe(s);
  });

  test("the owner's projected state is untouched (same reference) when the only hostile is owned by them", () => {
    const npc = { ...hostileNpc("N", { disclosure: "class" }), controllerSlotId: OWNER };
    const s = arena(npc);
    expect(projectEncounterFor(s, OWNER, "player")).toBe(s);
  });

  test("a hostile with NO explicit disclosure also ships full — the RAW default-flip mattered only at render now", () => {
    const s = arena(hostileNpc("N"), mech("Ally"));
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected).toBe(s);
    expect(projected.combatants.Ally).toBe(s.combatants.Ally);
    // The GM's own projected state stays the SAME reference too — unaffected either way.
    expect(projectEncounterFor(s, GM, "gm")).toBe(s);
  });

  test("full-disclosure hostile with showEnemyHp off STILL ships current.hp on the wire — the HP-hide moved to render too (D1/D7)", () => {
    const s = arena(hostileNpc("N", { disclosure: "full" }));
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected).toBe(s);
    const n = unmaskedArm(projected.combatants.N!);
    expect(n.base).toEqual(s.combatants.N!.base);
    expect("hp" in n.current).toBe(true);
    expect(n.current).toHaveProperty("hp", 22);
  });

  test("full-disclosure hostile with showEnemyHp on: fully-permissive state is reachable (same reference, unaffected by the toggle)", () => {
    const s = arenaWithShowHp(true, hostileNpc("N", { disclosure: "full" }));
    expect(projectEncounterFor(s, OTHER, "player")).toBe(s);
  });
});

/** A minimal Recon `SitrepConfig`: 4 CZs, `cz-nw` secretly the True CZ. */
function reconSitrep(): SitrepConfig {
  return {
    type: "recon",
    roundLimit: 6,
    zones: [
      { id: "cz-nw", kind: "control", rects: [{ x: 0, y: 0, w: 2, h: 2 }], hidden: true },
      { id: "cz-ne", kind: "control", rects: [{ x: 10, y: 0, w: 2, h: 2 }] },
      { id: "cz-sw", kind: "control", rects: [{ x: 0, y: 10, w: 2, h: 2 }] },
      { id: "cz-se", kind: "control", rects: [{ x: 10, y: 10, w: 2, h: 2 }] },
    ],
  };
}

describe("projectEncounterFor — Recon's hidden True CZ (sitrep-engine Phase 4.3)", () => {
  test("GM projection retains the hidden:true designation (same reference — sitrep untouched)", () => {
    const s = { ...arena(mech("A")), sitrep: reconSitrep() };
    const projected = projectEncounterFor(s, GM, "gm");
    expect(projected).toBe(s);
    expect(projected.sitrep?.zones.find((z) => z.id === "cz-nw")?.hidden).toBe(true);
  });

  test("player projection omits `hidden` from every zone, while ids/kinds/rects survive", () => {
    const s = { ...arena(mech("A")), sitrep: reconSitrep() };
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected.sitrep).not.toBe(s.sitrep);
    // No zone reveals the True-CZ designation.
    expect(projected.sitrep?.zones.every((z) => z.hidden === undefined)).toBe(true);
    expect(projected.sitrep?.zones.some((z) => "hidden" in z)).toBe(false);
    // The four CZs (ids/kinds/rects) are still fully present and unchanged.
    expect(projected.sitrep?.zones.map((z) => z.id)).toEqual(["cz-nw", "cz-ne", "cz-sw", "cz-se"]);
    expect(projected.sitrep?.zones.every((z) => z.kind === "control")).toBe(true);
    expect(projected.sitrep?.zones.find((z) => z.id === "cz-nw")?.rects).toEqual([{ x: 0, y: 0, w: 2, h: 2 }]);
    // The rest of the sitrep (type/roundLimit) is untouched.
    expect(projected.sitrep?.type).toBe("recon");
    expect(projected.sitrep?.roundLimit).toBe(6);
  });

  test("the owner of the only combatant also gets the redacted sitrep — redaction isn't owner-exempt", () => {
    const s = { ...arena(mech("A", { controllerSlotId: OWNER })), sitrep: reconSitrep() };
    const projected = projectEncounterFor(s, OWNER, "player");
    expect(projected.sitrep?.zones.every((z) => z.hidden === undefined)).toBe(true);
  });

  test("the early-return hazard: ZERO concealed combatants still redacts the designation for a player", () => {
    // No concealed combatants at all (both are plainly visible) — the old
    // `concealedIds.size === 0 && !redacted` short-circuit would have returned the raw
    // `state` wholesale here, leaking `sitrep.zones[*].hidden` straight through.
    const s = { ...arena(mech("A"), mech("B")), sitrep: reconSitrep() };
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected).not.toBe(s);
    expect(projected.sitrep?.zones.every((z) => z.hidden === undefined)).toBe(true);
  });

  test("floor: absent `sitrep` ⇒ projection unchanged (identity) for a player with nothing else to redact", () => {
    const s = arena(mech("A"));
    expect(s.sitrep).toBeUndefined();
    expect(projectEncounterFor(s, OTHER, "player")).toBe(s);
  });

  test("floor: a non-Recon sitrep with no hidden zone ⇒ projection unchanged (identity)", () => {
    const control: SitrepConfig = {
      type: "control",
      roundLimit: 6,
      zones: [{ id: "cz-nw", kind: "control", rects: [{ x: 0, y: 0, w: 2, h: 2 }] }],
    };
    const s = { ...arena(mech("A")), sitrep: control };
    const projected = projectEncounterFor(s, OTHER, "player");
    expect(projected).toBe(s);
  });
});

// ── set_controller reaches the owner branch ───────────────────────────────────────

/**
 * `set_controller` genuinely reassigns `controllerSlotId` post-spawn, which makes the
 * owner branch at the TOP of both `visibleTo` and `projectCombatantFor` reachable in a
 * way spawn-time ownership never was: a GM can hand a
 * concealed/disclosure-masked HOSTILE combatant to a player, and that
 * player's owner-exemption kicks in immediately. The ruling (recorded on both functions'
 * doc comments) is that the owner branch STAYS above the ladder — you cannot play a unit
 * you cannot see, and the GM is the one deliberately handing it over via a GM-only
 * command. These tests pin that this is the actual, reachable behavior (not just a comment
 * claiming it), on BOTH axes (unit-level omission via `visibleTo`, field-level masking via
 * `projectCombatantFor`), and that reassigning AWAY from the player reverses it.
 */
describe("visibleTo — set_controller reassignment reaches the owner branch (invariant #4)", () => {
  test("OWNERSHIP OVERRIDES concealment ON THE WIRE: a concealed combatant, invisible to a player, becomes visible once set_controller hands it to them — and the inverse hides it again", () => {
    const s = arena(mech("A", { controllerSlotId: null, concealed: true }));
    // Before: OTHER doesn't own it, and it's concealed — denied.
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s })).toBe(false);

    const forward = unwrap(
      applyEncounter(s, { type: "set_controller", actorId: GM, combatantId: "A", controllerSlotId: OTHER }),
    );
    expect(forward.state.combatants.A!.controllerSlotId).toBe(OTHER);
    // After the hand-off: OTHER is now the owner — visible despite still being `concealed: true`.
    expect(visibleTo({ combatant: forward.state.combatants.A!, viewerSlot: OTHER, role: "player", state: forward.state })).toBe(true);

    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(back.state.combatants.A!.controllerSlotId).toBe(null);
    // Reassigning AWAY from OTHER re-conceals it — the owner exemption no longer applies.
    expect(visibleTo({ combatant: back.state.combatants.A!, viewerSlot: OTHER, role: "player", state: back.state })).toBe(false);
  });
});

describe("projectCombatantFor — set_controller reassignment reaches the owner branch (invariant #4)", () => {
  test("OWNERSHIP OVERRIDES set_disclosure: a disclosure:'class'-masked hostile NPC unmasks to the full stat block once set_controller hands it to a player — the GM's set_disclosure level is ignored for the owner — and re-masks on the inverse", () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }));
    const before = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OTHER, role: "player", state: s });
    expect(before).not.toBe(s.combatants.N!);
    expect((before as { disclosure?: string }).disclosure).toBe("class");
    expect("current" in before).toBe(false); // masked: no stat block at all

    const forward = unwrap(
      applyEncounter(s, { type: "set_controller", actorId: GM, combatantId: "N", controllerSlotId: OTHER }),
    );
    const during = projectCombatantFor({ combatant: forward.state.combatants.N!, viewerSlot: OTHER, role: "player", state: forward.state });
    // Owner branch: reference-identity to the full, unmasked combatant.
    expect(during).toBe(forward.state.combatants.N!);
    expect(unmaskedArm(during).current).toHaveProperty("hp", 22); // the real stat block, not redacted
    expect(unmaskedArm(during).base.weapons).toEqual(s.combatants.N!.base.weapons); // full loadout too

    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    const after = projectCombatantFor({ combatant: back.state.combatants.N!, viewerSlot: OTHER, role: "player", state: back.state });
    expect((after as { disclosure?: string }).disclosure).toBe("class"); // re-masked
    expect("current" in after).toBe(false);
  });

  test("OWNERSHIP OVERRIDES showEnemyHp: a disclosure:'full' hostile with HP hidden (showEnemyHp false) reveals its real HP once handed to a player — the encounter-wide HP policy is ignored for the owner — and re-hides it on the inverse", () => {
    const s = arenaWithShowHp(false, hostileNpc("N", { disclosure: "full" }));
    const before = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: OTHER, role: "player", state: s });
    expect("hp" in unmaskedArm(before).current).toBe(false); // HP stripped

    const forward = unwrap(
      applyEncounter(s, { type: "set_controller", actorId: GM, combatantId: "N", controllerSlotId: OTHER }),
    );
    const during = projectCombatantFor({ combatant: forward.state.combatants.N!, viewerSlot: OTHER, role: "player", state: forward.state });
    expect(during).toBe(forward.state.combatants.N!);
    expect(unmaskedArm(during).current).toHaveProperty("hp", 22); // real HP, showEnemyHp override included

    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    const after = projectCombatantFor({ combatant: back.state.combatants.N!, viewerSlot: OTHER, role: "player", state: back.state });
    expect("hp" in unmaskedArm(after).current).toBe(false); // HP hidden again
  });
});

/**
 * **`hasFullView` — visibility is a separate grant, not derived from control** (Phase G,
 * `decisions/0179`, developer ruling point 6).
 *
 * Until Phase G both projection sites keyed on `controlsCombatant`, so adding a slot to
 * `coControllerSlotIds` unmasked the unit for them by extension of the owner rule. The
 * developer reversed that: a control grant lets a slot DRIVE a unit and reveals nothing;
 * seeing the sheet is `visibilityGrantSlotIds`, granted and revoked independently.
 *
 * **The load-bearing case in this block is the NEGATIVE** — a control-only grantee sees
 * neither the concealed unit nor the unmasked sheet. Without it the block would pass just as
 * happily against the old `controlsCombatant` wiring, which is the exact regression it exists
 * to catch. The owner-still-sees case is the control that keeps the negative from being
 * satisfied by a predicate that has simply stopped working.
 */
const VIEWER = "p-viewer";

function viewGrant(id: string, viewers: string[]): Parameters<typeof applyEncounter>[1] {
  return {
    type: "set_controller",
    actorId: GM,
    combatantId: id,
    controllerSlotId: null,
    visibilityGrantSlotIds: viewers,
  };
}

function controlGrant(id: string, drivers: string[]): Parameters<typeof applyEncounter>[1] {
  return {
    type: "set_controller",
    actorId: GM,
    combatantId: id,
    controllerSlotId: null,
    coControllerSlotIds: drivers,
  };
}

describe("visibleTo — hasFullView: the visibility grant unmasks, the control grant does NOT (decisions/0179)", () => {
  test("a VIEW-only grantee sees a concealed combatant; revoking the grant re-conceals it", () => {
    const s = arena(mech("A", { controllerSlotId: null, concealed: true }));
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: VIEWER, role: "player", state: s })).toBe(false);

    const forward = unwrap(applyEncounter(s, viewGrant("A", [VIEWER])));
    expect(forward.state.combatants.A!.visibilityGrantSlotIds).toEqual([VIEWER]);
    expect(visibleTo({ combatant: forward.state.combatants.A!, viewerSlot: VIEWER, role: "player", state: forward.state })).toBe(true);
    // The grant is scoped, not a blanket reveal: a bystander still sees nothing.
    expect(visibleTo({ combatant: forward.state.combatants.A!, viewerSlot: OTHER, role: "player", state: forward.state })).toBe(false);

    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    expect(visibleTo({ combatant: back.state.combatants.A!, viewerSlot: VIEWER, role: "player", state: back.state })).toBe(false);
  });

  /**
   * THE DECOUPLING PROOF. This is the assertion the pre-Phase-G wiring fails.
   */
  test("a CONTROL-only grantee sees NOTHING — a concealed unit they can drive stays off their wire", () => {
    const s = arena(mech("A", { controllerSlotId: null, concealed: true }));
    const granted = unwrap(applyEncounter(s, controlGrant("A", [VIEWER])));
    // The control grant really landed — otherwise the negative below would be hollow.
    expect(controlsCombatant(granted.state.combatants.A!, VIEWER)).toBe(true);
    expect(hasFullView(granted.state.combatants.A!, VIEWER)).toBe(false);
    expect(visibleTo({ combatant: granted.state.combatants.A!, viewerSlot: VIEWER, role: "player", state: granted.state })).toBe(false);
  });

  test("adding EYES alongside CTRL in the same command makes a concealed unit visible", () => {
    const s = arena(mech("A", { controllerSlotId: null, concealed: true }));
    const ctrlOnly = unwrap(applyEncounter(s, controlGrant("A", [VIEWER])));
    expect(controlsCombatant(ctrlOnly.state.combatants.A!, VIEWER)).toBe(true);
    expect(visibleTo({ combatant: ctrlOnly.state.combatants.A!, viewerSlot: VIEWER, role: "player", state: ctrlOnly.state })).toBe(false);

    // The GM affordance's default gesture: CTRL and EYES together.
    const both = unwrap(
      applyEncounter(ctrlOnly.state, {
        type: "set_controller",
        actorId: GM,
        combatantId: "A",
        controllerSlotId: null,
        coControllerSlotIds: [VIEWER],
        visibilityGrantSlotIds: [VIEWER],
      }),
    );
    expect(visibleTo({ combatant: both.state.combatants.A!, viewerSlot: VIEWER, role: "player", state: both.state })).toBe(true);
  });

  test("the OWNER of record still sees, with no view grant at all — point 6 is about grants", () => {
    const s = arena(mech("A", { controllerSlotId: OWNER, concealed: true }));
    expect(s.combatants.A!.visibilityGrantSlotIds).toBeUndefined();
    expect(visibleTo({ combatant: s.combatants.A!, viewerSlot: OWNER, role: "player", state: s })).toBe(true);
  });
});

describe("projectCombatantFor — hasFullView: the visibility grant unmasks the sheet, the control grant does NOT (decisions/0179)", () => {
  test("a VIEW-only grantee sees a disclosure:'class'-masked hostile in FULL; revoking re-masks it", () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }));
    const before = projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: VIEWER, role: "player", state: s });
    expect("current" in before).toBe(false);

    const forward = unwrap(applyEncounter(s, viewGrant("N", [VIEWER])));
    const during = projectCombatantFor({ combatant: forward.state.combatants.N!, viewerSlot: VIEWER, role: "player", state: forward.state });
    expect(during).toBe(forward.state.combatants.N!);
    expect(unmaskedArm(during).current).toHaveProperty("hp", 22);
    expect(unmaskedArm(during).base.weapons).toEqual(s.combatants.N!.base.weapons);
    // Scoped: a bystander still gets the masked tier.
    expect("current" in projectCombatantFor({ combatant: forward.state.combatants.N!, viewerSlot: OTHER, role: "player", state: forward.state })).toBe(false);

    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    const after = projectCombatantFor({ combatant: back.state.combatants.N!, viewerSlot: VIEWER, role: "player", state: back.state });
    expect((after as { disclosure?: string }).disclosure).toBe("class");
    expect("current" in after).toBe(false);
  });

  /**
   * THE DECOUPLING PROOF, field-level half — and the worked example of the consequence
   * `decisions/0179` states on purpose: **control without EYES cannot fire.** The grantee can
   * activate this unit and end its turn, but the masked projection carries no `base.weapons`
   * to shoot with until the GM grants EYES too.
   */
  test("a CONTROL-only grantee still gets the MASKED tier — control does not unmask the sheet", () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }));
    const granted = unwrap(applyEncounter(s, controlGrant("N", [VIEWER])));
    expect(controlsCombatant(granted.state.combatants.N!, VIEWER)).toBe(true);
    const seen = projectCombatantFor({ combatant: granted.state.combatants.N!, viewerSlot: VIEWER, role: "player", state: granted.state });
    expect(seen).not.toBe(granted.state.combatants.N!);
    expect((seen as { disclosure?: string }).disclosure).toBe("class");
    expect("current" in seen).toBe(false);
  });

  test("a VIEW-only grantee sees the real HP of a disclosure:'full' hostile with showEnemyHp off; a CONTROL-only grantee does not", () => {
    const s = arenaWithShowHp(false, hostileNpc("N", { disclosure: "full" }));
    expect("hp" in unmaskedArm(projectCombatantFor({ combatant: s.combatants.N!, viewerSlot: VIEWER, role: "player", state: s })).current).toBe(false);

    const ctrlOnly = unwrap(applyEncounter(s, controlGrant("N", [VIEWER])));
    expect(controlsCombatant(ctrlOnly.state.combatants.N!, VIEWER)).toBe(true);
    expect("hp" in unmaskedArm(projectCombatantFor({ combatant: ctrlOnly.state.combatants.N!, viewerSlot: VIEWER, role: "player", state: ctrlOnly.state })).current).toBe(false);

    const viewToo = unwrap(applyEncounter(ctrlOnly.state, viewGrant("N", [VIEWER])));
    const during = projectCombatantFor({ combatant: viewToo.state.combatants.N!, viewerSlot: VIEWER, role: "player", state: viewToo.state });
    expect(during).toBe(viewToo.state.combatants.N!);
    expect(unmaskedArm(during).current).toHaveProperty("hp", 22);
  });

  test("the OWNER of record still gets the unmasked sheet, with no view grant at all", () => {
    const s = arena(hostileNpc("N", { disclosure: "class" }));
    const owned = unwrap(
      applyEncounter(s, { type: "set_controller", actorId: GM, combatantId: "N", controllerSlotId: OWNER }),
    );
    expect(owned.state.combatants.N!.visibilityGrantSlotIds).toBeUndefined();
    expect(projectCombatantFor({ combatant: owned.state.combatants.N!, viewerSlot: OWNER, role: "player", state: owned.state })).toBe(owned.state.combatants.N!);
  });
});

describe("projectCombatantFor — features revealed by use (decisions/0207)", () => {
  const RIFLE = "npcf_heavy_assault_rifle_assault";
  /** A class-tier Assault: two weapons, one reaction, one system that is both a display row and an equipped system. */
  function assault(id: string, revealedFeatureIds?: string[]): Combatant {
    const weapon = (wid: string, name: string) => ({
      id: wid,
      name,
      damage: { count: 0, sides: 6, bonus: 6, type: "kinetic" as const },
      ap: false,
      overkill: false,
      reliable: 0,
    });
    return {
      ...hostileNpc(id),
      name: "Assault",
      sourceRef: "npcc_assault",
      ...(revealedFeatureIds !== undefined ? { revealedFeatureIds } : {}),
      base: {
        ...hostileNpc(id).base,
        weapons: [weapon(RIFLE, "Heavy Assault Rifle"), weapon("npcf_combat_knife_assault", "Combat Knife")],
        mounts: undefined,
        equippedSystems: [{ id: "npcf_smoke_assault", instanceId: "system:0", name: "Smoke Grenade" }],
        npcFeatures: [
          { id: "npcf_hunker_down_assault", name: "Hunker Down", type: "Reaction", effect: "1/round. Gain Resistance to all damage from the attack." },
          { id: "npcf_smoke_assault", name: "Smoke Grenade", type: "System", instanceId: "system:0" },
        ],
      },
    };
  }

  test("a revealed weapon projects whole into base.weapons, and redactedCounts counts only what is still locked", () => {
    const s = arena(assault("A", [RIFLE]));
    const raw = s.combatants.A!;
    const projected = projectCombatantFor({ combatant: raw, viewerSlot: OTHER, role: "player", state: s });
    expect(projected).toMatchObject({ disclosure: "class", redactedCounts: { weapons: 1, features: 2 } });
    expect(projected.base).toEqual({ size: 1, allegiance: "npc", weapons: [raw.base.weapons![0]!] });
  });

  test("a revealed system shows as both its display row and its equipped-system twin", () => {
    const s = arena(assault("A", ["npcf_smoke_assault"]));
    const raw = s.combatants.A!;
    const projected = projectCombatantFor({ combatant: raw, viewerSlot: OTHER, role: "player", state: s });
    expect(projected.base).toEqual({
      size: 1,
      allegiance: "npc",
      equippedSystems: raw.base.equippedSystems!,
      npcFeatures: [raw.base.npcFeatures![1]!],
    });
    expect(projected).toMatchObject({ redactedCounts: { weapons: 2, features: 1 } });
  });

  test("the set is per unit: a sibling Assault with nothing revealed keeps the bare class tier (D1)", () => {
    const s = arena(assault("A", [RIFLE]), assault("B"));
    const sibling = projectCombatantFor({ combatant: s.combatants.B!, viewerSlot: OTHER, role: "player", state: s });
    expect(sibling.base).toEqual({ size: 1, allegiance: "npc" });
    expect(sibling).toMatchObject({ redactedCounts: { weapons: 2, features: 2 } });
  });

  test("the set changes nothing at loadout, nor for the GM", () => {
    const loadout = { ...assault("A", [RIFLE]), disclosure: "loadout" as const };
    const s = arena(loadout);
    const projected = projectCombatantFor({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s });
    expect(projected.base.weapons).toHaveLength(2);
    expect(projectCombatantFor({ combatant: s.combatants.A!, viewerSlot: GM, role: "gm", state: s })).toBe(s.combatants.A!);
  });

  test("an id the unit does not carry reveals nothing", () => {
    const s = arena(assault("A", ["npcf_not_mine"]));
    const projected = projectCombatantFor({ combatant: s.combatants.A!, viewerSlot: OTHER, role: "player", state: s });
    expect(projected.base).toEqual({ size: 1, allegiance: "npc" });
  });
});
