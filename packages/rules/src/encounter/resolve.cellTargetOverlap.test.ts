/**
 * `combatantAtCell`'s deterministic **character-over-object** overlap preference. The
 * passable-object movement seam makes it legal for a character (mech/npc/pilot) to share a cell
 * with a passable object/deployable (a mech standing on a wreck, or in smoke), so a "first
 * map-order match" rule is genuinely ambiguous — the resolver needs a named, deterministic
 * tie-break rather than accidental object-insertion order.
 *
 * Also proves the tie-break composes safely with GM concealment (`concealed`) — `resolve()` runs
 * authority-side with full state and reads no `concealed` field here, so a concealed character
 * standing on a visible object resolves exactly like a visible one would; there is nothing in this
 * seam for a concealed occupant's identity to leak through (fog's shipped convention: rejects
 * never name a concealed blocker — `backend/src/fogOfWarWire.integration.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

const GM = "gm";

/** A plain Range-20 rifle — single-target ranged, no tags, attackBonus 0 (the d20 face IS the total). */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }],
};

/** A placed Size-1 mech (character kind) at `pos`, optionally GM-concealed. */
function mech(id: string, pos: Cell, opts: { concealed?: boolean } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    ...(opts.concealed !== undefined ? { concealed: opts.concealed } : {}),
  };
}

/** A placed passable object/deployable combatant at `pos` — a wreck/smoke shape. */
function object(id: string, pos: Cell, kind: "object" | "deployable" = "object"): Combatant {
  return {
    id,
    kind,
    name: id,
    pos,
    base: {
      maxHp: 20, armor: 0,
      evasion: 5,
      edef: 0,
      speed: 0,
      size: 1,
      maxStructure: undefined,
      maxStress: undefined,
      objectProfile: { cover: "hard", blocksMovement: false },
      allegiance: "npc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitTarget(r: Resolved): string | undefined {
  const step = r.steps.find((x): x is ToHitStep => x.op === "to_hit");
  return step?.target;
}

const attackCell = (x: number, y: number): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "cell", cell: squareCell(x, y) },
  weapon: "w_rifle",
  accuracy: 0,
});

/**
 * **Two dice shapes, not one — derived per test, not assumed.**
 *
 * Whether the extra Difficulty die is drawn depends on **who the resolved target is**, and this
 * file's whole point is that `combatantAtCell` resolves a shared cell to different targets across
 * its cases — so one shared dice script would be wrong for half the fixtures here.
 *
 * - When the resolved target is the **character** (`B`) co-located with the
 *   `objectProfile: { cover: "hard" }` object (`wreck`/`smoke`): the object is a
 *   THIRD PARTY to that attack, so its own cover still floors — the target still occupies the
 *   object's cover cell (the occupancy floor). One extra Difficulty d6 is drawn between the base
 *   d20 and the damage roll (verified by running the fixture and reading `to_hit.cover` — it comes
 *   back `"soft"`, `coverAcc: -1`). `d20=12, difficulty-die=1, damage d6=4` keeps the hit total
 *   (11) comfortably above the mech's evasion-8 — a hit, never a crit.
 * - When the resolved target IS the object itself (`wreck` alone on a cell, or a
 *   `{ kind: "unit" }` attack naming it directly): an object does not grant cover to a shot landing
 *   on it (`objectContributions`' `excludeCoverFrom: target.id`
 *   (`packages/domain/src/encounter/objectContributions.ts`) strips exactly its own contribution,
 *   verified `to_hit.cover` comes back `undefined`/no cover term). **No** Difficulty die is drawn —
 *   just the base d20 and the damage roll. `d20=12, damage d6=4` keeps the hit total (12) above the
 *   object's evasion-5 — a hit, never a crit.
 *
 * Both derived by actually running each fixture through `resolve()` with a tracing
 * dice source and reading the emitted `to_hit` step, not guessed from the diff.
 */
const DICE_TARGET_IS_CHARACTER = () => diceInputSource(scriptedDiceSource([12, 1, 4]));
const DICE_TARGET_IS_OBJECT = () => diceInputSource(scriptedDiceSource([12, 4]));

describe("mech-destruction Phase 1.3: combatantAtCell's character-over-object overlap preference", () => {
  test("a character and an object sharing a cell resolve to the CHARACTER (object added first)", () => {
    const s = arena([mech("A", squareCell(0, 0)), object("wreck", squareCell(5, 5)), mech("B", squareCell(5, 5))]);
    // Target resolves to B (the character) — wreck is a third party, its cover still floors B's degree to soft.
    const r = resolved(resolve({ state: s, intent: attackCell(5, 5), input: DICE_TARGET_IS_CHARACTER() }));
    expect(toHitTarget(r)).toBe("B");
  });

  test("...and the SAME preference holds with the character added first — deterministic regardless of insertion order", () => {
    const s = arena([mech("A", squareCell(0, 0)), mech("B", squareCell(5, 5)), object("wreck", squareCell(5, 5))]);
    const r = resolved(resolve({ state: s, intent: attackCell(5, 5), input: DICE_TARGET_IS_CHARACTER() }));
    expect(toHitTarget(r)).toBe("B");
  });

  test("an object ALONE on a cell (no character overlapping) stays targetable by cell-click", () => {
    const s = arena([mech("A", squareCell(0, 0)), object("wreck", squareCell(5, 5))]);
    // Target resolves to wreck itself — an object never covers itself, so no Difficulty die.
    const r = resolved(resolve({ state: s, intent: attackCell(5, 5), input: DICE_TARGET_IS_OBJECT() }));
    expect(toHitTarget(r)).toBe("wreck");
  });

  test("a `deployable` kind (smoke) loses to a character exactly like an `object` kind (wreck) does", () => {
    const s = arena([mech("A", squareCell(0, 0)), object("smoke", squareCell(5, 5), "deployable"), mech("B", squareCell(5, 5))]);
    // The `object()` helper stamps `objectProfile: { cover: "hard" }` regardless of the `kind` param, so
    // this "deployable" fixture DOES carry a cover profile (checked, not assumed) — target resolves to B
    // (the character), the deployable is a third party, its cover still floors B's degree to soft.
    const r = resolved(resolve({ state: s, intent: attackCell(5, 5), input: DICE_TARGET_IS_CHARACTER() }));
    expect(toHitTarget(r)).toBe("B");
  });

  test("a CONCEALED character standing on a visible object still wins the preference — no concealed-unit leak", () => {
    const s = arena([
      mech("A", squareCell(0, 0)),
      object("wreck", squareCell(5, 5)),
      mech("B", squareCell(5, 5), { concealed: true }),
    ]);
    // The concealed mech resolves exactly like a visible one would: `combatantAtCell`
    // reads no `concealed` field, so its determinism can't be swayed by concealment —
    // there is nothing here for a concealed occupant's identity to leak through. Target
    // resolves to B (the character), so wreck's cover still floors B same as the plain case above.
    const r = resolved(resolve({ state: s, intent: attackCell(5, 5), input: DICE_TARGET_IS_CHARACTER() }));
    expect(toHitTarget(r)).toBe("B");
  });

  test("a `{ kind: \"unit\" }` attack still names the object directly, unaffected by an overlapping character", () => {
    const s = arena([mech("A", squareCell(0, 0)), object("wreck", squareCell(5, 5)), mech("B", squareCell(5, 5))]);
    const direct: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "wreck" }, weapon: "w_rifle", accuracy: 0 };
    // Target IS wreck itself (named directly) — an object never covers itself, so no Difficulty die.
    const r = resolved(resolve({ state: s, intent: direct, input: DICE_TARGET_IS_OBJECT() }));
    expect(toHitTarget(r)).toBe("wreck");
  });
});
