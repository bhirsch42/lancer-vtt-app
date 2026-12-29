/**
 * `advisorPanel` proofs: a pinned logic test that the ranking + collapsed-breakdown shape is as
 * specified, and the honesty check — the plan→aim mapping yields the SAME intent the CLI's
 * `planVerbs` would, proved end to end by
 * arming a plan, building the real intent from that draft the way `CombatApp.tsx`'s `fireAt`
 * does, and firing it (plus the move leg) at a REAL ws server — zero rejections.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, worldFor, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap, WS_ENCOUNTER_PATH } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { loginForToken } from "../game/restLogin";
import { openEncounterConnection } from "./useEncounter";
import type { RemoteEncounterController } from "./remoteEncounterController";
import { buildAttackIntent } from "./attackIntent";
import { planToArmedAction, rankAdvisorPlans } from "./advisorPanel";
import { cellLabel } from "./cellLabel";
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../../backend/src/testWorldEnv";
import backend from "../../../../backend/src/index";

const compendium = loadCoreCompendium();
const GM = "gm";

const RIFLE = {
  id: "rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  range: [{ kind: "range" as const, val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], coreActionIds: [], ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", coreActionIds: [], ...over },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function activate(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

/** Narrow `Turn` to its `"acting"` arm's actor, or `null` when nobody's acting — `Turn.actor` isn't visible on the `"idle"` arm. */
function turnActorId(s: EncounterState): string | null {
  const turn = s.activation.turn;
  return turn.phase === "acting" ? turn.actor : null;
}

describe("advisorPanel — pinned ranking + collapsed shape", () => {
  test("ranks plans, sorted highest-first, each row collapsed by default and matching the advisor's own numbers", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    state = activate(state, "A");

    const rows = rankAdvisorPlans({ state, actorId: "A", compendium });
    expect(rows.length).toBeGreaterThan(0);

    // Sorted highest-first (mirrors `rankMacroMoves`' own sort — pinned here, not re-derived).
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.score).toBeGreaterThanOrEqual(rows[i]!.score);

    // Every row reshapes its underlying `RankedMacroMove` verbatim — never a second derivation —
    // EXCEPT `reasoning`, which the panel composes so cells read the way the board's ruler labels
    // them. The old assertion here was `row.reasoning === row.ranked.reasoning`; that is now
    // genuinely obsolete rather than merely inconvenient, because the two strings are REQUIRED to
    // differ: `generator.ts` bakes the raw `world.key` pair (`Move to 6,4`) into its label and the
    // panel must show `Move to G5`. Pinning "identical" would pin the bug the change fixes.
    //
    // So pin the divergence instead of dropping the tie: the row's text must be the advisor's own
    // sentence with EXACTLY the cell substitution applied and nothing else. `cellLabel`'s own
    // absolute values are pinned separately (`cellLabel.test.ts`), so this isn't circular — this
    // asserts scope-of-divergence, that one asserts correctness of the label.
    //
    // **This is also the anti-drift pin for the composed sentence.** `advisorPanel.ts`'s
    // `planLabel`/`planReasoning` mirror `generator.ts`'s `MacroMove.label` + `advisor.ts`'s
    // `reasoning` word for word, which is a duplicate-sentence drift risk of exactly the shape the
    // shared `columnLabel` avoids. It's closed HERE and not by inspection: the expected side is
    // built FROM `row.ranked.reasoning` (the AI's own live output), so ANY rephrase upstream —
    // `Move to` → `Advance to`, `with` → `using`, a changed EV tail, different rounding — makes the
    // two sides disagree and reds this test. The mirror can't drift silently; it can only drift
    // loudly. (`Advance to`-style rephrases red via the un-substituted expected string; every other
    // word reds by plain inequality.)
    for (const row of rows) {
      expect(row.id).toBe(row.ranked.move.id);
      const destKey = worldFor(state).key(row.ranked.move.destination);
      const labelled = row.ranked.reasoning.replace(`Move to ${destKey}`, `Move to ${cellLabel(state, row.ranked.move.destination)}`);
      expect(row.reasoning).toBe(labelled);
      // …and no raw `x,y` coordinate pair survives anywhere in the row's text.
      expect(row.reasoning).not.toMatch(/\d+,\d+/);
      expect(row.score).toBe(row.ranked.score);
      expect(row.terms).toEqual(row.ranked.positionBreakdown.terms);
      expect(row.collapsed).toBe(true); // "collapsed by default" — a data field, not behavior
    }

    // At least one attack-bearing plan exists (target is in weapon range) — the interesting case
    // for the arm-on-click mapping below.
    expect(rows.some((r) => r.ranked.move.attack !== null)).toBe(true);

    // …and at least one plan actually MOVES, so the loop above really exercised the cell
    // substitution rather than passing over rows that never name a cell. Without this guard the
    // anti-drift pin could go quietly vacuous the day the ranking stops surfacing a moved plan —
    // every assertion would still pass while proving nothing about the label at all.
    expect(rows.some((r) => r.ranked.move.moved)).toBe(true);
  });

  test("an inactive/unresolved actor ranks to an empty panel (the advisor's own empty-state, not a special case here)", () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    // A hasn't been activated — `generateMacroMoves`/`rankMacroMoves` both return `[]`.
    expect(rankAdvisorPlans({ state, actorId: "A", compendium })).toEqual([]);
  });
});

describe("advisorPanel — planToArmedAction (pure mapping)", () => {
  test("an attack-bearing plan arms a fixed-target skirmish draft; a move-only plan arms nothing", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    state = activate(state, "A");
    // A generous k: an attack-bearing plan always outscores its same-destination "no attack"
    // sibling (the advisor's own attackBonus), so a bare-top-5 rank can legitimately have zero
    // move-only rows — widen k here to reliably surface one for this mapping proof.
    const rows = rankAdvisorPlans({ state, actorId: "A", compendium, k: 50 });

    const attackRow = rows.find((r) => r.ranked.move.attack !== null)!;
    const armed = planToArmedAction(state, attackRow.ranked.move);
    expect(armed.aim).toEqual({
      attackerId: "A",
      mode: "skirmish",
      weaponId: attackRow.ranked.move.attack!.weapon,
      profileId: "",
      accuracy: 0,
      fixedTargetId: "B",
    });
    // The "stay" plan (no move) never carries a destination to ghost.
    if (!attackRow.ranked.move.moved) expect(armed.moveDestinationKey).toBeNull();

    // The move-only "stay"/reposition plan (always offered, `generator.ts`) has nothing to arm.
    const moveOnlyRow = rows.find((r) => r.ranked.move.attack === null)!;
    const armedMoveOnly = planToArmedAction(state, moveOnlyRow.ranked.move);
    expect(armedMoveOnly.aim).toBeNull();
    expect(armedMoveOnly.moveDestinationKey).toBe(moveOnlyRow.ranked.move.moved ? worldFor(state).key(moveOnlyRow.ranked.move.destination) : null);
  });

  test("a Superheavy plan (a Barrage, Core p.70) arms a Barrage draft on the plan's committed mount", () => {
    const sh = { ...RIFLE, id: "sh", name: "Big Gun", mount: "Superheavy" };
    let state = arena(mech("A", { weapons: [sh], mounts: [{ type: "Heavy", slots: [{ weaponInstanceId: "sh" }] }] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    state = activate(state, "A");
    const move = rankAdvisorPlans({ state, actorId: "A", compendium, k: 50 }).find((r) => r.ranked.move.attack !== null)!.ranked.move;
    expect(move.attack!.intent.type).toBe("request_barrage");
    expect(planToArmedAction(state, move).aim).toEqual({ attackerId: "A", mode: "barrage", weaponId: "sh", profileId: "", accuracy: 0, mounts: ["mount:0"] });
  });

  test("a moved attack plan's destination is world.key-encoded, matching planVerbs' own `--to` value", () => {
    // Push B out to range 8 (still inside the rifle's range 10) so a legal destination that closes
    // distance exists among the pruned candidates — proves the destination key isn't hardcoded "stay".
    let state = arena(mech("A", { weapons: [RIFLE], speed: 4 }, squareCell(0, 0)), npc("B", {}, squareCell(8, 0)));
    state = activate(state, "A");
    const rows = rankAdvisorPlans({ state, actorId: "A", compendium, k: 50 });
    const movedRow = rows.find((r) => r.ranked.move.moved)!;
    expect(movedRow).toBeDefined();
    const armed = planToArmedAction(state, movedRow.ranked.move);
    expect(armed.moveDestinationKey).toBe(worldFor(state).key(movedRow.ranked.move.destination));
  });
});

/**
 * The honesty check, over a REAL ws server (mirrors `remoteEncounter.integration.test.ts`'s U1
 * harness): the plan→aim mapping's `ActionDraft` — rebuilt into a `RequestAttack` the exact way
 * `CombatApp.tsx`'s `fireAt` does (`buildAttackIntent(attackerId, {kind:"unit",id:fixedTargetId},
 * {weapon, profile, accuracy, reaction, choices})`) — reproduces `move.attack.intent` byte for
 * byte, AND both legs (move + attack) are accepted by a real server with zero rejections.
 */
describe("advisorPanel — honesty check (real ws)", () => {
  let server: ReturnType<typeof Bun.serve>;
  let url: string;
  let gameUrl: string;

  beforeAll(async () => {
    const b = backend as { fetch: (req: Request, server: unknown) => Response | Promise<Response>; websocket: unknown };
    server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
    url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
    gameUrl = `ws://localhost:${server.port}/ws/game`;
  });

  afterAll(() => {
    server.stop(true);
  });

  async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  async function connect(encounterId: string): Promise<RemoteEncounterController> {
    const token = await loginForToken({ hostKey: "gm" }, gameUrl);
    const { controller } = openEncounterConnection(encounterId, { url, token }, () => {});
    await waitFor(() => controller.connected);
    return controller;
  }

  test("armed-plan intent matches move.attack.intent verbatim, and firing it (plus the move leg) over real ws is zero-rejection", async () => {
    const G = await connect("advisor-honesty");

    // Seed a PC mech (a rifle) 3 cells from a real hostile — in range, so the top-ranked plan can
    // fire without moving, keeping the honesty check's attack leg unambiguous; a second scenario
    // below covers the moved case's destination separately (the pure-mapping test above).
    G.dispatch({ type: "add_combatant", actorId: G.actorId!, combatant: mech("atk", { weapons: [RIFLE] }, squareCell(0, 0)) });
    G.dispatch({ type: "add_combatant", actorId: G.actorId!, combatant: npc("foe", {}, squareCell(2, 0)) });
    await waitFor(() => G.getSnapshot().state.combatants["foe"] !== undefined);
    G.dispatch({ type: "activate_unit", actorId: G.actorId!, combatantId: "atk" });
    await waitFor(() => turnActorId(G.getSnapshot().state) === "atk");

    const state = G.getSnapshot().state;
    const rows = rankAdvisorPlans({ state, actorId: "atk", compendium });
    const attackRow = rows.find((r) => r.ranked.move.attack !== null);
    expect(attackRow).toBeDefined();
    const move = attackRow!.ranked.move;

    const armed = planToArmedAction(state, move);
    expect(armed.aim).not.toBeNull();
    const aim = armed.aim!;
    if (aim.mode !== "skirmish") throw new Error("expected a skirmish aim for an attack-bearing plan");

    // The SAME translation `CombatApp.tsx`'s `fireAt` applies to a "skirmish" aim (weapon/profile
    // fall back to `undefined` on an empty string, per `buildAttackIntent`'s own contract) — never
    // re-derived, just mirrored, so a drift in `fireAt`'s own shape would show up here too.
    const rebuilt = buildAttackIntent(aim.attackerId, { kind: "unit", id: aim.fixedTargetId! }, {
      weapon: aim.weaponId || undefined,
      profile: aim.profileId || undefined,
      accuracy: aim.accuracy,
      reaction: aim.reaction,
      choices: aim.choices,
    });
    expect(move.attack!.intent).toEqual(rebuilt);

    // Fire it for real. If the plan moves first, send that leg (the plan's own verbatim
    // `RequestMove`) before the attack — mirrors `planVerbs`' own ordering.
    const resolutionsBefore = G.resolutions.length;
    if (move.moveIntent) {
      const world = worldFor(state);
      const destKey = world.key(move.destination);
      G.sendIntent(move.moveIntent);
      await waitFor(() => {
        const pos = G.getSnapshot().state.combatants["atk"]?.pos;
        return pos != null && world.key(pos) === destKey;
      });
      expect(G.rejection).toBeNull();
    }
    G.sendIntent(rebuilt);
    await waitFor(() => G.resolutions.length > resolutionsBefore);
    expect(G.rejection).toBeNull();

    G.close();
  });
});
