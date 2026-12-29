/**
 * Entry test — `npcf_blur_witch` (Witch, Trait), Core p.320.
 *
 * RAW, verified verbatim in `reference/lancer-core-book.txt` (the BLUR block on the p.320
 * spread): "During the Witch's turn, they are INVISIBLE." The purchased v3 fixture agrees
 * (`npcf_blur_witch`: `base: true`, `type: "Trait"`, no tags, same `effect` string). The
 * fixture's own `active_effects[0].add_status: [{ id: "invisible", target: "self" }]` is INERT
 * display data no engine code reads — this overlay's clauses are the only thing that grants it.
 *
 * **The shape is the shipped `t_infiltrator:1` / `t_skirmisher:1` turn-start-grant /
 * turn-end-clear idiom** — this codebase's one documented way to model RAW's "During your turn"
 * window. A `start_turn` `triggered` clause plants the status with
 * `until: { kind: "until_removed" }`, and a SECOND clause `on: "end_turn"` removes it.
 *
 * **Why not a `{ kind: "turn", edge: "end", who: "source" }` expiry — the defect this entry test
 * now guards.** That descriptor does not mean "end of this turn"; in this engine it means "end
 * of the source's NEXT turn." `interpret.ts` stamps `appliedTurn = activation.turnOrdinal` on
 * every `turn`-kind `until`, and `durationBus.ts`'s `expiresAt` then skips the one event whose
 * ordinal matches that stamp (`event.turnOrdinal !== appliedTurn` — the deliberate "first-turn
 * punt"). A status planted at the Witch's OWN turn start carries that very turn's ordinal, and
 * `end_turn` fires with the same ordinal, so the punt swallowed the Witch's own turn end and the
 * INVISIBLE survived the entire rest of the round — through every PC's turn, the exact window
 * RAW says she is NOT invisible, at a 50% miss chance on every enemy attack.
 *
 * **That defect was invisible to an entry test that never ends a turn**, which is why the last two
 * arms below drive the REAL `refereeCommand` turn cycle (`activate_unit` → `end_turn` → another
 * combatant's whole turn) rather than firing `resolveLifecycleTrigger` in isolation. They are
 * the arms that discriminate the duration; the `resolveLifecycleTrigger` arms above them only
 * pin the step shapes.
 *
 * **The status has real teeth, so this entry test proves them.** `Invisible` is a shipped seed
 * builtin (`effects/seedEntries.ts`'s `INVISIBLE`, RAW Core p.77) carrying a target-side
 * `missChance: 0.5`: the resolver draws ONE d2 coin before the d20 and, on the miss face,
 * early-outs to a pure-record `miss_chance` step with no `to_hit` at all
 * (`resolve/attackPreRoll.ts`). The teeth tests drive a REAL `resolve()` attack against the
 * Witch and pin exactly that, both faces of the coin.
 *
 * **Real carrier, not an injection.** `npcf_blur_witch` is `type: "Trait"`, so a real
 * `spawnNpc`'d Witch carries it in `base.npcFeatureEffectIds` and NOT in
 * `base.equippedSystems`. Both halves are asserted below — the right vector carries it, the
 * WRONG vector does not — and `verifyEntryCarrier` returns `{ ok: true, kind: "npc_feature" }`.
 * No `pilotEffectIds: [<npc-feature-id>]` fixture appears anywhere in this file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type MissChanceStep,
  type StatusAddStep,
  type StatusRemoveStep,
  type ToHitStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  refereeCommand,
  resolve,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereeCommandCtx,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_blur_witch";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Witch (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealWitch(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const witchClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_witch");
  if (!witchClass) throw new Error("npcc_witch not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: witchClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_witch: ${r.error}`);
  return r.value;
}

/** Every `status_add` step a lifecycle fire at `point` emits for the Witch. */
function statusAddsAt(witch: Combatant, point: "turn_start" | "turn_end", overlay: LoadedOverlay): StatusAddStep[] {
  const state = arena(witch);
  const fired = resolveLifecycleTrigger({ state, point, carriers: [witch.id], input: diceInputSource(scriptedDiceSource([])), overlay });
  if (!fired) return [];
  return fired.steps.filter((s): s is StatusAddStep => s.op === "status_add");
}

describe("npcf_blur_witch — the Witch is Invisible for the whole of their own turn, and only their own turn", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a turn-start self add_status(Invisible) PAIRED with a turn-end self remove_status", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          effect: [{ op: "add_status", status: "Invisible", target: "self", until: { kind: "until_removed" } }],
        },
        {
          kind: "triggered",
          on: "end_turn",
          effect: [{ op: "remove_status", status: "Invisible", target: "self" }],
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Witch carries the feature in base.npcFeatureEffectIds — the WRONG vector (equippedSystems) does NOT carry it — and verifyEntryCarrier ACCEPTS it", () => {
    const witch = spawnRealWitch("witch");
    expect(witch.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(witch.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(witch.base.pilotEffectIds ?? []).not.toContain(ENTITY_ID); // never a pilot-effect injection
    const state = arena(witch);
    expect(verifyEntryCarrier({ state, combatantId: "witch", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("negative: a freshly spawned Witch is not yet Invisible — the status comes from the clause, not from the spawn", () => {
    expect(spawnRealWitch("witch").statuses).toEqual([]);
  });

  test("turn_start plants Invisible on the Witch itself, with NO turn-keyed expiry — the paired clause owns the duration", () => {
    const adds = statusAddsAt(spawnRealWitch("witch"), "turn_start", overlay);
    const invisible = adds.find((s) => s.status === "Invisible");
    expect(invisible).toBeDefined();
    expect(invisible!.target).toBe("witch");
    expect(invisible!.expiry).toEqual({ kind: "until_removed" });
    // The duration-bus stamp is only written for a `turn`-kind `until`. Its ABSENCE here is the
    // structural tell that this status is not on the bus's first-turn-punt path at all.
    expect(invisible!.appliedTurn).toBeUndefined();
  });

  test("it really lands: applying the turn_start resolution puts Invisible in the Witch's own statuses array", () => {
    const witch = spawnRealWitch("witch");
    const state = arena(witch);
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["witch"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire for a Witch carrying Blur");
    const applied = unwrap(applyEncounter(state, fired.command));
    expect(applied.state.combatants.witch!.statuses.map((s) => s.name)).toEqual(["Invisible"]);
  });

  test("THE EDGE DISCRIMINATOR: turn_END plants nothing — the window OPENS at the start of the turn, not its end", () => {
    expect(statusAddsAt(spawnRealWitch("witch"), "turn_end", overlay).map((s) => s.status)).toEqual([]);
  });

  test("the paired clause: turn_END emits the self status_remove that CLOSES the window", () => {
    const witch = spawnRealWitch("witch");
    // Hand the Witch the status she'd be holding mid-turn, so the removal has something to find
    // (`remove_status` is an honest no-op against an absent status).
    const blurred: Combatant = { ...witch, statuses: [{ name: "Invisible", expiry: { kind: "until_removed" }, source: "witch" }] };
    const state = arena(blurred);
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["witch"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_end to fire for a Witch carrying Blur");
    const removes = fired.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removes.map((s) => [s.target, s.status])).toEqual([["witch", "Invisible"]]);
    expect(unwrap(applyEncounter(state, fired.command)).state.combatants.witch!.statuses).toEqual([]);
  });

  test("control: without the entry in the overlay, turn_start plants nothing (honest degrade — no free-floating engine behavior)", () => {
    expect(statusAddsAt(spawnRealWitch("witch"), "turn_start", SEED_OVERLAY).map((s) => s.status)).toEqual([]);
  });

  // ── THE DURATION ARMS: a REAL turn cycle, through the REAL referee ──────────────────────────
  //
  // Everything above fires one lifecycle point in isolation, which is exactly why the original
  // authoring defect (a `{turn,end,source}` expiry that the duration bus's first-turn punt
  // swallowed at the Witch's own turn end) was invisible to it — no arm ever ENDED a turn.
  // These two drive `refereeCommand`'s genuine `activate_unit` → `end_turn` chain, with the real
  // hook ordering and the real `turnOrdinal` bookkeeping, and assert the window actually closes.

  const CTX: RefereeCommandCtx = { actorId: "gm", dice: scriptedDiceSource(Array(64).fill(3)), overlay };

  /** Drive one referee command and return the state after it, throwing on a rejection. */
  function drive(state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState {
    const plan = refereeCommand(state, command, CTX);
    if (plan.rejection) throw new Error(`referee rejected ${command.type}: ${plan.rejection.message}`);
    return plan.finalState;
  }

  /** A started encounter holding the Witch, a second NPC, and a PC — with the PC's turn already spent, so it is the NPC side's turn. */
  function startedFight(): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    for (const c of [spawnRealWitch("witch"), spawnRealWitch("witch2"), combatant("pc1", { allegiance: "pc" })]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    return drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
  }

  const statusNames = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

  test("REAL TURN CYCLE: Invisible is held for the whole of the Witch's own turn and is GONE the moment that turn ENDS", () => {
    let s = startedFight();
    expect(statusNames(s, "witch")).toEqual([]); // before her turn: visible.

    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "witch" });
    expect(statusNames(s, "witch")).toEqual(["Invisible"]); // during her turn: invisible.

    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "witch" });
    // THE ARM. With a `{turn,end,source}` expiry the duration bus's first-turn punt skips this
    // very event (`event.turnOrdinal !== appliedTurn` is false — `end_turn` never bumps the
    // ordinal), and the status survives here.
    expect(statusNames(s, "witch")).toEqual([]);
  });

  test("REAL TURN CYCLE, the window that matters: the Witch is NOT Invisible during someone else's whole turn", () => {
    let s = startedFight();
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "witch" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "witch" });

    // A second unit takes an entire turn. This is the span the defect leaked into — RAW gives
    // the Witch no invisibility here at all, and it is precisely when the PCs shoot back.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "witch2" });
    expect(statusNames(s, "witch")).toEqual([]);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "witch2" });
    expect(statusNames(s, "witch")).toEqual([]);

    // …and the grant is not one-shot: her NEXT turn, a full round later, re-opens the window.
    s = drive(s, { type: "end_round", actorId: "gm" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    expect(statusNames(s, "witch")).toEqual([]); // still visible right up to her own activation
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "witch" });
    expect(statusNames(s, "witch")).toEqual(["Invisible"]);
  });

  // ── the teeth: the planted status actually changes an attack ────────────────────────────
  //
  // `Invisible`'s seed modifier is a target-side `missChance: 0.5`. `resolve()` draws ONE d2
  // BEFORE the d20 and only when the facet is set — so the dice budget itself discriminates:
  // against an Invisible target the stream is [coin, d20, damage], against a plain one it is
  // [d20, damage].

  /** Attack `target` with a bare hostile mech and return the resolved steps. */
  function attackWitch(target: Combatant, dice: number[]) {
    const attacker = combatant("attacker", { allegiance: "pc", pos: squareCell(3, 0) });
    const defender: Combatant = { ...target, base: { ...target.base, evasion: 0 }, pos: squareCell(0, 0) };
    const state = arena(defender, attacker);
    const intent: RequestAttack = { type: "request_attack", attacker: "attacker", target: { kind: "unit", id: defender.id }, accuracy: 0 };
    return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { interactive: false, overlay } }));
  }

  /** The Witch as they are DURING their own turn — Blur's grant already applied. */
  function blurredWitch(): Combatant {
    const witch = spawnRealWitch("witch");
    const state = arena(witch);
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["witch"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire for a Witch carrying Blur");
    return unwrap(applyEncounter(state, fired.command)).state.combatants.witch!;
  }

  test("teeth: attacking the Blurred Witch draws the pre-roll coin — on the miss face the attack misses outright with NO to_hit at all", () => {
    const r = attackWitch(blurredWitch(), [1, 20, 6]); // coin=1 (miss face); the d20 is never reached.
    const miss = r.steps.find((s): s is MissChanceStep => s.op === "miss_chance");
    expect(miss).toBeDefined();
    expect(miss!.chance).toBe(0.5);
    expect(miss!.target).toBe("witch");
    expect(r.steps.some((s) => s.op === "to_hit")).toBe(false);
    expect(r.warnings.some((w) => w.includes("Invisible"))).toBe(true);
  });

  test("teeth, the other face: coin=2 lets the attack proceed to a normal d20 — and a Witch OUTSIDE their turn draws no coin at all", () => {
    const proceeded = attackWitch(blurredWitch(), [2, 15, 6]); // coin=2 (proceed face), then the d20 (15 — a hit, deliberately not a nat 20: a crit doubles the damage dice and widens the budget).
    expect(proceeded.steps.some((s) => s.op === "miss_chance")).toBe(false);
    expect(proceeded.steps.find((s): s is ToHitStep => s.op === "to_hit")!.d20).toBe(15);

    // The un-Blurred Witch (no turn_start fired) has no missChance facet, so NO coin is drawn:
    // the same 2-die budget is enough, and the d20 is the FIRST die read, not the second.
    const plain = attackWitch(spawnRealWitch("witch"), [15, 6]);
    expect(plain.steps.some((s) => s.op === "miss_chance")).toBe(false);
    expect(plain.steps.find((s): s is ToHitStep => s.op === "to_hit")!.d20).toBe(15);
  });
});
