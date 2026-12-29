/**
 * Build-completeness advisor proof — the read-only
 * `buildSignals({ pilot, computed, compendium })` model maps the EXISTING budget
 * single-sources to a checklist of `BuildSignal`s, re-deriving none of the math.
 *
 * Three parts:
 *   - **the defect fixtures** — a pilot with unspent license ranks, separately one with
 *     unallocated talents, separately an over-SP loadout, separately an empty mount each
 *     produces the matching signal (section + severity + message), hand-built to isolate
 *     the one signal under test;
 *   - **the negative control** — a fully-built level-1 pilot, driven end-to-end through the
 *     SAME `RemoteRosterController` + reducer the editor kit dispatches into (licenses /
 *     HASE / skills / talents / pilot gear all at budget, a framed mech with every mount
 *     filled), produces NO signals. This pins the advisor to the reducer wall: if a real
 *     build satisfies every gate, the advisor stays silent;
 *   - **the LL0 starting shape** — its own describe below, with the non-vacuity argument
 *     spelled out there.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import { pilotGearCategory, type PilotData } from "@lancer-vtt/domain";
import type { ComputedPilot, ComputedMechStats, ComputedPilotStats } from "@lancer-vtt/rules";
import {
  RemoteRosterController,
  type RosterConnection,
} from "../roster/remoteRosterController";
import { buildSignals, type BuildSignal } from "./buildAdvisor";

let _comp: Compendium | undefined;
const comp = (): Compendium => (_comp ??= loadCoreCompendium());

const ACTOR = "local";
const EVEREST = "mf_standard_pattern_i_everest"; // mounts: Main, Flex, Heavy

/** A bare-but-valid `PilotData` with one frameless mech; overrides tune the field under test. */
function basePilot(overrides: Partial<PilotData> = {}): PilotData {
  return {
    id: "p1",
    callsign: "ROOK",
    name: "",
    level: 1,
    owner: ACTOR,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [{ id: "gms", rank: 3 }],
    coreBonuses: [],
    gear: [], printedMechs: {},
    activeMechId: "m1",
    mechs: [
      { id: "m1", name: "M", frameId: null, loadouts: [{ id: "l1", name: "P", mounts: [], systems: [] }], activeLoadoutIndex: 0 },
    ],
    ...overrides,
  } as unknown as PilotData;
}

/** A zeroed `ComputedMechStats`; overrides set the fields a fixture cares about (SP). */
function mechStats(overrides: Partial<ComputedMechStats> = {}): ComputedMechStats {
  return {
    size: 1, hp: 0, evasion: 0, edef: 0, speed: 0, heatcap: 0, repcap: 0,
    save: 0, sensorRange: 0, techAttack: 0, spMax: 0, spUsed: 0, limitedBonus: 0,
    structureRepairCost: 2,
    ...overrides,
  };
}

/** A bare `ComputedPilotStats` fixture — the advisor doesn't read `combat`, so bases suffice. */
function pilotCombatStats(overrides: Partial<ComputedPilotStats> = {}): ComputedPilotStats {
  return {
    size: 0.5, hp: 6, armor: 0, evasion: 10, edef: 10, speed: 4,
    sensorRange: 5, save: 10, attackBonus: 0, techAttack: 0,
    ...overrides,
  };
}

const has = (signals: BuildSignal[], match: Partial<BuildSignal>): BuildSignal | undefined =>
  signals.find(
    (s) =>
      (match.section === undefined || s.section === match.section) &&
      (match.severity === undefined || s.severity === match.severity) &&
      (match.message === undefined || s.message.includes(match.message)),
  );

describe("buildSignals — each defect fixture yields the matching BuildSignal", () => {
  test("a pilot with unspent license points → Licenses todo", () => {
    // Level 1 → license budget 1, but only the free GMS rank is held (0 spent).
    const signals = buildSignals({ pilot: basePilot(), computed: undefined, compendium: comp() });
    const sig = has(signals, { section: "Licenses", severity: "todo" });
    expect(sig).toBeDefined();
    expect(sig!.message).toContain("license rank");
  });

  test("a pilot with unallocated talents → Talents todo", () => {
    // Level 1 → talent budget 4, none allocated.
    const signals = buildSignals({ pilot: basePilot({ talents: {} }), computed: undefined, compendium: comp() });
    const sig = has(signals, { section: "Talents", severity: "todo" });
    expect(sig).toBeDefined();
    expect(sig!.message).toContain("talent rank");
    // …and once the budget is spent, the Talents signal is gone (no false positive).
    const full = buildSignals({ pilot: basePilot({ talents: { a: 3, b: 1 } }), computed: undefined, compendium: comp() });
    expect(has(full, { section: "Talents" })).toBeUndefined();
  });

  test("a frameless active mech → Loadout 'pick a frame' todo", () => {
    const pilot = basePilot(); // active mech "m1" is frameless (frameId: null)
    const sig = has(buildSignals({ pilot, computed: undefined, compendium: comp() }), { section: "Loadout", severity: "todo" });
    expect(sig).toBeDefined();
    expect(sig!.message).toContain("pick a frame");
  });

  test("an over-SP loadout → Loadout warn", () => {
    // The SP warning only applies once a frame is chosen, so the active mech carries one.
    const pilot = basePilot({
      mechs: [
        { id: "m1", name: "M", frameId: EVEREST, loadouts: [{ id: "l1", name: "P", mounts: [], systems: [] }], activeLoadoutIndex: 0 },
      ],
    } as unknown as Partial<PilotData>);
    const computed: ComputedPilot = {
      id: "p1", callsign: "ROOK", name: "", level: 1, grit: 1,
      mechs: [{ id: "m1", name: "M", frameId: EVEREST, stats: mechStats({ spMax: 6, spUsed: 8 }) }],
      combat: pilotCombatStats(),
    };
    const sig = has(buildSignals({ pilot, computed, compendium: comp() }), { section: "Loadout", severity: "warn" });
    expect(sig).toBeDefined();
    expect(sig!.message).toContain("system-point");
    expect(sig!.message).toContain("8/6");
  });

  test("a framed mech with unspent SP → Loadout 'unspent system point' todo", () => {
    // A frame is chosen but system points are still on the table (the new pilot's first mech).
    const pilot = basePilot({
      mechs: [
        { id: "m1", name: "M", frameId: EVEREST, loadouts: [{ id: "l1", name: "P", mounts: [], systems: [] }], activeLoadoutIndex: 0 },
      ],
    } as unknown as Partial<PilotData>);
    const computed: ComputedPilot = {
      id: "p1", callsign: "ROOK", name: "", level: 1, grit: 1,
      mechs: [{ id: "m1", name: "M", frameId: EVEREST, stats: mechStats({ spMax: 6, spUsed: 2 }) }],
      combat: pilotCombatStats(),
    };
    const sig = has(buildSignals({ pilot, computed, compendium: comp() }), { section: "Loadout", severity: "todo", message: "unspent system point" });
    expect(sig).toBeDefined();
    expect(sig!.message).toContain("4 unspent system points");
    expect(sig!.message).toContain("(2/6 SP)");
  });

  test("an empty mount → Loadout todo", () => {
    const pilot = basePilot({
      mechs: [
        {
          id: "m1", name: "M", frameId: "any", activeLoadoutIndex: 0,
          loadouts: [{ id: "l1", name: "P", systems: [], mounts: [{ type: "Main", slots: [{ weaponId: null, modId: null }] }] }],
        },
      ],
    } as unknown as Partial<PilotData>);
    const sig = has(buildSignals({ pilot, computed: undefined, compendium: comp() }), { section: "Loadout", severity: "todo" });
    expect(sig).toBeDefined();
    expect(sig!.message).toContain("empty mount");
  });

  test("an invalid (non-SP) loadout → Loadout warn (core-bonus-untake-invalid-loadout D5) — mirrors loadoutViolations, doesn't re-derive it", () => {
    // Everest's Flex mount (index 1) holding a Main+Aux pair — the flex-exclusivity
    // tenant's exact violation, and NOT an SP problem, so this proves the advisor's new
    // signal is fed by `loadoutViolations` and not accidentally just the existing
    // over-SP check under another name.
    const pilot = basePilot({
      mechs: [
        {
          id: "m1", name: "M", frameId: EVEREST, activeLoadoutIndex: 0,
          loadouts: [{
            id: "l1", name: "P", systems: [],
            mounts: [
              { type: "Main", slots: [{ weaponId: null, modId: null }] },
              { type: "Flex", slots: [{ weaponId: "mw_assault_rifle", modId: null }, { weaponId: "mw_missile_rack", modId: null }] },
              { type: "Heavy", slots: [{ weaponId: null, modId: null }] },
            ],
          }],
        },
      ],
    } as unknown as Partial<PilotData>);
    const sig = has(buildSignals({ pilot, computed: undefined, compendium: comp() }), { section: "Loadout", severity: "warn" });
    expect(sig).toBeDefined();
    expect(sig!.message).toContain("Flexible mount");

    // No duplicate: exactly one warn signal (not one from an over-SP check AND one
    // from the new loadoutViolations sweep for the same defect).
    const warns = buildSignals({ pilot, computed: undefined, compendium: comp() }).filter((s) => s.section === "Loadout" && s.severity === "warn");
    expect(warns).toHaveLength(1);
  });
});

/**
 * **A Superheavy's brace mount is empty BY DESIGN — it is not an open mount to fill.**
 *
 * RAW (core p.32): a Superheavy weapon "require[s] both a HEAVY mount and one other mount of
 * any size", the second left empty as bracing. So on a mech carrying one Superheavy, exactly
 * one of the empty mounts is *spent* — the reducer's `superheavy` tenant rejects filling it
 * (`loadoutInvariants.ts`), and the mech editor already renders it RESERVED · BRACING. The
 * advisor must agree: telling the owner of a legal, finished build to go fill a mount the
 * reducer would refuse is a task they cannot complete.
 *
 * **The expected counts below are transcribed from the rule, not recomputed from the advisor.**
 * Every fixture is a hand-built 3-mount loadout (Main / Flex / Heavy — the Everest layout) with
 * the weapon placement written out, so the literal is derivable by reading the rule against the
 * fixture: `open = empty mounts − Superheavies mounted`.
 *
 * The three cases are chosen to bracket the boundary in both directions — over-count (the
 * reported bug) and under-count (the over-correction), plus the equality edge itself:
 *   - **1 Superheavy, 1 empty mount** (equality — `loadoutInvariants.ts:213`'s "no slack"): that
 *     mount IS the brace, so there is NO open mount and NO signal.
 *   - **1 Superheavy, 2 empty mounts** (slack): one braces, one is genuinely open → "1 empty mount".
 *   - **0 Superheavies, 3 empty mounts** (the control): nothing braces → "3 empty mounts". This is
 *     the guard against over-correcting into a suppressed warning on a genuinely unfinished build.
 */
describe("buildSignals — a Superheavy's brace mount is not an 'empty mount' task", () => {
  const SUPERHEAVY_ID = "mw_cyclone_pulse_rifle"; // size Superheavy — needs one OTHER mount empty to brace
  const RIFLE_ID = "mw_assault_rifle"; // size Main — an ordinary mount-filling weapon

  /** A framed mech whose Main / Flex / Heavy mounts hold exactly the given weapon ids. */
  const withMounts = (main: string | null, flex: string | null, heavy: string | null): PilotData =>
    basePilot({
      mechs: [
        {
          id: "m1", name: "M", frameId: EVEREST, activeLoadoutIndex: 0,
          loadouts: [{
            id: "l1", name: "P", systems: [],
            mounts: [
              { type: "Main", slots: [{ weaponId: main, modId: null }] },
              { type: "Flex", slots: [{ weaponId: flex, modId: null }] },
              { type: "Heavy", slots: [{ weaponId: heavy, modId: null }] },
            ],
          }],
        },
      ],
    } as unknown as Partial<PilotData>);

  const emptyMountSignal = (pilot: PilotData) =>
    has(buildSignals({ pilot, computed: undefined, compendium: comp() }), { section: "Loadout", message: "empty mount" });

  test("guard: the fixture's Superheavy really is one (else every assertion below is vacuous)", () => {
    // Without this, a content rename would silently turn the fixtures into ordinary weapons and
    // the brace cases would "pass" by never engaging the rule at all.
    expect(comp().getById("weapon", SUPERHEAVY_ID)?.mount).toBe("Superheavy");
    expect(comp().getById("weapon", RIFLE_ID)?.mount).not.toBe("Superheavy");
  });

  test("1 Superheavy + exactly 1 empty mount (the brace): no empty-mount signal at all", () => {
    // Superheavy in Heavy, rifle in Main → the Flex is the loadout's only empty mount, and RAW
    // spends it as the brace. Open mounts = 1 empty − 1 Superheavy = 0.
    expect(emptyMountSignal(withMounts(RIFLE_ID, null, SUPERHEAVY_ID))).toBeUndefined();
  });

  test("1 Superheavy + 2 empty mounts: one braces, the other still reads as open", () => {
    // Superheavy in Heavy, Main and Flex both empty. Open = 2 empty − 1 Superheavy = 1.
    const sig = emptyMountSignal(withMounts(null, null, SUPERHEAVY_ID));
    expect(sig).toBeDefined();
    expect(sig!.severity).toBe("todo");
    expect(sig!.message).toBe("1 empty mount");
  });

  test("no Superheavy: every empty mount still counts (the anti-over-correction control)", () => {
    // Nothing braces, so all three empty mounts are genuinely open work. If the brace subtraction
    // ever leaks into the ordinary path, this drops to 2 and the regression is caught here.
    const sig = emptyMountSignal(withMounts(null, null, null));
    expect(sig).toBeDefined();
    expect(sig!.message).toBe("3 empty mounts");
  });
});

/**
 * The LL0 starting-shape advisory (pilot-build-budget-parity 2.2) — "needs 3 distinct talents"
 * / "needs 4 distinct skill triggers", the completeness property the Σ-rank budget is blind to.
 *
 * **Non-vacuity is the whole point here**, so nothing below asserts a signal against its own
 * formula. Three independent guards:
 *   1. **Boundary counts, hand-written.** 2 distinct talents → present, 3 → absent; 3 distinct
 *      triggers → present, 4 → absent. The literals are transcribed from the p.18 starting
 *      shape, and the fixtures are hand-built maps, so the test can't move with the code.
 *   2. **A defeat control on the concentrated build.** One rank-III talent spends the whole
 *      LL0 budget — the *allocation* signal goes silent — and the shape signal still fires, as
 *      a `warn`. If the shape check were secretly the budget check, this case would be green
 *      with no signal at all.
 *   3. **LL1+ is proven off by construction, not by a lucky fixture.** The negative sweeps
 *      levels 1–12 against a build that WOULD trip the check at LL0 (1 talent, 1 trigger), so
 *      "never fires above LL0" is asserted over the whole level range, not one sample.
 */
describe("buildSignals — the LL0 distinct-key starting shape", () => {
  /** An LL0 pilot holding exactly the given talent / skill-trigger maps. */
  const ll0 = (held: { talents?: Record<string, number>; skills?: Record<string, number> }) =>
    buildSignals({
      pilot: basePilot({ level: 0, talents: held.talents ?? {}, skills: held.skills ?? {} }),
      computed: undefined,
      compendium: comp(),
    });

  const shape = (signals: BuildSignal[], section: "Talents" | "Skill Triggers") =>
    signals.find((s) => s.section === section && s.message.startsWith("needs "));

  test("talents: 2 distinct is short (todo), 3 distinct clears", () => {
    // p.18: an LL0 build is THREE distinct rank-I talents. Two is one short.
    const short = shape(ll0({ talents: { t_ace: 1, t_brawler: 1 } }), "Talents");
    expect(short).toBeDefined();
    expect(short!.severity).toBe("todo");
    expect(short!.message).toBe("needs 3 distinct talents at LL0 (2 held)");

    // The third distinct pick clears it — and only the shape signal goes, the section itself
    // is now fully allocated so nothing else is left behind either.
    const full = ll0({ talents: { t_ace: 1, t_brawler: 1, t_centimane: 1 } });
    expect(shape(full, "Talents")).toBeUndefined();
    expect(full.filter((s) => s.section === "Talents")).toEqual([]);
  });

  test("skill triggers: 3 distinct is short (todo), 4 distinct clears", () => {
    // p.18: FOUR distinct +2 triggers. Three is one short.
    const short = shape(ll0({ skills: { sk_assault: 1, sk_charm: 1, sk_apply_fists_to_faces: 1 } }), "Skill Triggers");
    expect(short).toBeDefined();
    expect(short!.severity).toBe("todo");
    expect(short!.message).toBe("needs 4 distinct skill triggers at LL0 (3 held)");

    const full = ll0({ skills: { sk_assault: 1, sk_charm: 1, sk_apply_fists_to_faces: 1, sk_act_unseen_or_unheard: 1 } });
    expect(shape(full, "Skill Triggers")).toBeUndefined();
    expect(full.filter((s) => s.section === "Skill Triggers")).toEqual([]);
  });

  test("the defeat control: a concentrated LL0 build spends the budget yet still fails the shape (warn)", () => {
    // One rank-III talent = 3 ranks = the whole LL0 talent budget, so the ALLOCATION signal is
    // silent. Ditto one rank-3 + one rank-1 trigger = 4 = the trigger budget. A shape check that
    // was really just the budget in disguise would emit nothing here; both must still fire, and
    // as `warn` — the ranks are concentrated, which is an invalid LL0 shape, not unfinished work.
    const signals = ll0({ talents: { t_ace: 3 }, skills: { sk_assault: 3, sk_charm: 1 } });

    const talents = signals.filter((s) => s.section === "Talents");
    expect(talents).toHaveLength(1); // the budget is spent — the shape signal is the ONLY one
    expect(talents[0]!.severity).toBe("warn");
    expect(talents[0]!.message).toBe("needs 3 distinct talents at LL0 (1 held)");

    const triggers = signals.filter((s) => s.section === "Skill Triggers");
    expect(triggers).toHaveLength(1);
    expect(triggers[0]!.severity).toBe("warn");
    expect(triggers[0]!.message).toBe("needs 4 distinct skill triggers at LL0 (2 held)");
  });

  test("never fires above LL0 — swept across every level 1–12, on a build that trips it at LL0", () => {
    const held = { talents: { t_ace: 1 }, skills: { sk_assault: 1 } };

    // The witness: at LL0 this exact allocation DOES trip both shape signals. Without it, the
    // sweep below could pass simply because the fixture never satisfies the check's inputs.
    const atLL0 = ll0(held);
    expect(shape(atLL0, "Talents")).toBeDefined();
    expect(shape(atLL0, "Skill Triggers")).toBeDefined();

    for (let level = 1; level <= 12; level++) {
      const signals = buildSignals({
        pilot: basePilot({ level, ...held }),
        computed: undefined,
        compendium: comp(),
      });
      // No `needs N distinct …` line at any level above 0, in either section. The ordinary
      // "unspent ranks" todos still appear — this asserts the SHAPE signal is off, not silence.
      expect(shape(signals, "Talents")).toBeUndefined();
      expect(shape(signals, "Skill Triggers")).toBeUndefined();
      expect(has(signals, { section: "Talents", severity: "todo", message: "unspent talent rank" })).toBeDefined();
    }
  });
});

describe("buildSignals — a fully-built pilot yields no signals", () => {
  /** A no-op transport — the assertions are about the optimistic local apply, not the wire. */
  const NULL_CONN: RosterConnection = { send: () => {}, close: () => {}, token: "test-token" };

  test("every budget at cap + a framed mech with all mounts filled → []", () => {
    const compendium = comp();
    const c = new RemoteRosterController(compendium, NULL_CONN);
    const ok = (cmd: Parameters<typeof c.dispatch>[0]) => expect(c.dispatch(cmd, ACTOR).ok).toBe(true);

    // Pilot at level 1: budgets are licenses 1 / HASE 3 / skills 5 / talents 4 / core-bonus 0.
    ok({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
    ok({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 1 });

    // Licenses: spend the single LL rank.
    ok({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "swallowtail", rank: 1 });

    // Mech skills (HASE): 1+1+1 = 3. `sys` stays at 1 so the SP maths below is unchanged
    // (spMax reads `floor(sys/2)`, which is 0 at either 0 or 1).
    for (const skill of ["hull", "agi", "sys"] as const) {
      ok({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill, value: 1 });
    }

    // Skill triggers: 3 + 2 = 5, across two real skills.
    const skills = compendium.list("skill").map((s) => s.id);
    ok({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: skills[0]!, rank: 3 });
    ok({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: skills[1]!, rank: 2 });

    // Talents: 3 + 1 = 4, across two real talents.
    const talents = compendium.list("talent").map((t) => t.id);
    ok({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: talents[0]!, rank: 3 });
    ok({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: talents[1]!, rank: 1 });

    // Pilot gear: fill every category to its limit (2 weapon / 1 armor / 3 gear).
    const gearOf = (cat: string) =>
      compendium.list("pilot_gear").filter((g) => pilotGearCategory(g) === cat).map((g) => g.id);
    const fill = [...gearOf("weapon").slice(0, 2), ...gearOf("armor").slice(0, 1), ...gearOf("gear").slice(0, 3)];
    expect(fill).toHaveLength(6); // guard against content drift
    for (const gearId of fill) ok({ type: "add_pilot_gear", actorId: ACTOR, pilotId: "p1", gearId });

    // Mech: Everest frame, then fill every mount with a fitting, SP-free weapon.
    ok({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest" });
    ok({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST });
    const mountCount = c.getSnapshot().state.pilots["p1"]!.mechs[0]!.loadouts[0]!.mounts.length;
    const freeWeapons = compendium.list("weapon").filter((w) => ((w as { sp?: number }).sp ?? 0) === 0);
    for (let mountIdx = 0; mountIdx < mountCount; mountIdx++) {
      const filled = freeWeapons.some(
        (w) => c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx, slotIdx: 0, weaponId: w.id }, ACTOR).ok,
      );
      expect(filled).toBe(true); // every mount took some weapon
    }

    // Spend SP to budget so a complete build shows no "unspent system points" todo. spMax here
    // is the frame's 6 + 1 from the eng mech-skill = 7, so we fill it fit-aware: walk systems
    // largest-SP-first, equipping any that fits the remaining budget (a license-locked pick just
    // no-ops; SP-2s do the bulk, an SP-1 mops up the odd remainder) until spUsed == spMax.
    const spSystems = compendium
      .list("system")
      .map((s) => ({ id: s.id, sp: (s as { sp?: number }).sp ?? 0 }))
      .filter((s) => s.sp > 0)
      .sort((a, b) => b.sp - a.sp);
    for (const sys of spSystems) {
      const st = c.computePilot("p1")!.mechs[0]!.stats;
      if (st.spUsed >= st.spMax) break;
      if (sys.sp <= st.spMax - st.spUsed) {
        c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: sys.id }, ACTOR);
      }
    }
    const spStats = c.computePilot("p1")!.mechs[0]!.stats;
    expect(spStats.spUsed).toBe(spStats.spMax); // SP fully allocated → no unspent-SP signal

    const pilot = c.getSnapshot().state.pilots["p1"]!;
    const computed = c.computePilot("p1")!;
    const signals = buildSignals({ pilot, computed, compendium });
    expect(signals).toEqual([]);
  });
});
