/**
 * Entry test — `t_exemplar:1` (Exemplar rank 1, "Exemplar's Mark", `ll0-dsl-primitives-7`
 * hand-back session — the mark-grant clause, `t_exemplar:1`'s own final two demands).
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_exemplar.ranks[0]): "The first time on your
 * turn that you attack a hostile character within Range 3, hit or miss, you may give them the
 * Exemplar's Mark as a free action. Characters can only have one Exemplar's Mark at a time –
 * new marks from any character replace existing marks. The character has the Exemplar's Mark
 * until the start of your next turn, and while they have it, you gain the Valiant Aid Reaction
 * …" (the reaction half is a SEPARATE entity, `entries/statuses/exemplars-mark.ts`, shipped by
 * `third-party-reactions`; this entry test covers only the MARK-GRANT clause on the talent itself).
 *
 * A `triggered` clause, `on: "attack"`, `match: { family: "attack", phase: "declared",
 * firstAttackThisTurn: true }` — "hit or miss" falls out for free because `phase: "declared"`
 * fires BEFORE the roll, so the clause never gates on `hit`/`crit` at all. `condition:
 * and(hostile_to(who:"target", relativeTo:"attacker"), range_to(who:"target", relativeTo:"self",
 * max:3))`. Effect: `[remove_status(status, target:"target"),
 * add_status(...)]`.
 *
 * **Range 3 reads the live map:** `range_to` measures from the attacker to the target on the
 * encounter's grid (an unplaced combatant reads false), so `fireAt` places both with real
 * `place_token` commands — the target 3 cells away for "in range", 5 for "out of range". The
 * "in range" positive case is the reachability proof that the declared-phase `FireContext`
 * carries the state the condition needs.
 *
 * **`optional-effect-prompts` Phase 3 (2026-08-05) — RAW's "you may" is now a real pre-declared
 * player choice.** The clause carries `requiresOptIn: true` + `name: "exemplar_mark"`, gated in
 * `triggerBus.ts`'s `fireTrigger`: it fires only when the intent carries the literal string
 * `"true"` under the recorded-choice key `optIn:exemplar_mark`. Any other value, or the key never
 * being recorded, DECLINES (D5's fail-closed default). **Authored default: `optInDefault: true`**
 * — the checkbox starts TICKED, because `firstAttackThisTurn` IS RAW's own window (D6): declining
 * on the qualifying attack forfeits the mark for the WHOLE TURN, not just that attack, so a
 * pre-ticked box avoids an accidental forfeiture. This entry test's HIT/MISS/PER-TARGET/adversarial/
 * same-target-reassign tests all now pass the opt-in explicitly, and every existing negative
 * control below ALSO passes it — otherwise the opt-in gate declines FIRST (before the control's
 * own named variable is ever reached) and the control would keep passing for the WRONG reason.
 * A dedicated "does not fire without the flag" test proves the ungated path still declines.
 *
 * **PC content sweep (2026-09-25) — supersedes the `firstAttackThisTurn` gate described above.**
 * The clause is gated on `on_turn(self)` (an Overwatch on someone else's turn never marks) and
 * capped once per own turn (`per: "own_turn"`), so "the first time" counts only attacks at a
 * hostile within Range 3. A separate effect-less clause with the same gate and cap spends it even
 * when the opt-in is declined, which keeps "declining forfeits the mark for the turn". The
 * "already spent" control sets that cap counter (`SPENT_THIS_TURN`); the room-level proofs are
 * `backend/src/firstAttackOnYourTurn.test.ts`.
 *
 * **PER-TARGET exclusivity (`ll0-dsl-primitives-7` developer-ruling session, `decisions/0125`
 * amended 2026-07-25) — read this before the roster-wide framing below, which it supersedes.**
 * The developer ruled: **a new mark replaces the mark on that target only** — two Exemplars may
 * hold marks on two different enemies simultaneously. A prior session in this same project had
 * shipped a ROSTER-WIDE reading (`remove_status_from_source(..., scope:"any")`, an unscoped
 * scan of every combatant in the encounter) on thin textual evidence; that reading is RETRACTED.
 * The clause now uses a plain, source-blind `remove_status(status, target:"target")` — it only
 * ever looks at the ONE resolution target, mirroring `t_heavy_gunner:1`'s own target-scoped
 * removal atom. The `scope?: "source" | "any"` extension on `remove_status_from_source` is
 * retired entirely (zero remaining carriers after this flip) — see `atoms.ts`'s
 * `RemoveStatusFromSourceAtom` doc for the restored `decisions/0096` §1 source-scoped-only
 * shape. Below: the "two Exemplars, two DIFFERENT targets" case is now a POSITIVE test (both
 * marks survive); the "two Exemplars, the SAME target" case is UNCHANGED in outcome (still a
 * replace — the new mark's `source` wins), just reached by the narrower atom now.
 *
 * **Bug-fix session (`ll0-dsl-primitives-7`, `decisions/0125` original): the guarded shape
 * shipped by the hand-back session was WRONG.** The `if not has_status(target) then [remove...]`
 * guard (mirroring `t_heavy_gunner:1`'s own worked precedent) was built on a false premise —
 * `RemoveStatusFromSourceAtom`'s own doc comment claimed "the SAME-target recast case is
 * already free via per-target dedup-by-name (`add_status` is idempotent/refreshing by name)".
 * `add_status` is idempotent by name, but it does NOT refresh — `applyResolved.ts`'s
 * `status_add` case is a true no-op on an already-present name, never touching `source`/
 * `expiry`. So the guard's "already has it → skip both remove and add" branch left a STALE
 * mark (wrong `source`, wrong `expiry`) standing whenever a DIFFERENT Exemplar's first attack
 * this turn targeted an already-marked character — exactly RAW's central "new marks from any
 * character replace existing marks" case, silently unmet. The fix is at the interpreter, not
 * this clause: `add_status` (`interpret.ts`) is now "step-aware" — it treats a status as no
 * longer present if an EARLIER atom in the SAME effect-atom list already queued that exact
 * target+status's removal (checking the live `steps` accumulator, not just the frozen
 * `ctx.state` snapshot the interpreter reads for every atom's own condition). That makes an
 * unconditional removal → `add_status` pair genuinely safe and correct on a same-target
 * reassign, so the `if` guard is no longer needed here — see the "same-target reassign" test
 * below. This fix is INDEPENDENT of the roster-wide-vs-per-target question above and stays
 * unchanged by the flip.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  resourceCapKey,
  resourceCapRawKey,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type StatusAddStep,
  type StatusInstance,
  type StatusRemoveStep,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry, Predicate } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_exemplar:1";
/** The entry's once-per-own-turn cap counter; `1` means already spent this turn. */
const SPENT_THIS_TURN = resourceCapKey(resourceCapRawKey({ key: ENTITY_ID, per: "own_turn" }));
const MARK = "Exemplar's Mark";

const RIFLE_WEAPON: WeaponProfile = {
  id: "mw_plain_rifle",
  name: "Plain Rifle",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function mech(id: string, opts: { allegiance: "pc" | "npc"; weapons?: WeaponProfile[]; pilotEffectIds?: string[]; resources?: Record<string, number>; statuses?: StatusInstance[] }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: opts.allegiance,
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: opts.statuses ?? [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

function statusAdds(r: Resolved, status: string): StatusAddStep[] {
  return r.steps.filter((s): s is StatusAddStep => s.op === "status_add" && s.status === status);
}

function statusRemoves(r: Resolved, status: string): StatusRemoveStep[] {
  return r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === status);
}

/**
 * Fire A (carrying the Exemplar rank-1 pilot effect) at `target`, against the given `state`
 * (which already contains A and every other combatant the test cares about). `inRange3` places A
 * at the origin and the target 3 cells away (within Range 3) or 5 (outside it); `hit` scripts a
 * d20 controlling hit-vs-miss — the SAME conventions `t_vanguard:1`/`t_stormbringer:1`'s own entry
 * tests use.
 * `optIn` threads the pre-declared checkbox answer onto the intent's `choices` transport — the
 * literal string `"true"` under `optIn:exemplar_mark` (the entry's authored `name`), the SAME
 * shape a real client (the inspector checkbox) would record. Omitting it (the default, `false`)
 * is the "unanswered" case — D5's decline default.
 */
function fireAt(
  state: EncounterState,
  targetId: string,
  opts: { inRange3: boolean; hit: boolean; overlay: Record<string, OverlayEntry>; optIn?: boolean },
): Resolved {
  const placed = [
    ["A", squareCell(0, 0)],
    [targetId, squareCell(opts.inRange3 ? 3 : 5, 0)],
  ] as const;
  for (const [combatantId, to] of placed) {
    state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId, to })).state;
  }
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: targetId },
    weapon: RIFLE_WEAPON.id,
    accuracy: 0,
    ...(opts.optIn ? { choices: { "optIn:exemplar_mark": "true" } } : {}),
  };
  // total = d20 + attackBonus(2). Evasion is 8 on every fixture combatant here.
  // hit: d20=15 -> total 17 (hit, not crit) + one damage die. miss: d20=1 -> total 3 (miss, no damage draw).
  const dice = opts.hit ? [15, 4] : [1];
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource(dice)),
    actorId: "authority",
    effects: { overlay: opts.overlay },
  });
  return resolved(r);
}

describe("t_exemplar:1 — the first attack this turn on a hostile character within Range 3, hit or miss, PRE-DECLARED opt-in: grants Exemplar's Mark (per-target exclusive)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as the declared-phase range+hostility-gated per-target exclusive mark grant, gated behind an opt-in checkbox", () => {
    const gate: Predicate = {
      op: "and",
      preds: [
        { op: "on_turn", who: "self" },
        { op: "hostile_to", who: "target", relativeTo: "attacker" },
        { op: "range_to", who: "target", relativeTo: "self", max: 3 },
      ],
    };
    const firstMarkable = { key: "t_exemplar:1", max: 1, per: "own_turn" } as const;
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        // The spender: the first markable attack uses up the turn's mark even if the opt-in is declined.
        { kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, condition: gate, consumeResourceOnApply: firstMarkable, effect: [] },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared" },
          condition: gate,
          requiresOptIn: true,
          name: "exemplar_mark",
          optInDefault: true,
          consumeResourceOnApply: firstMarkable,
          effect: [
            { op: "remove_status", status: MARK, target: "target" },
            { op: "add_status", status: MARK, until: { kind: "turn", edge: "start", who: "source" }, target: "target" },
          ],
        },
      ],
    });
  });

  test("HIT, hostile target, in Range 3, first attack this turn, WITH the opt-in: the mark lands, sourced from the attacker", () => {
    const state = arena(mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { allegiance: "npc" }));
    const r = fireAt(state, "B", { inRange3: true, hit: true, overlay, optIn: true });
    expect(toHitOf(r).result).not.toBe("miss");
    const added = statusAdds(r, MARK);
    expect(added).toEqual([{ op: "status_add", target: "B", status: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" }]);
  });

  test('MISS, hostile target, in Range 3, first attack this turn, WITH the opt-in: the mark STILL lands — RAW "hit or miss"', () => {
    const state = arena(mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { allegiance: "npc" }));
    const r = fireAt(state, "B", { inRange3: true, hit: false, overlay, optIn: true });
    expect(toHitOf(r).result).toBe("miss");
    const added = statusAdds(r, MARK);
    expect(added).toEqual([{ op: "status_add", target: "B", status: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" }]);
  });

  // ── ⚠️ Every control below MUST pass the opt-in "true" — otherwise the opt-in gate declines
  // FIRST (before the control's own named variable is ever reached), and the control would keep
  // passing for the WRONG reason even if its real gate broke. See the entry test's own header note.

  test("does NOT fire without the opt-in flag — hostile, in Range 3, first attack this turn, but NO recorded answer: no mark at all (D5 fail-closed decline)", () => {
    const state = arena(mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { allegiance: "npc" }));
    const r = fireAt(state, "B", { inRange3: true, hit: true, overlay });
    expect(statusAdds(r, MARK)).toEqual([]);
    expect(statusRemoves(r, MARK)).toEqual([]);
  });

  test("control: target NOT hostile (same side as attacker), WITH the opt-in — no mark, even in Range 3 (isolates the hostile_to conjunct, not the opt-in)", () => {
    const state = arena(mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { allegiance: "pc" }));
    const r = fireAt(state, "B", { inRange3: true, hit: true, overlay, optIn: true });
    expect(statusAdds(r, MARK)).toEqual([]);
  });

  test("control: target NOT in Range 3, WITH the opt-in — no mark, even against a hostile (isolates the range_to conjunct, not the opt-in, proving the fix actually reaches the condition rather than always passing)", () => {
    const state = arena(mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { allegiance: "npc" }));
    const r = fireAt(state, "B", { inRange3: false, hit: true, overlay, optIn: true });
    expect(statusAdds(r, MARK)).toEqual([]);
  });

  test("control: the once-per-own-turn cap already spent, WITH the opt-in — no mark (isolates the cap, not the opt-in)", () => {
    const state = arena(
      mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID], resources: { [SPENT_THIS_TURN]: 1 } }),
      mech("B", { allegiance: "npc" }),
    );
    const r = fireAt(state, "B", { inRange3: true, hit: true, overlay, optIn: true });
    expect(statusAdds(r, MARK)).toEqual([]);
  });

  test("control: without the entity in the overlay, WITH the opt-in — a matching attack gets no mark (honest degrade; isolates the missing clause, not the opt-in)", () => {
    const state = arena(mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { allegiance: "npc" }));
    const r = fireAt(state, "B", { inRange3: true, hit: true, overlay: { ...SEED_OVERLAY }, optIn: true });
    expect(statusAdds(r, MARK)).toEqual([]);
  });

  test("PER-TARGET: two Exemplars holding marks on two DIFFERENT targets coexist — a new grant on B does NOT touch C's own, unrelated mark (developer ruling, decisions/0125 amended; this was the roster-wide strip's own worked example, now flipped from negative to positive)", () => {
    const state = arena(
      mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }),
      mech("B", { allegiance: "npc" }),
      // C already carries a mark sourced from "X" — a THIRD, unrelated combatant (never A) —
      // on a DIFFERENT target than the one A is about to attack. Per-target exclusivity means
      // A's new grant on B must leave C's mark on C entirely alone.
      mech("C", { allegiance: "npc", statuses: [{ name: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, source: "X" }] }),
    );
    const r = fireAt(state, "B", { inRange3: true, hit: true, overlay, optIn: true });
    // No removal at all — C's mark on a different target is untouched (proven by the absence
    // of any status_remove step naming it, since C is never the resolution's own target).
    expect(statusRemoves(r, MARK)).toEqual([]);
    expect(statusAdds(r, MARK)).toEqual([{ op: "status_add", target: "B", status: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" }]);
  });

  test("adversarial: the removal touches ONLY the target's own named mark — an unrelated status on the SAME target, a same-named mark on an UNRELATED combatant, and an unrelated combatant's own unrelated status are all untouched", () => {
    const state = arena(
      mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }),
      mech("B", {
        allegiance: "npc",
        statuses: [
          { name: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, source: "Y" },
          { name: "Impaired", expiry: { kind: "until_removed" } },
        ],
      }),
      // C's own mark sits on a DIFFERENT combatant than the resolution's target (B) — per-target
      // exclusivity means it must be left standing.
      mech("C", { allegiance: "npc", statuses: [{ name: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, source: "X" }] }),
      mech("D", { allegiance: "npc", statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }] }),
    );
    const r = fireAt(state, "B", { inRange3: true, hit: true, overlay, optIn: true });
    // Only B's own pre-existing mark is removed — nothing else, anywhere. The step records the
    // removed instance's facets (`ad-hoc-gm-rulings` D6 routed `remove_status` through the same
    // `statusFacetsFromInstance` projection `remove_status_from_source` already used, so undoing
    // a removal restores the instance exactly) — here B's mark was placed by Exemplar "Y", so
    // the step carries that `source` and undoing the reassign puts Y's own mark back.
    const allRemoves = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(allRemoves).toEqual([
      { op: "status_remove", target: "B", status: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, source: "Y" },
    ]);
  });

  test("same-target reassign: a SECOND Exemplar (A) attacking a target (T) already marked by a DIFFERENT Exemplar (Y) actually reassigns the mark — RAW 'new marks from any character replace existing marks' — not a silent no-op that leaves Y's stale instance standing", () => {
    const state = arena(
      mech("A", { allegiance: "pc", weapons: [RIFLE_WEAPON], pilotEffectIds: [ENTITY_ID] }),
      // T already carries the mark from a DIFFERENT Exemplar ("Y") — a second Exemplar's
      // (A's) first attack this turn targets the same already-marked T.
      mech("T", { allegiance: "npc", statuses: [{ name: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, source: "Y" }] }),
    );
    const r = fireAt(state, "T", { inRange3: true, hit: true, overlay, optIn: true });
    // The removal records Y's instance verbatim (facets included), so undoing A's reassign puts
    // Y's mark back exactly as it stood rather than a default-expiry stand-in.
    expect(statusRemoves(r, MARK)).toEqual([
      { op: "status_remove", target: "T", status: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, source: "Y" },
    ]);
    expect(statusAdds(r, MARK)).toEqual([{ op: "status_add", target: "T", status: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A" }]);
  });
});
