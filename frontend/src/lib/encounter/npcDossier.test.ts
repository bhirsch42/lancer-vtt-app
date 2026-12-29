/**
 * Unit tests for the pure NPC dossier tier→sections model. Mirrors `disclosure.test.ts`'s
 * discipline: every masked/HP-hidden/full shape
 * is produced by applying a real `add_combatant` through the real `applyEncounter` reducer and
 * running it through the real `projectCombatantFor` — never a hand-built literal — so the
 * section × tier matrix is pinned against exactly what a player's browser actually receives.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  projectCombatantFor,
  type ClassMaskedCombatant,
  type Combatant,
  type EncounterState,
  type HpHiddenCombatant,
  type LoadoutMaskedCombatant,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import {
  buildNpcDossierSections,
  NPC_DOSSIER_SECTION_ORDER,
  type NpcDossierSectionKind,
} from "./npcDossier";

const GM = "gm";
const PLAYER = "player-1";

/** A GM-owned hostile NPC carrying a real frozen weapon + a feature of each `npcFeatures` kind. */
function hostileNpc(over: Partial<Combatant> = {}): Combatant {
  return {
    id: "foe",
    kind: "npc",
    name: "Sentinel",
    sourceRef: "npcc_assault",
    tier: 2,
    templateIds: ["npct_veteran"],
    base: {
      maxHp: 12,
      maxHeat: 4,
      armor: 1,
      evasion: 9,
      edef: 9,
      speed: 3,
      size: 1,
      attackBonus: 2,
      allegiance: "npc",
      weapons: [
        {
          id: "npcw_assault_rifle",
          instanceId: "npc:0",
          name: "Assault Rifle",
          damage: { count: 2, sides: 6, bonus: 2, type: "kinetic" },
          range: [{ kind: "range", val: 10 }],
          tags: [{ id: "tg_accurate" }],
          attackBonus: 2,
          ap: false,
          overkill: false,
          reliable: 0,
        },
      ],
      npcFeatures: [
        { name: "Ace", type: "Trait", effect: "Whenever this NPC hits with a ranged attack…" },
        { name: "Flight System", type: "System", effect: "This NPC can fly." },
        { name: "Barrel Roll", type: "Reaction", effect: "Reduce incoming damage." },
        { name: "Scanner", type: "Tech", effect: "Detects hidden units." },
      ],
    },
    current: { hp: 12, heat: 0 },
    statuses: [{ name: "Shredded", expiry: { kind: "until_removed" } }],
    pos: null,
    controllerSlotId: null,
    concealed: false,
    ...over,
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("e", "E"), { type: "add_combatant", actorId: GM, combatant: c })).state;
}

/** Project the fixture at one disclosure tier, from the player's viewpoint. */
function atTier(disclosure: Combatant["disclosure"], showEnemyHp = false) {
  const s = arena(hostileNpc({ disclosure }));
  const withHp = { ...s, showEnemyHp };
  return projectCombatantFor({ combatant: withHp.combatants.foe!, viewerSlot: PLAYER, role: "player", state: withHp });
}

const ALWAYS_REVEALED: NpcDossierSectionKind[] = ["identity", "status"];
const LOADOUT_PLUS: NpcDossierSectionKind[] = ["threat", "traits", "systems", "reactions", "tech"];

describe("NPC_DOSSIER_SECTION_ORDER — the fixed section set (D8 pin: no action/economy section, at any tier)", () => {
  test("exactly the eight named sections, in the tracker's order, and nothing action/economy-shaped", () => {
    expect(NPC_DOSSIER_SECTION_ORDER).toEqual([
      "identity",
      "threat",
      "traits",
      "systems",
      "reactions",
      "tech",
      "status",
      "vitals",
    ]);
    // Structural pin, not a DOM count: no kind naming an action/economy/control-chrome
    // concept exists in the model at all, so a caller can never render one from this list.
    // Exact-match denylist (not a substring regex — "reactions" legitimately contains "action").
    const forbidden = new Set(["actions", "economy", "grid", "turn", "activate", "advisor", "autoplay", "prepared"]);
    for (const kind of NPC_DOSSIER_SECTION_ORDER) expect(forbidden.has(kind)).toBe(false);
  });
});

describe("buildNpcDossierSections — the section × tier matrix (D8 pin 1)", () => {
  test("every section is present at every tier — never omitted, only locked", () => {
    for (const disclosure of ["class", "loadout", "full"] as const) {
      const c = atTier(disclosure);
      const sections = buildNpcDossierSections(c);
      expect(sections.map((s) => s.kind)).toEqual([...NPC_DOSSIER_SECTION_ORDER]);
    }
  });

  test('"class" tier (incl. never-set): identity + status revealed; THREAT/TRAITS/SYSTEMS/REACTIONS/TECH/VITALS all locked', () => {
    for (const c of [atTier("class"), atTier(undefined)]) {
      const sections = buildNpcDossierSections(c);
      for (const s of sections) {
        const expected = ALWAYS_REVEALED.includes(s.kind) ? "revealed" : "locked";
        expect(s.state).toBe(expected);
      }
      expect(sections.filter((s) => LOADOUT_PLUS.includes(s.kind) && s.state === "locked")).toHaveLength(LOADOUT_PLUS.length);
    }
  });

  test('"loadout" tier: identity/status + every LOADOUT_PLUS section (threat/traits/systems/reactions/tech) revealed; vitals stays locked', () => {
    const sections = buildNpcDossierSections(atTier("loadout"));
    for (const s of sections) {
      const expected = s.kind === "vitals" ? "locked" : "revealed";
      expect(s.state).toBe(expected);
    }
    expect(sections.filter((s) => LOADOUT_PLUS.includes(s.kind) && s.state === "revealed")).toHaveLength(LOADOUT_PLUS.length);
  });

  test('"full" tier, showEnemyHp off: every section revealed, including vitals (the HP-in-place "?? / max" redaction is a Phase 2 rendering concern, not a section lock)', () => {
    const sections = buildNpcDossierSections(atTier("full", false));
    for (const s of sections) expect(s.state).toBe("revealed");
  });

  test('"full" tier, showEnemyHp on: also every section revealed', () => {
    const sections = buildNpcDossierSections(atTier("full", true));
    for (const s of sections) expect(s.state).toBe("revealed");
  });

  test("the GM's own (unmasked) view of its hostile: every section revealed regardless of the hostile's stamped disclosure", () => {
    const s = arena(hostileNpc({ disclosure: "class" }));
    const forGm = projectCombatantFor({ combatant: s.combatants.foe!, viewerSlot: GM, role: "gm", state: s });
    const sections = buildNpcDossierSections(forGm);
    for (const sec of sections) expect(sec.state).toBe("revealed");
  });

  test("an npcClass argument does not change lock state (Phase 1 decides tier only, never content)", () => {
    const withoutClass = buildNpcDossierSections(atTier("class"));
    const withClass = buildNpcDossierSections(atTier("class"), {
      id: "npcc_assault",
      name: "Assault",
      info: { flavor: "flavor text", tactics: "tactics text", terse: "terse text" },
    });
    expect(withClass).toEqual(withoutClass);
  });
});

describe('D8 pin 3 — the "class"-tier row set is EXACTLY the MaskedKeepFields + ClassTierBase knowable set', () => {
  test("real projected class-tier combatant carries exactly the thirteen keep fields, base carries exactly size+allegiance", () => {
    const c = atTier("class");
    expect(c).not.toHaveProperty("current"); // the isMaskedCombatant discriminant itself
    const masked = c as ClassMaskedCombatant;
    expect(masked.disclosure).toBe("class");
    expect(Object.keys(masked).sort()).toEqual(
      [
        "base",
        "coControllerSlotIds", // ownership + control: a CTRL-only grantee commands a masked unit (decisions/0179)
        "concealed",
        "controllerSlotId",
        "disclosure",
        "id",
        "kind",
        "name",
        "pos",
        // A deliberate one-field widening of `projectCombatantFor`'s class tier — a redacted
        // count, never a second masking path.
        "redactedCounts",
        "sourceRef",
        "statuses",
        "templateIds",
        "tier",
      ].sort(),
    );
    expect(Object.keys(masked.base).sort()).toEqual(["allegiance", "size"]);
    // The knowable identity fields survive verbatim — this IS the RAW-mandated class/template
    // public-knowledge floor, not an accidental leak.
    expect(masked.sourceRef).toBe("npcc_assault");
    expect(masked.tier).toBe(2);
    expect(masked.templateIds).toEqual(["npct_veteran"]);
    expect(masked.statuses).toEqual([{ name: "Shredded", expiry: { kind: "until_removed" } }]);
    // The redacted-count values themselves — one frozen weapon, four npcFeatures (one of each
    // kind) in the `hostileNpc` fixture.
    expect(masked.redactedCounts).toEqual({ weapons: 1, features: 4 });
    // And confirm the things NOT in the knowable set are genuinely absent, not just unread —
    // a future field added to the projection that this list doesn't know about would show up
    // as an extra key above and fail the Object.keys pin first.
    expect((masked.base as Record<string, unknown>).weapons).toBeUndefined();
    expect((masked.base as Record<string, unknown>).npcFeatures).toBeUndefined();
  });

  test('"loadout" tier adds exactly mounts/equippedSystems/weapons/npcFeatures to the base, keep fields unchanged', () => {
    const c = atTier("loadout");
    const masked = c as LoadoutMaskedCombatant;
    expect(Object.keys(masked).sort()).toEqual(
      [
        "base",
        "coControllerSlotIds",
        "concealed",
        "controllerSlotId",
        "disclosure",
        "id",
        "kind",
        "name",
        "pos",
        "sourceRef",
        "statuses",
        "templateIds",
        "tier",
      ].sort(),
    );
    expect(Object.keys(masked.base).sort()).toEqual(["allegiance", "equippedSystems", "mounts", "npcFeatures", "size", "weapons"]);
    expect(masked.base.weapons?.[0]?.name).toBe("Assault Rifle");
    expect(masked.base.npcFeatures?.map((f) => f.type)).toEqual(["Trait", "System", "Reaction", "Tech"]);
    // `redactedCounts` is a class-tier-only field (see projection.ts's doc on why) — a real
    // arrays-present loadout tier has no use for it and must not carry it.
    expect("redactedCounts" in masked).toBe(false);
  });

  test('"full" tier, showEnemyHp off: an HpHiddenCombatant — current present, hp absent from it', () => {
    const c = atTier("full", false);
    expect(c).toHaveProperty("current");
    const hpHidden = c as HpHiddenCombatant;
    expect(hpHidden.current).not.toHaveProperty("hp");
    expect(hpHidden.current.heat).toBe(0);
  });

  test('"full" tier, showEnemyHp on: the real, unredacted Combatant (reference-identity preserved)', () => {
    const s = arena(hostileNpc({ disclosure: "full" }));
    const withHp = { ...s, showEnemyHp: true };
    const forPlayer = projectCombatantFor({ combatant: withHp.combatants.foe!, viewerSlot: PLAYER, role: "player", state: withHp });
    expect(forPlayer).toBe(withHp.combatants.foe!);
    expect(forPlayer).toHaveProperty("current.hp", 12);
  });
});

describe("Phase 2.6 — the locked-state matrix: which sections carry is-locked at which tier, pinned explicitly", () => {
  const LOCKED_BY_TIER: Record<"class" | "loadout" | "full", NpcDossierSectionKind[]> = {
    class: ["threat", "traits", "systems", "reactions", "tech", "vitals"],
    loadout: ["vitals"],
    full: [],
  };

  for (const tier of ["class", "loadout", "full"] as const) {
    test(`"${tier}" tier: locked sections are exactly ${JSON.stringify(LOCKED_BY_TIER[tier])}`, () => {
      const sections = buildNpcDossierSections(atTier(tier));
      const actualLocked = sections.filter((s) => s.state === "locked").map((s) => s.kind).sort();
      expect(actualLocked).toEqual([...LOCKED_BY_TIER[tier]].sort());
      // The complement — every OTHER section is revealed, not merely "not asserted."
      const actualRevealed = sections.filter((s) => s.state === "revealed").map((s) => s.kind).sort();
      const expectedRevealed = NPC_DOSSIER_SECTION_ORDER.filter((k) => !LOCKED_BY_TIER[tier].includes(k)).sort();
      expect(actualRevealed).toEqual([...expectedRevealed]);
    });
  }
});

describe("Phase 2.3/2.6 — the redactedCounts-derived `count`, populated only at the class tier", () => {
  test('"class" tier: threat.count = weapons length, traits/systems/reactions/tech.count = the SAME features-total aggregate; identity/status/vitals carry no count', () => {
    const sections = buildNpcDossierSections(atTier("class"));
    const byKind = new Map(sections.map((s) => [s.kind, s]));
    expect(byKind.get("threat")?.count).toBe(1); // hostileNpc fixture: one frozen weapon
    for (const kind of ["traits", "systems", "reactions", "tech"] as const) {
      // Same aggregate on all four — see NpcDossierSection.count's doc for why this is
      // deliberate, not a per-section breakdown. hostileNpc fixture: four npcFeatures total.
      expect(byKind.get(kind)?.count).toBe(4);
    }
    expect(byKind.get("identity")?.count).toBeUndefined();
    expect(byKind.get("status")?.count).toBeUndefined();
    expect(byKind.get("vitals")?.count).toBeUndefined(); // locked, but not a countable quantity
  });

  test('"loadout" tier: no section carries a count — threat/traits/systems/reactions/tech are all revealed, and vitals (still locked) has no redactedCounts data at this tier', () => {
    const sections = buildNpcDossierSections(atTier("loadout"));
    for (const s of sections) expect(s.count).toBeUndefined();
  });

  test('"full" tier: no section carries a count — nothing is locked', () => {
    const sections = buildNpcDossierSections(atTier("full"));
    for (const s of sections) expect(s.count).toBeUndefined();
  });
});
