/**
 * `gatherReaction` appends compiled authored `on_damage_taken` `optional: true` offers AFTER the
 * built-ins (Brace), so the interception window carries content reactions (Aegis/Intercede/
 * Argonaut-class) alongside built-in ones. This file proves the MECHANISM against a synthetic
 * overlay entry; real content is proven by its entry test.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type StatusRemoveStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import {
  gatherReaction,
  AUTHORED_ACCEPT_OPTION,
  DECLINE_OPTION,
  isReactionPromptId,
  reactionPromptId,
  reactionDefenderId,
  type ReactionContext,
} from "./reactionRegistry";
import { NeedsDecisionSignal, interpretEffect } from "./effects/interpret";
import { gatherPilotHandlers, SEED_OVERLAY, type LoadedOverlay } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, type SidecarFiles } from "./effects/sidecar";

function mech(id: string, statuses: Combatant["statuses"] = [], pos?: { x: number; y: number }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses,
    ...(pos ? { pos: squareCell(pos.x, pos.y) } : {}),
  };
}

/** An NPC target (Brace-ineligible — `ctx.target.kind === "mech"` gates the built-in) so the
 * authored-offer path below can be reached without Brace's own eligibility short-circuiting it. */
function npc(id: string, statuses: Combatant["statuses"] = [], pos?: { x: number; y: number }): Combatant {
  const m = mech(id, statuses, pos);
  return { ...m, kind: "npc", base: { ...m.base, allegiance: "npc" } };
}

/** `others` are bystanders placed in the same arena (an Argonaut split partner, an Intercede protector). */
function combat(attacker: Combatant, target: Combatant, ...others: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [attacker, target, ...others]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: attacker.id })).state;
}

/** A synthetic status carrying an authored, OPTIONAL `on_damage_taken` reaction offer. */
const SYNTHETIC_OVERLAY: LoadedOverlay = {
  "Aegis-Like": {
    id: "Aegis-Like",
    effects: [
      {
        kind: "triggered",
        on: "damage",
        optional: true,
        effect: [{ op: "add_status", status: "Absorbed", until: { kind: "until_removed" }, target: "self" }],
      },
    ],
  },
};

function ctx(over: Partial<ReactionContext>): ReactionContext {
  const state = over.state ?? combat(mech("A"), mech("B"));
  return {
    state,
    attacker: state.combatants["A"]!,
    target: state.combatants["B"]!,
    choices: undefined,
    interactive: false,
    ranged: false,
    dice: scriptedDiceSource([]),
    overlay: SYNTHETIC_OVERLAY,
    ...over,
  };
}

describe("gatherReaction — seam 1b: authored on_damage_taken offers append after the built-ins", () => {
  test("a target carrying no matching status offers nothing (the built-ins stay the whole story)", () => {
    const outcome = gatherReaction(ctx({}));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("an interactive, unanswered authored offer throws NeedsDecisionSignal (the same round-trip transport)", () => {
    // B is an NPC (Brace-ineligible — `ctx.target.kind === "mech"` gates the built-in), so
    // the authored offer is the one eligible reaction the loop reaches.
    const state = combat(mech("A"), npc("B", [{ name: "Aegis-Like", expiry: { kind: "until_removed" } }]));
    expect(() => gatherReaction(ctx({ state, interactive: true }))).toThrow(NeedsDecisionSignal);
  });

  test("a recorded ACCEPT answer interprets the compiled offer's effect atoms into steps", () => {
    const state = combat(mech("A"), npc("B", [{ name: "Aegis-Like", expiry: { kind: "until_removed" } }]));
    const choices = { "B#0:B": AUTHORED_ACCEPT_OPTION };
    const outcome = gatherReaction(ctx({ state, choices }));
    expect(outcome.resistant).toBe(false); // authored offers don't imply Brace's resistant flag
    expect(outcome.steps).toEqual([{ op: "status_add", target: "B", status: "Absorbed", expiry: { kind: "until_removed" }, source: "B" }]);
  });

  test("a recorded DECLINE answer is inert (no steps)", () => {
    const state = combat(mech("A"), npc("B", [{ name: "Aegis-Like", expiry: { kind: "until_removed" } }]));
    const choices = { "B#0:B": DECLINE_OPTION };
    const outcome = gatherReaction(ctx({ state, choices }));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("non-interactive with no recorded answer defaults to decline (the deterministic replay default)", () => {
    const state = combat(mech("A"), npc("B", [{ name: "Aegis-Like", expiry: { kind: "until_removed" } }]));
    const outcome = gatherReaction(ctx({ state, interactive: false }));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("Brace (a mech target with its reaction available) is still consulted FIRST — built-ins before authored", () => {
    // B is a mech (Brace-eligible) AND carries the synthetic authored status. A recorded
    // "brace" answer resolves through the built-in BEFORE the authored offer is ever reached.
    const state = combat(mech("A"), mech("B", [{ name: "Aegis-Like", expiry: { kind: "until_removed" } }]));
    const outcome = gatherReaction(ctx({ state, choices: { "brace:B": "brace" } }));
    expect(outcome.resistant).toBe(true); // Brace's own outcome, not the authored offer's
  });
});

describe("gatherReaction — status-keyed reaction legality (status-catalog-completion Phase 3, decisions/0062)", () => {
  // A recorded "brace" answer on an otherwise-eligible mech target: if the status wall correctly
  // makes the offer INELIGIBLE, `!offer.eligible(ctx)` skips it before the recorded choice is even
  // read — the outcome stays the vacuous `{ resistant: false, steps: [] }` despite the recorded
  // answer, proving the block isn't just "declined by default".
  test("Jammed forbids Brace — a recorded 'brace' answer is IGNORED (RAW p.78: no reactions)", () => {
    const state = combat(mech("A"), mech("B", [{ name: "Jammed", expiry: { kind: "until_removed" } }]));
    const outcome = gatherReaction(ctx({ state, choices: { "brace:B": "brace" } }));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("Grappled forbids Brace too (decisions/0054's no-react half)", () => {
    const state = combat(mech("A"), mech("B", [{ name: "Grappled", expiry: { kind: "until_removed" } }]));
    const outcome = gatherReaction(ctx({ state, choices: { "brace:B": "brace" } }));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("Stunned forbids Brace (RAW p.78: 'no actions or reactions')", () => {
    const state = combat(mech("A"), mech("B", [{ name: "Stunned", expiry: { kind: "until_removed" } }]));
    const outcome = gatherReaction(ctx({ state, choices: { "brace:B": "brace" } }));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("an unstatused mech target's recorded 'brace' still fires — the legal set stays intact", () => {
    const state = combat(mech("A"), mech("B"));
    const outcome = gatherReaction(ctx({ state, choices: { "brace:B": "brace" } }));
    expect(outcome.resistant).toBe(true);
  });
});

// ── each gathered
// handler's OWN `carrierSource` (not one value shared across the whole `compileAutomaticOutcome`
// gather) must reach the `PredicateContext` a `has_status` with `source: "carrier"` condition evaluates
// against — this is the substrate Covering Fire's "Watcher" companion status
// depends on. Proven here with synthetic content so the engine mechanism is pinned
// independent of any real pack entry; the REAL two-caster proof (actual "Covering Fire
// Mark"/"Covering Fire Watcher" content, a real `t_heavy_gunner:1` cast) lives in the pack, in
// `packs/core-rulebook/entries/talents/heavy-gunner.1.covering-fire-self-clear.test.ts`. ──────

/** A synthetic caster-sourced marker carrying a non-optional, source-scoped self-clear —
 * the SAME shape "Covering Fire Watcher" uses, minus the pack. */
const SOURCE_SCOPED_OVERLAY: LoadedOverlay = {
  "Watcher-Like": {
    id: "Watcher-Like",
    effects: [
      {
        kind: "triggered",
        on: "damage",
        condition: { op: "has_status", who: "attacker", status: "Mark-Like", source: "carrier" },
        effect: [
          { op: "remove_status_from_source", status: "Mark-Like" },
          { op: "remove_status_from_source", status: "Watcher-Like" },
        ],
      },
    ],
  },
};

describe("compileAutomaticOutcome — per-handler carrierSource threading (covering-fire-reaction-completion Phase 2 step 1)", () => {
  test("a non-optional on_damage_taken has_status source:carrier clause fires when the ATTACKER carries the matching mark sourced by THIS handler's own carrying instance", () => {
    // P carries the Watcher-Like marker, self-sourced ("P" applied it to itself). Q carries
    // Mark-Like sourced "P" — the SAME caster. Q attacks P.
    const P = mech("P", [{ name: "Watcher-Like", expiry: { kind: "until_removed" }, source: "P" }]);
    const Q = mech("Q", [{ name: "Mark-Like", expiry: { kind: "until_removed" }, source: "P" }]);
    const state = combat(Q, P); // combat(attacker, target) — activates the attacker (Q).
    const outcome = gatherReaction(
      ctx({ state, attacker: state.combatants["Q"]!, target: state.combatants["P"]!, overlay: SOURCE_SCOPED_OVERLAY }),
    );
    const removed = outcome.steps
      .filter((s): s is StatusRemoveStep => s.op === "status_remove")
      .map((s) => ({ target: s.target, status: s.status }));
    expect(removed.sort((a, b) => a.status.localeCompare(b.status))).toEqual(
      [
        { target: "Q", status: "Mark-Like" },
        { target: "P", status: "Watcher-Like" },
      ].sort((a, b) => a.status.localeCompare(b.status)),
    );
  });

  test("two-caster non-misfire control: an attacker marked by a DIFFERENT caster does NOT clear this caster's own watcher — the per-handler thread, not a value shared across the gather", () => {
    // P's OWN Watcher-Like is sourced "P". S carries Mark-Like sourced "R" — a DIFFERENT
    // caster entirely (R needn't even be a live combatant here; only the source string
    // matters to the predicate). If `compileAutomaticOutcome` built one shared `carrierSource`
    // for the whole gather instead of reading each handler's OWN, this is exactly the case
    // that would misfire (or fire on the wrong basis).
    const P = mech("P", [{ name: "Watcher-Like", expiry: { kind: "until_removed" }, source: "P" }]);
    const S = mech("S", [{ name: "Mark-Like", expiry: { kind: "until_removed" }, source: "R" }]);
    const state = combat(S, P);
    const outcome = gatherReaction(
      ctx({ state, attacker: state.combatants["S"]!, target: state.combatants["P"]!, overlay: SOURCE_SCOPED_OVERLAY }),
    );
    expect(outcome.steps.filter((s) => s.op === "status_remove")).toEqual([]); // neither clears.
  });

  test("control: WITHOUT the threaded carrierSource the clause can't evaluate — an attacker carrying no mark at all never fires", () => {
    const P = mech("P", [{ name: "Watcher-Like", expiry: { kind: "until_removed" }, source: "P" }]);
    const Q = mech("Q");
    const state = combat(Q, P);
    const outcome = gatherReaction(
      ctx({ state, attacker: state.combatants["Q"]!, target: state.combatants["P"]!, overlay: SOURCE_SCOPED_OVERLAY }),
    );
    expect(outcome.steps.filter((s) => s.op === "status_remove")).toEqual([]);
  });
});

// ── `reactionPromptId`'s doc explains WHY this is real — `Handler.source` is always the carrying
// combatant's own `.id`, and `deploy_object`/wreck conversion mint colon-bearing combatant ids
// (`effects/interpret.deployObject.test.ts`'s own `"A:jericho:0"`). The offer id is escaped at
// build time so the first-colon split in `isReactionPromptId`/`reactionDefenderId` still lands on
// the real `<offerId>:<deciderId>` separator. ───────────────────────────────────────────────────
describe("isReactionPromptId / reactionDefenderId — a colon-bearing CARRIER id still routes", () => {
  test("a target whose OWN id is colon-bearing (the exact shape spawnObjectGroup mints) compiles a promptId that routes back to that target", () => {
    // "D:turret_drones:0" is byte-identical to what `spawnObjectGroup`
    // (`packages/rules/src/encounter/spawn.ts`) mints for a deployed turret-drone section.
    const colonId = "D:turret_drones:0";
    const state = combat(mech("A"), npc(colonId, [{ name: "Aegis-Like", expiry: { kind: "until_removed" } }]));
    let caught: NeedsDecisionSignal | undefined;
    try {
      gatherReaction(ctx({ state, attacker: state.combatants["A"]!, target: state.combatants[colonId]!, interactive: true }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    const promptId = caught!.promptId;
    expect(promptId).toBe("D%3Aturret_drones%3A0#0:D:turret_drones:0"); // the persisted wire key, pinned literally.
    expect(isReactionPromptId(promptId)).toBe(true);
    expect(reactionDefenderId(promptId)).toBe(colonId);
    // A barrage sub-attack namespace de-namespaces the same way.
    expect(reactionDefenderId(`sub:2:${promptId}`)).toBe(colonId);
  });

  test("colon-free offer ids encode byte-identically to the legacy template, so recorded choices keep their keys", () => {
    expect(reactionPromptId("brace", "P:wreck")).toBe("brace:P:wreck");
    expect(reactionPromptId("Aegis-Like#0", "B")).toBe("Aegis-Like#0:B");
    expect(reactionDefenderId("brace:P:wreck")).toBe("P:wreck");
  });

  test("the escape is injective over `%` and `:` (a literal `%3A` in an id cannot alias a colon)", () => {
    const a = reactionPromptId("x%3Ay#0", "B");
    const b = reactionPromptId("x:y#0", "B");
    expect(a).not.toBe(b);
    expect(reactionDefenderId(a)).toBe("B");
    expect(reactionDefenderId(b)).toBe("B");
  });

  test("a colon-bearing PROTECTOR (compileProtectorOffers, the third routing case) compiles an escaped promptId that routes to the protector and fires on its wire key", () => {
    // The protector, not the target, carries the colon: a deployed object holding a Bondmate
    // bond to B. `SHIPPED` is the real core-rulebook overlay (declared below; read at test time).
    const colonId = "D:turret_drones:0";
    const wireKey = "D%3Aturret_drones%3A0#0:D:turret_drones:0";
    const build = (extra: Partial<ReactionContext>): ReactionContext => {
      const bonded = mech(colonId, [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }], { x: 6, y: 0 });
      const protector: Combatant = { ...bonded, base: { ...bonded.base, pilotEffectIds: ["t_bonded:2"] } }; // Intercede is rank 2.
      const state = combat(mech("A", [], { x: 0, y: 0 }), npc("B", [], { x: 5, y: 0 }), protector);
      return ctx({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, overlay: SHIPPED, ...extra });
    };
    let caught: NeedsDecisionSignal | undefined;
    try {
      gatherReaction(build({ interactive: true }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    expect(caught!.promptId).toBe(wireKey); // the persisted wire key, pinned literally.
    expect(isReactionPromptId(wireKey)).toBe(true);
    expect(reactionDefenderId(wireKey)).toBe(colonId);
    // A recorded accept under that key resolves the Intercede redirect onto the protector.
    const accepted = gatherReaction(build({ choices: { [wireKey]: AUTHORED_ACCEPT_OPTION } }));
    expect(accepted.redirect).toEqual({ partnerId: colonId });
    expect(accepted.spendReactionBy).toEqual([{ combatantId: colonId, name: "intercede" }]);
  });
});

// ── `compileAutomaticOutcome` gained a pilot-vector gather (`decisions/0166`,
// `fielded-hardsuit-raw-gaps` Phase 1): `gatherPilotHandlers({ family: "damage" })` composed AFTER
// the existing status gather. `decisions/0166` justifies that widening with a MEASUREMENT — every
// authored `on: "damage"` clause in the corpus is status-borne, so the widening cannot change any
// current behaviour. A measurement is not a theorem, so the two blocks below assert it instead of
// citing it: the shipped carriers are re-run against the REAL merged overlay both with and without
// the target carrying real pilot/frame/gear effect ids, and the outcomes must be identical. ──────

const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}

/** The REAL shipped `packs/core-rulebook` overlay, merged the way `WorldRooms.boot` merges it
 * (mirrors `tgAccurateRealSpawn.test.ts`) — not a synthetic stand-in, because the claim under test
 * is specifically about SHIPPED content. */
const SHIPPED: LoadedOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(readSidecarFiles(SIDECAR_DIR))]));

/**
 * The shipped status `on: "damage"` carriers: the five `decisions/0166` named, plus `Rodeo Rider`
 * (`t_black_thumb:2`'s forced end). Every one a STATUS name.
 */
const SHIPPED_DAMAGE_CARRIER_IDS = ["Argonaut Shield", "Bondmate", "Covering Fire Watcher", "Leadership Die", "Personal Shield", "Rodeo Rider"];

/**
 * The deliberate non-status damage carriers. `pg_stealth_hardsuit` (`fielded-hardsuit-raw-gaps`
 * Phase 2) is the first entry in the corpus that the Phase 1 gather actually reaches — and the
 * reason the gather was built: RAW dispersal ("they cease to be Invisible if they take any
 * damage", Core p.106). `npcf_rebound_ronin` (`npc-features-fielded-roster` Phase 7.4, Core
 * p.310) is the second — a genuine npc-feature-vector `on: "damage", optional: true` Reaction
 * (Rebound's own resist-and-reflect roll), not a Trait-borne passive like the hardsuit.
 * `npcf_aggression_berserker` (same project, Phase 9 fielded-roster batch, Core p.293) is the
 * third, and the first NON-optional one: the Berserker's AGGRESSION Trait ("After taking damage
 * for the first time each round…") rides the automatic `compileAutomaticOutcome` path rather than
 * an offer, and plants its own once-per-round marker. `npcf_spined_monstrosity`
 * (`monstrosity-fielded-features`, Core p.325 — the OPTIONAL MUTATIONS spread) is the fourth:
 * SPINED's riposte is likewise an
 * AUTOMATIC `on: "damage"` clause with no `optional` flag, so it too rides
 * `compileAutomaticOutcome` rather than an offer. It is added here because the sweep below is an
 * EXACT-SET assertion over what the gather reaches and the entry genuinely carries a non-status
 * damage clause — NOT because a new npcf_* id belongs here by default. Note the one asymmetry
 * worth recording: SPINED is an OPTIONAL CLASS feature (the v3 fixture leaves its `base` unset;
 * the Monstrosity picks one optional feature via `optionalClassMin/Max: 1`), so a bare spawn
 * does not field it — `npcf_aggression_berserker` above remains the only entry here that is both
 * automatic and a base class feature. Listed separately from the five above,
 * rather than folded in, because the two groups carry different claims: the five prove INERTNESS
 * (the pilot vector cannot reach a status), these three prove the vector WORKS. Their own entry tests
 * (`packs/core-rulebook/entries/pilot-gear/stealth-hardsuit.test.ts`,
 * `packs/core-rulebook/entries/npcs/rebound-ronin.test.ts`,
 * `packs/core-rulebook/entries/npcs/aggression-berserker.test.ts`,
 * `packs/core-rulebook/entries/npcs/spined-monstrosity.test.ts`) are where the
 * behaviour is proven; here they are only accounted for, so the sweep below stays a real tripwire.
 *
 * `t_gunslinger:2` (`content-burn-2026-09-17`, Core p.94 — Gunslinger rank 2's RETURN FIRE) is the
 * fifth, and the first TALENT-vector member: a genuine `on: "damage", optional: true` Reaction in
 * exactly `npcf_rebound_ronin`'s shape (a ranged hit on the carrier raises a 1/round offer to the
 * DEFENDER; the counter-attack itself is a filed demand surfaced as an advisory). It rides
 * `pilotEffectIds`, so the pilot-vector gather reaching it is the entry working as authored — its
 * entry test (`packs/core-rulebook/entries/talents/gunslinger.2.test.ts`) proves the offer and
 * both declines. Its content never had an adversarial review (the content wave's verifiers never
 * ran); that is owed on the content, not on this accounting.
 *
 * `t_duelist:2` (`ll1-granted-reactions` 3.2, Blademaster's Parry and Deflect) is the sixth: two
 * optional damage-window offers on the talent vector, proven by
 * `packs/core-rulebook/entries/talents/duelist.2.test.ts`.
 *
 * `npcf_regenerator_monstrosity` and `npcf_regenerator_exotic` (`npc-gaps` 2.6/2.7) are the seventh
 * and eighth: an automatic `match: { dtype: "energy", dealt: true }` clause on the NPC feature vector
 * that marks the carrier Regenerator Suppressed, proven by `regenerator-monstrosity.test.ts`.
 */
const INTENDED_PILOT_VECTOR_CARRIER_IDS = ["npcf_aggression_berserker", "npcf_rebound_ronin", "npcf_regenerator_exotic", "npcf_regenerator_monstrosity", "npcf_spined_monstrosity", "pg_stealth_hardsuit", "t_duelist:2", "t_gunslinger:2"];

/**
 * Real ids off the shipped overlay for each of the three lists `combatantEffectIds` pools into the
 * new gather. Real, not invented: a lookup miss would make the new gather return `[]` for a reason
 * that has nothing to do with the corpus being damage-clause-free, and every arm below would pass
 * vacuously.
 */
const REAL_PILOT_VECTOR_IDS = {
  pilotEffectIds: ["t_bonded:1", "cb_neurolink_targeting"],
  frameEffectIds: ["everest_initiative", "everest_replaceable_parts"],
  pilotGearEffectIds: ["pg_stealth_hardsuit", "pg_mobility_hardsuit", "pg_patch"],
};

/** Hang the real pilot/frame/gear effect ids on a combatant, so `compileAutomaticOutcome`'s new
 * pilot gather actually walks something. Identity is the pre-change control. */
function withPilotVector(c: Combatant): Combatant {
  return { ...c, base: { ...c.base, ...REAL_PILOT_VECTOR_IDS } };
}
const asIs = (c: Combatant): Combatant => c;

type Decorate = (c: Combatant) => Combatant;

describe("compileAutomaticOutcome — the pilot-vector gather is INERT over every shipped on:'damage' carrier (decisions/0166)", () => {
  test("the pre-flight the arms below depend on: every real id used here resolves in the shipped overlay, and each of the five carriers is present", () => {
    for (const id of [...REAL_PILOT_VECTOR_IDS.pilotEffectIds, ...REAL_PILOT_VECTOR_IDS.frameEffectIds, ...REAL_PILOT_VECTOR_IDS.pilotGearEffectIds]) {
      expect(SHIPPED[id]).toBeDefined();
    }
    for (const id of SHIPPED_DAMAGE_CARRIER_IDS) expect(SHIPPED[id]).toBeDefined();
  });

  test("the measurement itself, re-taken: sweeping EVERY shipped overlay id through the new pilot gather yields the status carriers plus the six intended non-status carriers, and nothing else", () => {
    // `gatherPilotHandlers` is id-keyed and source-agnostic, so handing it an overlay id finds that
    // entry's `on: "damage"` clauses whatever vector really carries the id. Sweeping the WHOLE
    // corpus one id at a time is therefore the direct re-measurement of `decisions/0166`'s claim:
    // if any pilot-gear / frame / talent / core-bonus / system / tag entry had grown a damage
    // clause since `e17b7970`, its id would appear in this list and the inertness argument would
    // no longer hold. Five of the six that appear are status entries — and a status NAME is never
    // minted into `pilotEffectIds`/`frameEffectIds`/`pilotGearEffectIds`, which carry compendium
    // ids (`pg_*`, `t_*:N`, `cb_*`, frame-trait slugs) — so the pilot vector reaches none of them.
    // The rest are the deliberate non-status carriers: `pg_stealth_hardsuit`, the one this whole
    // project exists to enable, plus the three npc-feature-vector entries and the one talent-vector
    // entry (`t_gunslinger:2`) named above.
    //
    // THIS ASSERTION IS A TRIPWIRE, NOT BOOKKEEPING. `decisions/0166` justified the widening with
    // a measurement taken at one sha, and a measurement rots the moment anyone authors content.
    // Pinning the exact set converts it into a fact that stays true or goes red. If it fails for
    // an id you did not expect, do NOT just add the id here: a new non-status damage carrier means
    // some entry now fires where it previously could not, and the right move is to check that its
    // author intended that and that its own entry test proves it. (This test has already earned its
    // keep once — it went red on `pg_stealth_hardsuit` the moment Phase 2 authored the clause.)
    const carriers = Object.keys(SHIPPED)
      .filter((id) => gatherPilotHandlers({ carrierId: "B", pilotEffectIds: [id], overlay: SHIPPED, family: "damage" }).length > 0)
      .sort();
    expect(carriers).toEqual([...SHIPPED_DAMAGE_CARRIER_IDS, ...INTENDED_PILOT_VECTOR_CARRIER_IDS].sort());
  });

  test("Personal Shield: the automatic self-clear fires identically with and without the pilot vector on the target", () => {
    const scenario = (decorate: Decorate): ReactionContext => {
      const state = combat(mech("A"), decorate(npc("B", [{ name: "Personal Shield", expiry: { kind: "until_removed" } }])));
      return ctx({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, overlay: SHIPPED });
    };
    const widened = gatherReaction(scenario(withPilotVector));
    expect(widened).toEqual(gatherReaction(scenario(asIs)));
    expect(widened.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove").map((s) => ({ target: s.target, status: s.status }))).toEqual([
      { target: "B", status: "Personal Shield" },
    ]);
  });

  test("Covering Fire Watcher: the source-scoped two-status clear fires identically with and without the pilot vector on the target", () => {
    const scenario = (decorate: Decorate): ReactionContext => {
      // Both mechs, mirroring this file's own `SOURCE_SCOPED_OVERLAY` arms above: `activate_unit`
      // opens the PC side's turn, so an npc attacker can't be activated here.
      const target = decorate(mech("P", [{ name: "Covering Fire Watcher", expiry: { kind: "until_removed" }, source: "P" }]));
      const attacker = mech("Q", [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "P" }]);
      const state = combat(attacker, target);
      return ctx({ state, attacker: state.combatants["Q"]!, target: state.combatants["P"]!, overlay: SHIPPED });
    };
    const widened = gatherReaction(scenario(withPilotVector));
    expect(widened).toEqual(gatherReaction(scenario(asIs)));
    const removed = widened.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove").map((s) => ({ target: s.target, status: s.status }));
    expect(removed).toContainEqual({ target: "Q", status: "Covering Fire Mark" });
    expect(removed).toContainEqual({ target: "P", status: "Covering Fire Watcher" });
  });

  test("Argonaut Shield: the bespoke split_pending_damage filter still resolves the partner — the split path is undisturbed by a pilot gather in the SAME loop", () => {
    // The named risk (`decisions/0166` Consequences): `compileAutomaticOutcome` owns
    // `split_pending_damage`'s bespoke filter (`builtinsLedger.ts:68` records it as a builtin
    // reachable from this one call site), and this is the sole carrier of that atom.
    const scenario = (decorate: Decorate): ReactionContext => {
      const target = decorate(npc("B", [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }], { x: 5, y: 0 }));
      const state = combat(mech("A", [], { x: 0, y: 0 }), target, mech("D", [], { x: 6, y: 0 }));
      return ctx({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, overlay: SHIPPED });
    };
    const widened = gatherReaction(scenario(withPilotVector));
    expect(widened).toEqual(gatherReaction(scenario(asIs)));
    expect(widened.split).toEqual({ partnerId: "D" });
  });

  test("Leadership Die: the OPTIONAL clause is still skipped by the automatic gather and still reached by the offer compiler under its unchanged prompt id", () => {
    // Two things at once. (a) `optional: true` keeps it out of `compileAutomaticOutcome` — so the
    // widening did not turn an offer into an automatic. (b) `compileAuthoredOffers` still indexes
    // it at the same `B#0` position even after ITS OWN Phase 7.2 widening (status THEN pilot,
    // `reactionRegistry.ts`'s own doc): `withPilotVector`'s ids carry no `on:"damage"` clause at
    // all (proven by the `describe` block above), so the combined status-then-pilot handler list
    // is identical in both scenarios — Leadership Die stays the one and only handler, at index 0.
    // A shifted id would silently strand every recorded answer in a retained log.
    const scenario = (decorate: Decorate, choices?: Record<string, string>): ReactionContext => {
      const state = combat(mech("A"), decorate(npc("B", [{ name: "Leadership Die", expiry: { kind: "until_removed" } }])));
      return ctx({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, overlay: SHIPPED, dice: scriptedDiceSource([4]), ...(choices ? { choices } : {}) });
    };
    // (a) no recorded answer → the deterministic decline default, nothing automatic.
    const unanswered = gatherReaction(scenario(withPilotVector));
    expect(unanswered).toEqual(gatherReaction(scenario(asIs)));
    expect(unanswered).toEqual({ resistant: false, steps: [] });
    // (b) the recorded ACCEPT under the unchanged prompt id still buys the 1d6 reduce.
    const accepted = gatherReaction(scenario(withPilotVector, { "B#0:B": AUTHORED_ACCEPT_OPTION }));
    expect(accepted).toEqual(gatherReaction(scenario(asIs, { "B#0:B": AUTHORED_ACCEPT_OPTION })));
    expect(accepted.reduce).toBe(4);
    expect(accepted.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove").map((s) => s.status)).toEqual(["Leadership Die"]);
  });

  test("Bondmate: the protector-gathered Intercede redirect still compiles and still fires under its unchanged prompt id", () => {
    const scenario = (decorate: Decorate): ReactionContext => {
      const target = decorate(npc("B", [], { x: 5, y: 0 }));
      const bonded = mech("D", [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }], { x: 6, y: 0 });
      const protector: Combatant = { ...bonded, base: { ...bonded.base, pilotEffectIds: ["t_bonded:2"] } }; // Intercede is rank 2.
      const state = combat(mech("A", [], { x: 0, y: 0 }), target, protector);
      return ctx({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, overlay: SHIPPED, choices: { "D#0:D": AUTHORED_ACCEPT_OPTION } });
    };
    const widened = gatherReaction(scenario(withPilotVector));
    expect(widened).toEqual(gatherReaction(scenario(asIs)));
    expect(widened.redirect).toEqual({ partnerId: "D" });
    expect(widened.spendReactionBy).toEqual([{ combatantId: "D", name: "intercede" }]);
  });
});

// ── The other half of the risk: the arms above prove a pilot gather that returns NOTHING changes
// nothing. These two prove a pilot handler that DOES arrive in the loop still leaves the status
// handlers' own behaviour intact — the split resolves, and the gather order is status THEN pilot.
// Test-authored content on a synthetic gear id, deliberately not a shipped entry: this block is
// about the ENGINE loop, and shadowing a real overlay id would blur that. ──────────────────────

const WITNESS_GEAR_ID = "test_pilot_gear_damage_witness";
const WITNESS_OVERLAY: LoadedOverlay = {
  ...SHIPPED,
  [WITNESS_GEAR_ID]: {
    id: WITNESS_GEAR_ID,
    effects: [
      {
        kind: "triggered",
        on: "damage",
        effect: [{ op: "add_status", status: "Pilot-Vector-Witness", until: { kind: "until_removed" }, target: "self" }],
      },
    ],
  },
};
const witnessCarrier = (c: Combatant): Combatant => ({ ...c, base: { ...c.base, pilotGearEffectIds: [WITNESS_GEAR_ID] } });

describe("compileAutomaticOutcome — a pilot-borne on:'damage' handler in the loop composes AFTER the status handlers and leaves them intact", () => {
  test("Argonaut Shield's split still resolves while a pilot-gear-borne clause fires in the same loop", () => {
    const target = witnessCarrier(npc("B", [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }], { x: 5, y: 0 }));
    const state = combat(mech("A", [], { x: 0, y: 0 }), target, mech("D", [], { x: 6, y: 0 }));
    const outcome = gatherReaction(ctx({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, overlay: WITNESS_OVERLAY }));
    expect(outcome.split).toEqual({ partnerId: "D" }); // the bespoke split filter, unchanged
    expect(outcome.steps).toEqual([{ op: "status_add", target: "B", status: "Pilot-Vector-Witness", expiry: { kind: "until_removed" }, source: "B" }]);
  });

  test("gather ORDER is status then pilot — the shipped status clause's step precedes the pilot-gear clause's", () => {
    const target = witnessCarrier(npc("B", [{ name: "Personal Shield", expiry: { kind: "until_removed" } }]));
    const state = combat(mech("A"), target);
    const outcome = gatherReaction(ctx({ state, attacker: state.combatants["A"]!, target: state.combatants["B"]!, overlay: WITNESS_OVERLAY }));
    expect(outcome.steps.map((s) => s.op)).toEqual(["status_remove", "status_add"]);
    expect(outcome.steps[0]).toMatchObject({ op: "status_remove", target: "B", status: "Personal Shield" });
    expect(outcome.steps[1]).toMatchObject({ op: "status_add", target: "B", status: "Pilot-Vector-Witness" });
  });
});

// ── Phase 7.2: `compileAuthoredOffers` widened to the npc-feature vector — a genuine Reaction
// (1/round, spends the reaction slot), unlike the resource-gated status offers above. A synthetic
// `npcf_*`-shaped id, deliberately not a shipped entry (Rebound's real entry is Phase 7.4's own
// job); this block is about the ENGINE mechanism — the gather, the budget key, and Phase 7.1's
// `resist_pending_damage` atom composing under `roll`. ────────────────────────────────────────

const REBOUND_ID = "npcf_test_rebound";
/**
 * Rebound's own shape: "you take damage from a ranged attack" (the `match`, real RAW-Phase 7.2
 * fact) → "Use → roll 1d6 → on 4+ resist" (`decisions/0083`/Q3(b)).
 */
const REBOUND_OVERLAY: LoadedOverlay = {
  ...SHIPPED,
  [REBOUND_ID]: {
    id: REBOUND_ID,
    effects: [
      {
        kind: "triggered",
        on: "damage",
        optional: true,
        match: { family: "damage", ranged: true },
        effect: [
          {
            op: "roll",
            count: 1,
            sides: 6,
            cmp: ">=",
            threshold: 4,
            on_hit: [{ op: "resist_pending_damage" }],
          },
        ],
      },
    ],
  },
};
const reboundCarrier = (c: Combatant): Combatant => ({ ...c, base: { ...c.base, npcFeatureEffectIds: [REBOUND_ID] } });

describe("compileAuthoredOffers — Phase 7.2: the npc-feature vector, and Phase 7.1's resist_pending_damage composing under roll", () => {
  const scenario = (choices?: Record<string, string>, dice: number[] = [], ranged = true): ReactionContext => {
    const state = combat(mech("A"), reboundCarrier(npc("B")));
    return ctx({
      state,
      attacker: state.combatants["A"]!,
      target: state.combatants["B"]!,
      overlay: REBOUND_OVERLAY,
      dice: scriptedDiceSource(dice),
      ranged,
      ...(choices ? { choices } : {}),
    });
  };

  test("a MELEE hit (ranged: false) never offers Rebound at all — the match: {ranged:true} gate", () => {
    const outcome = gatherReaction(scenario(undefined, [], false));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("offered under the npc-feature-vector prompt id (index 0 — B carries no statuses)", () => {
    expect(() => gatherReaction({ ...scenario(), interactive: true })).toThrow(NeedsDecisionSignal);
  });

  test("accept + a 4+ roll resists — the whole point of the Phase 7.1 slice: composes under roll, not pre-extracted", () => {
    const outcome = gatherReaction(scenario({ "B#0:B": AUTHORED_ACCEPT_OPTION }, [4]));
    expect(outcome.resistant).toBe(true);
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "B", name: REBOUND_ID }]);
  });

  test("accept + a sub-4 roll does not resist, but the reaction is still spent", () => {
    const outcome = gatherReaction(scenario({ "B#0:B": AUTHORED_ACCEPT_OPTION }, [2]));
    expect(outcome.resistant).toBe(false);
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "B", name: REBOUND_ID }]);
  });

  test("decline resists nothing and spends nothing", () => {
    const outcome = gatherReaction(scenario({ "B#0:B": DECLINE_OPTION }));
    expect(outcome).toEqual({ resistant: false, steps: [] });
  });

  test("a resist_pending_damage fired OUTSIDE the reaction window (not through gatherReaction) is a documented no-op advisory, never resistant", () => {
    // Same atom, interpreted directly (the shape a lifecycle trigger or an action would reach it
    // through) — `ctx.pendingDamageWindow` is unset, so it must NOT resist.
    const r = interpretEffect([{ op: "roll", count: 1, sides: 6, cmp: ">=", threshold: 4, on_hit: [{ op: "resist_pending_damage" }] }], {
      state: emptyEncounter("enc", "Arena"),
      actors: { self: "B" },
      dice: scriptedDiceSource([6]),
    });
    expect(r.pendingDamage).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("resist_pending_damage"))).toBe(true);
  });

  test("the 1/round reaction budget blocks a second offer the same round", () => {
    const state = combat(mech("A"), reboundCarrier(npc("B")));
    const alreadyUsed: EncounterState = { ...state, activation: { ...state.activation, reactionUses: { B: { [REBOUND_ID]: 1 } } } };
    const outcome = gatherReaction(ctx({ state: alreadyUsed, attacker: alreadyUsed.combatants["A"]!, target: alreadyUsed.combatants["B"]!, overlay: REBOUND_OVERLAY }));
    expect(outcome).toEqual({ resistant: false, steps: [] }); // no offer compiled at all — the budget gate is at compile time, mirroring this function's existing posture.
  });
});

const PARRY_ID = "t_test_parry";
/** Parry's trigger shape: a melee hit (`ranged: false, tech: false`), no 1/round cap of its own. */
const PARRY_OVERLAY: LoadedOverlay = {
  ...SHIPPED,
  [PARRY_ID]: {
    id: PARRY_ID,
    effects: [
      {
        kind: "triggered",
        on: "damage",
        optional: true,
        frequency: "unlimited",
        match: { family: "damage", hit: true, ranged: false, tech: false },
        effect: [{ op: "resist_pending_damage" }],
      },
    ],
  },
};

describe("compileAuthoredOffers — the damage window's tech fact and frequency: unlimited (ll1-granted-reactions 3.1)", () => {
  const parry = (over: { tech?: boolean; activation?: Partial<EncounterState["activation"]> } = {}): ReactionContext => {
    const base = combat(mech("A"), { ...npc("B"), base: { ...npc("B").base, pilotEffectIds: [PARRY_ID] } });
    const state: EncounterState = { ...base, activation: { ...base.activation, ...over.activation } };
    return ctx({
      state,
      attacker: state.combatants["A"]!,
      target: state.combatants["B"]!,
      overlay: PARRY_OVERLAY,
      ranged: false,
      hit: true,
      interactive: true,
      ...(over.tech !== undefined ? { tech: over.tech } : {}),
    });
  };
  const offered = (c: ReactionContext): boolean => {
    try {
      gatherReaction(c);
      return false;
    } catch (sig) {
      if (sig instanceof NeedsDecisionSignal) return true;
      throw sig;
    }
  };

  test("a melee hit (tech: false) offers it", () => {
    expect(offered(parry({ tech: false }))).toBe(true);
  });

  test("a tech hit never offers it, and neither does a window with no tech fact", () => {
    expect(offered(parry({ tech: true }))).toBe(false);
    expect(offered(parry())).toBe(false);
  });

  test("an unlimited reaction is offered again after its named cap was used this round", () => {
    expect(offered(parry({ tech: false, activation: { reactionUses: { B: { [PARRY_ID]: 1 } } } }))).toBe(true);
  });

  test("an unlimited reaction still needs the global reaction slot", () => {
    expect(offered(parry({ tech: false, activation: { reactionSlot: { B: 0 } } }))).toBe(false);
  });

  test("accepting spends the reaction under the feature id", () => {
    const outcome = gatherReaction({ ...parry({ tech: false }), interactive: false, choices: { "B#0:B": AUTHORED_ACCEPT_OPTION } });
    expect(outcome.resistant).toBe(true);
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "B", name: PARRY_ID }]);
  });
});
