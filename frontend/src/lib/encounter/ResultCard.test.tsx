/**
 * `<ResultCard>`'s routing and sections, rendered through `react-dom/server`'s
 * `renderToStaticMarkup`, which needs no DOM (a static first render is all these assertions read).
 * The attack card's interaction — the toggle, the collapsed breakdown, the group layout — is
 * exercised against a real DOM in `AttackCard.render.test.tsx`. The narrator's wording is pinned by
 * `packages/rules/src/encounter/narrate/narrate.golden.test.ts`; this file checks which card a
 * resolution gets and that the narrated text reaches it.
 *
 * The ledger's own unit tests (`summarizeSteps`) went with the ledger (`narration-ledger-retirement`
 * 5.1). What they pinned — accuracy and save sources, advantage, cover — is pinned on the narrator's
 * rows by the golden test.
 */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolutionAbout, type ResolvedStep } from "@lancer-vtt/domain";
import { DETECT_FAILED_NOTE, MINE_DETONATES_NOTE, MINE_DISARMED_NOTE, detectPassedNote, resolveMineDetection, resolveMineDisarm, scriptedDiceSource, spawnMine } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { ResultCard } from "./ResultCard";

const names: Record<string, string> = { atk: "Lancer", tgt: "Goblin", tgt2: "Brigand" };
const nameOf = (id: string) => names[id] ?? id;

describe("ResultCard routing: anything with an attack roll is an AttackCard; the rest is an EventCard (narration-ledger-retirement 5.1)", () => {
  const twoTargetSteps: ResolvedStep[] = [
    { op: "to_hit", attacker: "atk", target: "tgt", d20: 20, accuracy: 0, bonus: 0, total: 20, vs: "evasion", defense: 10, result: "crit" },
    { op: "damage", dtype: "explosive", dice: [3, 3], bonus: 0, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, crit: true },
    { op: "hp_delta", target: "tgt", delta: -6 },
    { op: "to_hit", attacker: "atk", target: "tgt2", d20: 12, accuracy: 0, bonus: 0, total: 12, vs: "evasion", defense: 10, result: "hit" },
    { op: "damage", dtype: "explosive", dice: [2, 2], bonus: 0, preMitigation: 4, ap: false, armor: 0, resisted: false, final: 4, crit: false },
    { op: "hp_delta", target: "tgt2", delta: -4 },
  ];

  test("a two-target area attack is ONE attack card: a per-target row each, and the narrator's story + `vs <target>` dividers in the breakdown", () => {
    const html = renderToStaticMarkup(<ResultCard steps={twoTargetSteps} nameOf={nameOf} kind="attack" />);
    expect(html).toContain('class="ac"');
    expect(html).toContain("2 TARGETS");
    expect(html).toContain("Lancer attacks — Goblin CRITICAL HIT 6, Brigand HIT 4.");
    expect(html).toContain("ac-row-divider");
    expect(html).not.toContain("ac-event");
  });

  // INVERTED by `narration-ledger-retirement` 3.4: this was the last list with a `to_hit` the
  // narrator declined (a step recorded before the first of several heads), so its breakdown fell
  // back to ledger lines. That step now opens the narrated receipt as a preamble. Synthetic on
  // purpose: no shipped content records it.
  test("a step before the first of several `to_hit`s narrates as a preamble in the attack card's breakdown", () => {
    const preambleSteps: ResolvedStep[] = [{ op: "hp_delta", target: "tgt", delta: -1 }, ...twoTargetSteps];
    const html = renderToStaticMarkup(<ResultCard steps={preambleSteps} nameOf={nameOf} kind="attack" />);
    expect(html).toContain("2 TARGETS");
    expect(html).toContain("ac-grid");
    expect(html).toContain("Goblin takes 1 damage.");
  });

  test("a Barrage shot renders as an attack card whose breakdown keeps the narrator's BARRAGE / AUX RIDER rows", () => {
    const shot: ResolvedStep[] = [
      { op: "to_hit", attacker: "atk", target: "tgt", d20: 15, accuracy: 0, bonus: 3, total: 18, vs: "evasion", defense: 8, result: "hit" },
      { op: "damage", dtype: "kinetic", dice: [5], sides: 6, bonus: 0, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "tgt", source: { kind: "weapon", name: "Assault Rifle" } },
      { op: "hp_delta", target: "tgt", delta: -5 },
    ];
    const about: ResolutionAbout = { actor: "atk", weapon: { name: "Assault Rifle" }, barrage: true, noBonus: true };
    const html = renderToStaticMarkup(<ResultCard steps={shot} nameOf={nameOf} kind="barrage" about={about} />);
    expect(html).toContain("Lancer fires the Assault Rifle at Goblin");
    expect(html).toContain("one shot of the Barrage");
    expect(html).toContain("AUX RIDER");
    expect(html).toContain("Assault Rifle · 18 beats EVA 8");
  });

  // INVERTED by `narration-ledger-retirement` 5.1: this was "stays on the ledger card".
  test("no attack roll (a thrown save-forcing item) is an event card: the narrated story over the receipt grid", () => {
    const steps: ResolvedStep[] = [{ op: "save", actor: "tgt", against: "agility", d20: 4, accuracy: 0, bonus: 0, total: 4, dc: 10, result: "fail" }];
    const about: ResolutionAbout = { actor: "atk", action: "pg_frag_grenades:0", item: { name: "Frag Grenades", id: "pg_frag_grenades" } };
    const html = renderToStaticMarkup(<ResultCard steps={steps} nameOf={nameOf} kind="action" about={about} />);
    expect(html).toContain("ac-event");
    expect(html).toContain("Lancer uses the Frag Grenades — Goblin FAIL.");
    expect(html).toContain("ac-grid");
    expect(html).not.toContain("TARGETS");
  });
});

describe("ResultCard warnings render (resolver-warnings-wire-through Phase 2)", () => {
  const missStep: ResolvedStep[] = [
    { op: "to_hit", attacker: "atk", target: "tgt", d20: 3, accuracy: 0, bonus: 0, total: 3, vs: "evasion", defense: 10, result: "miss" },
  ];
  const saveOnly: ResolvedStep[] = [{ op: "save", actor: "tgt", against: "agility", d20: 4, accuracy: 0, bonus: 0, total: 4, dc: 10, result: "fail" }];

  test("given warnings, an attack card renders its own warnings section with the warning text", () => {
    const html = renderToStaticMarkup(
      <ResultCard steps={missStep} nameOf={nameOf} kind="attack" warnings={["Goblin is IMMUNE to kinetic damage — no effect."]} />,
    );
    expect(html).toContain("ac-warnings");
    expect(html).toContain("Goblin is IMMUNE to kinetic damage");
  });

  test("given warnings, an event card renders its warnings section too", () => {
    const html = renderToStaticMarkup(<ResultCard steps={saveOnly} nameOf={nameOf} kind="attack" warnings={["Goblin is IMMUNE to Impaired."]} />);
    expect(html).toContain("ac-event");
    expect(html).toContain("ac-warnings");
    expect(html).toContain("Goblin is IMMUNE to Impaired.");
  });

  test("given no warnings prop, the card renders no warnings section at all", () => {
    const html = renderToStaticMarkup(<ResultCard steps={missStep} nameOf={nameOf} kind="attack" />);
    expect(html).not.toContain("warnings");
  });

  test("given an empty warnings array, the card renders no warnings section (not an empty one)", () => {
    const html = renderToStaticMarkup(<ResultCard steps={missStep} nameOf={nameOf} kind="attack" warnings={[]} />);
    expect(html).not.toContain("warnings");
  });

  // REPLACED by `narration-ledger-retirement` 5.1: the ledger kept resource keys behind a collapsed
  // COMBAT AUDIT fold. The narrator leaves `resource_delta` bookkeeping out (`NARRATED_OPS`' note),
  // so a card now shows no raw key at all, collapsed or not.
  test("resource-key bookkeeping is not on the card", () => {
    const steps: ResolvedStep[] = [
      { op: "save", actor: "tgt", against: "agility", d20: 4, accuracy: 0, bonus: 0, total: 4, dc: 10, result: "fail" },
      { op: "status_add", target: "tgt", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" },
      { op: "resource_delta", target: "atk", key: "attack_ordinal_this_turn", delta: 1 },
    ];
    const html = renderToStaticMarkup(<ResultCard steps={steps} nameOf={nameOf} kind="attack" />);
    expect(html).toContain("Goblin gains Impaired");
    expect(html).not.toContain("attack_ordinal_this_turn");
    expect(html).not.toContain("COMBAT AUDIT");
  });
});

/**
 * The mine checks' card (`projects/mine-detect-disarm.md` 1.2). The steps are the engine's own,
 * emitted by `resolveMineDetection` / `resolveMineDisarm` over scripted dice, never hand-built.
 */
describe("the mine checks' closing row (Core p.106)", () => {
  const searcher = (systems: number): Combatant => ({
    id: "s", kind: "mech", name: "Scout", pos: squareCell(0, 0),
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 5, systems, allegiance: "pc" },
    current: { hp: 10 }, statuses: [],
  });
  const board = (mines: number): EncounterState => {
    let state = unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: searcher(0) })).state;
    for (let i = 0; i < mines; i++) {
      const mine = unwrap(spawnMine({ combatantId: `mine${i}`, name: "Mine", burstRadius: 1, damage: 3, damageType: "kinetic" }));
      state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...mine, pos: squareCell(2 + 2 * i, 0) } })).state;
    }
    return state;
  };
  const detect = (mines: number, d20: number) => resolveMineDetection({ state: board(mines), actorId: "s", dice: scriptedDiceSource([d20]) })!.steps;
  const mineNames: Record<string, string> = { s: "Scout", mine0: "Mine" };
  /** A mine check's rendered card, as static HTML. */
  const card = (steps: ResolvedStep[], action: string) =>
    renderToStaticMarkup(<ResultCard steps={steps} nameOf={(id) => mineNames[id] ?? id} kind={action} about={{ actor: "s", action, ...(action === "disarm_mine" ? { item: { name: "Mine" } } : {}) }} />);

  test("a failed sweep reads the same with a mine in range as with none", () => {
    const withMine = card(detect(1, 2), "detect_mine");
    expect(withMine).toEqual(card(detect(0, 2), "detect_mine"));
    expect(withMine).toContain("Scout sweeps for mines — FAIL.");
    expect(withMine).toContain(DETECT_FAILED_NOTE);
  });

  test("a pass names how many hidden mines it revealed, or that there were none", () => {
    expect(card(detect(2, 15), "detect_mine")).toContain("Scout sweeps for mines — PASS.");
    expect(card(detect(2, 15), "detect_mine")).toContain(detectPassedNote(2));
    expect(card(detect(0, 15), "detect_mine")).toContain(detectPassedNote(0));
  });

  test("a disarm says whether the mine was removed or went off", () => {
    const state = board(1);
    const adjacent = { ...state, combatants: { ...state.combatants, mine0: { ...state.combatants["mine0"]!, pos: squareCell(1, 0) } } };
    const pass = resolveMineDisarm({ state: adjacent, actorId: "s", mineId: "mine0", dice: scriptedDiceSource([15]) })!.steps;
    const fail = resolveMineDisarm({ state: adjacent, actorId: "s", mineId: "mine0", dice: scriptedDiceSource([2, 10, 10]) })!.steps;
    expect(card(pass, "disarm_mine")).toContain("Scout disarms the Mine — PASS.");
    expect(card(pass, "disarm_mine")).toContain(MINE_DISARMED_NOTE);
    const failCard = card(fail, "disarm_mine");
    expect(failCard).toContain("Scout disarms the Mine — FAIL.");
    expect(failCard).toContain(MINE_DETONATES_NOTE);
    // The burst's own row: the disarmer takes the mine's 3 kinetic.
    expect(failCard).toContain("Scout takes 3 damage.");
  });
});
