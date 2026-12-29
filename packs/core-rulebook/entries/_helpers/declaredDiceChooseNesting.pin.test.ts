/**
 * PIN — no shipped `on:"attack"` + `match.phase:"declared"` clause nests a `choose` beneath
 * a dice-drawing atom's conditional branch (`preroll-projection-silent-failure` Phase 2,
 * D3/D5, item 2.5).
 *
 * **Why this exists.** `previewAttackDeclaredChoice`
 * (`packages/rules/src/encounter/resolve.ts`) discovers the first unanswered pre-roll
 * `choose` a declared-phase attack would raise — a server-side inspector projection, run
 * BEFORE the player targets anything. It now crosses dice-drawing atoms during discovery
 * (`projectionDiceSource()`, `packages/rules/src/dice.ts` — a constant, non-exhausting,
 * discovery-only source) instead of throwing on them, because at least one shipped clause
 * (`t_siege_specialist:2`'s declared-phase `force_save`) draws a d20 before a sibling atom
 * runs. That's safe TODAY only because no shipped declared-phase clause lets a roll's
 * PASS/FAIL (or HIT/MISS) branch decide whether a `choose` is reached — the one dice-drawer
 * in the corpus has no `choose` in either branch, and the one `choose` in the corpus sits in
 * a clause with no dice at all (two SIBLING top-level clauses on different pilot effects, not
 * one nesting the other). If a future re-author nests a `choose` inside a `force_save`'s
 * `on_pass`/`on_fail` or a `roll`'s `on_hit`/`on_miss` on a declared-phase attack clause,
 * discovery of that `choose` would start depending on `projectionDiceSource`'s constant face
 * — sometimes finding it, sometimes not, for a reason that has nothing to do with what the
 * player actually rolls. This pin catches that shape the day it ships, rather than leaving it
 * a silent, luck-dependent gap.
 *
 * **Structure — proven discriminating, not a tautology.** `violationsInEntry` is a small
 * pure function (a parsed entry in → a violation list out). It is exercised against BOTH the
 * real corpus (must be empty) AND a synthetic clause built in this file (must NOT be empty) —
 * see the "detector is discriminating" describe block below. A pin that only ever counts the
 * real corpus's own clauses (today: six declared-phase attack clauses, one dice-drawer, zero
 * nested chooses) and compares two numbers derived from that SAME sweep can never go red —
 * that shape was explicitly rejected for this pin; the synthetic mutation is what proves the
 * detector can actually fail.
 *
 * **KNOWN LIMIT — this is an allowlist, and closing it is a two-line chore with an owner.**
 * `isDiceDrawingBranchAtom` below enumerates exactly two ops, `force_save` and `roll`, because
 * those are the only atoms in the DSL today that both draw dice AND branch on the result. A
 * corpus pin is inherently an allowlist — it cannot police a shape nobody has taught it — so a
 * future dice-drawing branching atom under a THIRD op would go unswept, silently, with this
 * file still green. **If you are the author adding such an atom, closing this is your job and
 * it is small:** (1) add your op to `isDiceDrawingBranchAtom`'s union and its runtime check,
 * (2) add its conditional branch fields to `branchesOf`, (3) add the same fields to
 * `childAtomLists` so the deep walker descends through them, and (4) add a synthetic positive
 * case for your op beside the existing `force_save`/`roll` ones in the "detector is
 * discriminating" block — an op added to the first three without step 4 is an untested
 * extension, which is how an allowlist rots into decoration. Deliberately NOT auto-derived
 * from the atom schema: an atom that draws dice without branching (`extra_damage`'s optional
 * `dice` field) has no conditional child a `choose` could hide behind and must stay out, so
 * the list is a judgement about REACHABILITY, not a mechanical enumeration of dice users.
 *
 * **Cross-lane coupling — know this before you touch pack content.** This pin reads the real
 * shipped corpus, so it makes every lane's authoring load-bearing on its assertion: a pack
 * write in an unrelated project can redden this file. That is the intended cost (it is what
 * makes the pin a corpus guarantee rather than a fixture), but it means the scope boundary has
 * to be exact, not approximately right. Two shapes are pinned as explicitly OUT of scope, each
 * with its own negative-control test below: a resolved-phase (non-declared) clause, and a
 * `kind:"action"` clause — the latter because action clauses carry no `on` family and no
 * `match` at all, so `previewAttackDeclaredChoice`'s gather never reaches them and flagging
 * them would be a false positive that blocks unrelated authoring for no safety gain. Both
 * controls pair the identical atom tree against an in-scope clause that IS flagged, so they
 * prove exclusion-by-scope rather than merely returning an empty list.
 *
 * **Import discipline** (mirrors `test-helpers.ts` in this same directory): this file lives
 * IN the pack, so it reaches the engine only via `@lancer-vtt/rules` (the pack depends on the
 * engine, never the reverse — see `previewAttackDeclaredChoice.test.ts:156-164`'s own note on
 * why `loadEntry`/`loadRealSidecarEntry` isn't reused directly across that boundary).
 * Reading the pack's OWN sidecar files by relative path is fine.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseOverlayEntry, type EffectAtom, type OverlayEntry, type TriggeredEffect } from "@lancer-vtt/rules";

const OVERLAY_DIR = join(import.meta.dir, "../../sidecar/overlay");

function overlayFiles(): string[] {
  return [...new Bun.Glob("*.json").scanSync({ cwd: OVERLAY_DIR })].sort();
}

function loadOverlayEntry(file: string): OverlayEntry {
  const raw: unknown = JSON.parse(readFileSync(join(OVERLAY_DIR, file), "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped entry "${file}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

/** Every `triggered` clause on the entry whose `on:"attack"` fact-pattern names `phase:"declared"`. */
function declaredPhaseAttackClauses(entry: OverlayEntry): TriggeredEffect[] {
  return entry.effects.filter(
    (e): e is TriggeredEffect => e.kind === "triggered" && e.on === "attack" && e.match !== undefined && "phase" in e.match && e.match.phase === "declared",
  );
}

/** The two atom shapes that draw dice AND branch on the result (`interpret.ts`'s `interpretForceSave`/`interpretRoll`). `extra_damage`'s optional `dice` field draws but never branches — it has no conditional child a `choose` could hide behind, so it's out of scope for THIS check. */
function isDiceDrawingBranchAtom(a: EffectAtom): a is Extract<EffectAtom, { op: "force_save" | "roll" }> {
  return a.op === "force_save" || a.op === "roll";
}

/** The conditional branch bodies of a dice-drawing atom — the ONLY place reachability can depend on the rolled total. */
function branchesOf(a: Extract<EffectAtom, { op: "force_save" | "roll" }>): EffectAtom[][] {
  return a.op === "force_save" ? [a.on_fail ?? [], a.on_pass ?? []] : [a.on_hit ?? [], a.on_miss ?? []];
}

/** Every nested atom-list a control-flow atom can carry (mirrors `previewAttackDeclaredChoice.test.ts`'s own `someAtom` walker — duplicated narrowly across the engine/pack boundary rather than shared, since this file can't reach into that internal test file). */
function childAtomLists(a: EffectAtom): EffectAtom[][] {
  switch (a.op) {
    case "force_save":
      return [a.on_fail ?? [], a.on_pass ?? []];
    case "roll":
      return [a.on_hit ?? [], a.on_miss ?? []];
    case "if":
      return [a.then, a.else ?? []];
    case "choose":
      return a.options.map((o) => o.effect);
    case "for_each":
      return [a.effect];
    default:
      return [];
  }
}

/** Deep search: does `pred` hold for any atom in `atoms`, or anything nested under it (through `childAtomLists`)? The single generic recursive walker every check below rides. */
function someAtomDeep(atoms: readonly EffectAtom[], pred: (a: EffectAtom) => boolean): boolean {
  for (const a of atoms) {
    if (pred(a)) return true;
    for (const child of childAtomLists(a)) {
      if (someAtomDeep(child, pred)) return true;
    }
  }
  return false;
}

const isChoose = (a: EffectAtom): boolean => a.op === "choose";

type Violation = { entryId: string; diceOp: "force_save" | "roll" };

/**
 * Deep-walk `atoms`, flagging every dice-drawing atom (`force_save`/`roll`) whose
 * conditional branch(es) nest a `choose` ANYWHERE beneath them — not just directly, so a
 * `choose` buried under an intervening `if`/`for_each`/another `force_save` inside the
 * branch is still caught (`someAtomDeep` recurses through every atom's `childAtomLists`).
 */
function violationsInAtoms(entryId: string, atoms: readonly EffectAtom[]): Violation[] {
  const out: Violation[] = [];
  for (const a of atoms) {
    if (isDiceDrawingBranchAtom(a)) {
      for (const branch of branchesOf(a)) {
        if (someAtomDeep(branch, isChoose)) out.push({ entryId, diceOp: a.op });
      }
    }
    for (const child of childAtomLists(a)) {
      out.push(...violationsInAtoms(entryId, child));
    }
  }
  return out;
}

function violationsInEntry(entry: OverlayEntry): Violation[] {
  const out: Violation[] = [];
  for (const clause of declaredPhaseAttackClauses(entry)) {
    out.push(...violationsInAtoms(entry.id, clause.effect));
  }
  return out;
}

describe("no declared-phase attack clause nests a choose beneath a dice-drawing atom's branch (pin)", () => {
  const files = overlayFiles();

  test("the sidecar overlay is non-empty (a glob matching nothing would pass vacuously)", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  test("the real corpus has zero violations", () => {
    const violations = files.flatMap((f) => violationsInEntry(loadOverlayEntry(f)));
    expect(violations).toEqual([]);
  });

  test("the real corpus's SOLE declared-phase dice-drawer (t_siege_specialist:2) is actually exercised by this sweep — proves the check runs over content that HAS a dice-drawing atom, not just content that never does", () => {
    const siege = loadOverlayEntry("t_siege_specialist-2.json");
    const hasDiceDrawer = declaredPhaseAttackClauses(siege).some((clause) => someAtomDeep(clause.effect, isDiceDrawingBranchAtom));
    expect(hasDiceDrawer).toBe(true);
  });

  describe("detector is discriminating — proven against a synthetic violation, not just a clean corpus", () => {
    test("a choose nested inside a force_save's on_fail (declared-phase attack clause) IS flagged", () => {
      const synthetic: OverlayEntry = {
        id: "t_synthetic_dice_choose_violation",
        effects: [
          {
            kind: "triggered",
            on: "attack",
            match: { family: "attack", phase: "declared" },
            effect: [
              {
                op: "force_save",
                stat: "hull",
                dc: 10,
                actor: "target",
                on_fail: [
                  {
                    op: "choose",
                    prompt: "synthetic:choice",
                    options: [
                      { id: "a", label: "A", effect: [] },
                      { id: "b", label: "B", effect: [] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      expect(violationsInEntry(synthetic)).toEqual([{ entryId: "t_synthetic_dice_choose_violation", diceOp: "force_save" }]);
    });

    test("a choose nested inside a roll's on_hit (declared-phase attack clause) IS flagged", () => {
      const synthetic: OverlayEntry = {
        id: "t_synthetic_roll_choose_violation",
        effects: [
          {
            kind: "triggered",
            on: "attack",
            match: { family: "attack", phase: "declared" },
            effect: [
              {
                op: "roll",
                count: 1,
                sides: 6,
                threshold: 6,
                on_hit: [
                  {
                    op: "choose",
                    prompt: "synthetic:choice2",
                    options: [{ id: "a", label: "A", effect: [] }],
                  },
                ],
              },
            ],
          },
        ],
      };
      expect(violationsInEntry(synthetic)).toEqual([{ entryId: "t_synthetic_roll_choose_violation", diceOp: "roll" }]);
    });

    test("the SAME choose moved OUTSIDE the branch — a sibling, unconditionally reached regardless of the roll — is NOT flagged (proves this isn't just 'a choose anywhere near a dice-drawing atom', matching the real corpus's own siege/walking-armory shape: a dice-drawer and a choose can coexist in a clause/entry as long as neither gates the other)", () => {
      const synthetic: OverlayEntry = {
        id: "t_synthetic_sibling_choose_control",
        effects: [
          {
            kind: "triggered",
            on: "attack",
            match: { family: "attack", phase: "declared" },
            effect: [
              { op: "force_save", stat: "hull", dc: 10, actor: "target", on_fail: [] },
              {
                op: "choose",
                prompt: "synthetic:choice3",
                options: [
                  { id: "a", label: "A", effect: [] },
                  { id: "b", label: "B", effect: [] },
                ],
              },
            ],
          },
        ],
      };
      expect(violationsInEntry(synthetic)).toEqual([]);
    });

    test("a choose nested beneath a dice-drawing atom OUTSIDE a declared-phase attack clause (e.g. a resolved-phase or non-attack clause) is NOT flagged — this pin's scope is declared-phase attack only, matching previewAttackDeclaredChoice's own scope", () => {
      // ONE atom tree, used twice — same discrimination discipline as the kind:"action"
      // control below. "expect([])" alone cannot tell "correctly out of scope" apart from
      // "the detector flags nothing"; pairing the identical atoms against a declared-phase
      // clause that IS flagged proves the PHASE is what excluded it.
      const violatingAtoms: EffectAtom[] = [
        {
          op: "force_save",
          stat: "hull",
          dc: 10,
          actor: "target",
          on_fail: [
            {
              op: "choose",
              prompt: "synthetic:choice4",
              options: [{ id: "a", label: "A", effect: [] }],
            },
          ],
        },
      ];

      const asResolvedPhase: OverlayEntry = {
        id: "t_synthetic_out_of_scope_phase",
        effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "resolved", hit: true }, effect: violatingAtoms }],
      };
      expect(violationsInEntry(asResolvedPhase)).toEqual([]);

      // The control: the SAME atoms on a DECLARED-phase clause are flagged.
      const asDeclaredPhase: OverlayEntry = {
        id: "t_synthetic_out_of_scope_phase_control",
        effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: violatingAtoms }],
      };
      expect(violationsInEntry(asDeclaredPhase)).toEqual([{ entryId: "t_synthetic_out_of_scope_phase_control", diceOp: "force_save" }]);
    });

    /**
     * The CROSS-LANE scope boundary, pinned rather than assumed. This pin reads real pack
     * content, so once it is on `main` every lane's authoring becomes load-bearing on it —
     * and the obvious way for that to go wrong is an over-broad sweep flagging a clause
     * shape it was never meant to police. A `kind: "action"` clause is the case that
     * matters in practice: it carries no `on` family and no `match` at all (see the
     * `OverlayEffect` union — the action arm is `{ kind, activation, effect }`), so it is
     * excluded by `declaredPhaseAttackClauses`' FIRST conjunct, `e.kind === "triggered"`,
     * before `on`/`match.phase` are ever consulted. That is a code-read argument; this test
     * is the measurement, and the measurement is what a future reader should trust.
     *
     * `previewAttackDeclaredChoice` never fires an `on_attack_declared` gather over action
     * clauses, so a dice-drawing action atom cannot affect that probe's discovery no matter
     * how it nests — which is exactly why widening this pin to cover them would be a false
     * positive rather than extra safety.
     */
    test("a choose nested beneath a dice-drawing atom inside a kind:'action' clause is NOT flagged — action clauses carry no on/match and are out of previewAttackDeclaredChoice's gather entirely", () => {
      // ONE atom tree, used twice — the discrimination proof is local to this test rather
      // than split across files. An "expect([])" on its own cannot distinguish "correctly
      // out of scope" from "the detector is broken and flags nothing"; pairing the identical
      // atoms under a triggered declared-phase clause (flagged) against a kind:"action"
      // clause (not flagged) proves the CLAUSE KIND is what excluded it, and nothing else.
      const violatingAtoms: EffectAtom[] = [
        {
          op: "force_save",
          stat: "hull",
          dc: 10,
          actor: "target",
          on_fail: [
            {
              op: "choose",
              prompt: "synthetic:choice5",
              options: [{ id: "a", label: "A", effect: [] }],
            },
          ],
        },
      ];

      const asActionClause: OverlayEntry = {
        id: "t_synthetic_action_clause",
        effects: [{ kind: "action", activation: "quick", effect: violatingAtoms }],
      };
      expect(violationsInEntry(asActionClause)).toEqual([]);

      // The control: the SAME atoms, moved into a declared-phase attack clause, ARE flagged.
      const asDeclaredAttackClause: OverlayEntry = {
        id: "t_synthetic_action_clause_control",
        effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: violatingAtoms }],
      };
      expect(violationsInEntry(asDeclaredAttackClause)).toEqual([{ entryId: "t_synthetic_action_clause_control", diceOp: "force_save" }]);
    });
  });
});
