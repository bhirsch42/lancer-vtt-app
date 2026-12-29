/**
 * **The pre-dice gate ladder's PRECEDENCE — which of two simultaneously-tripped gates fires
 * first.**
 *
 * `encounterRoomCore.ts`'s `resolveIntentAfterReveal` rings eleven rejection arms in a fixed
 * order before any dice are drawn. That order is **observable behavior**: a player who trips
 * two gates at once sees exactly one message, and which one they see is decided purely by the
 * arms' source order. Reordering two arms compiles, keeps `bun test
 * backend/src/encounterRoom.test.ts` at 385/0, and changes what the table sees mid-fight.
 *
 * **Arms 1-10 now live in `./encounterGateLadder.ts`** (Phase 3.2), as pure verdict functions the
 * room turns into `rejectIntent` calls; arm 11 is `refereeIntent`'s own plan rejection and stays
 * in the room. This file asserts at the ROOM's seam either way — it dispatches a real intent at a
 * real `EncounterRoom` and reads the `encounter_command_rejected` a client would receive — so it
 * is indifferent to where the arms are implemented and stays discriminating across the move
 * (re-measured after the extraction: swapping arms 9 and 10 inside the module reddens exactly one
 * row here while the 385-suite stays fully green).
 *
 * The existing suite exercises these rejections heavily but **singly** — nothing at the fast
 * tier builds a state that trips two arms at once. This file is that missing axis, and it
 * exists so Phase 3.2's extraction of the ladder into pure verdict functions has something to
 * be red against. It is **permanent** (no graduation clause): unlike `decisions/0158`'s
 * temporary differential, these are already named assertions at the room's own seam.
 * `decisions/0159` records why this, and not an instrumented-socket transcript, is the
 * artifact — a transcript would pin `commandRoom.ts`, which this project never touches.
 *
 * ## The eleven arms, in ladder order
 *
 * | # | gate | category |
 * |---|---|---|
 * | 1 | held-action lockout (`activation.heldActions[source]`) | `illegal` |
 * | 2 | `checkBudget` | `economy` |
 * | 3 | `checkActionUseLegality` (the once-per-turn ledger) | `illegal` |
 * | 4 | `checkGrantedActionLegality` | `illegal` |
 * | 5 | `checkActivateSiteRange`, then `checkActivateUnitReach` ("5u") | `illegal` |
 * | 6 | the directed-deploy pick count | `illegal` |
 * | 7 | `checkDirectedDeployPlacement` | `illegal` |
 * | 8 | `checkMineAdjacency` | `illegal` |
 * | 9 | `checkActorStatusLegality` | `illegal` |
 * | 10 | the mid-attack lock | `illegal` |
 * | 11 | `refereeIntent`'s plan rejection | from the plan |
 *
 * Arms 4-8 are nested inside the `request_activate` block that opens just above arm 4; 5 and
 * 6-8 are nested further inside it. The extraction preserved that nesting as a function
 * boundary rather than flattening it into eleven peers: `checkActivateGates` holds the five and
 * is called from exactly one place, inside `checkPreDiceGateLadder`'s own `request_activate`
 * guard.
 *
 * ## Why each row is shaped the way it is
 *
 * One row per **adjacent pair** — ten rows, 1-2 through 10-11. A row that merely asserted "the
 * winner's message came back" would stay green if the loser's arm were deleted outright, so
 * each row is **two** scenarios:
 *
 *   1. **`loserOnly`** — a state that trips the LATER arm alone. Asserting its message proves
 *      that arm genuinely fires in this configuration.
 *   2. **`both`** — the identical state plus the EARLIER arm's condition (`mutation` names
 *      exactly what changed, and nothing else does). Asserting the message *changed* to the
 *      earlier arm's is the precedence claim.
 *
 * Two rows read the same input from both arms, so the mutation cannot leave the loser's input
 * untouched; those carry an extra **direct** assertion that the loser's own predicate still
 * rejects the exact arguments the room would hand it in the `both` state (rows 6-7 and 7-8).
 *
 * Every assertion is on the full `{reason, category}` pair, never a substring — a loose
 * `toContain` would match either arm on the pairs whose messages share a prefix.
 *
 * ## The two ordering facts, also pinned here
 *
 * Both are cheap to express in the same harness and neither has any other test:
 *
 *   - **The bespoke-intent routing ladder is SANDWICHED between arm 1 and arms 2-10.** Those ~22
 *     verbs ring the walls of arms 2-10 themselves, referee-side, so they never reach them — but
 *     arm 1 (the held-action lockout) applies to them, which is why it is a separate exported
 *     function rung above the routing ladder. **Both halves are pinned**, because each is
 *     destroyed by a different innocuous move: the lower boundary by dispatching
 *     `request_boot_up` into a state whose mid-attack lock is proven armed (the witness in the
 *     same test), the upper boundary by dispatching the SAME verb from a combatant holding a
 *     prepared action and asserting the lockout message. The upper-boundary row was added in
 *     Phase 4 after measuring that hoisting the routing ladder above arm 1 left every other
 *     assertion here — and the whole 385-test room suite — green.
 *   - **`request_dismount`/`request_eject`/`request_reload` dispatch AFTER the gates**,
 *     deliberately, so they DO get the shared budget/ledger/status ladder — and
 *     `checkActorStatusLegality`'s `STUNNED_ACTION_EXCEPTIONS` pins `act_dismount`/`act_eject`
 *     by id so a Stunned mech may still eject (RAW p.78). Moving them up with their siblings
 *     is a rules regression that compiles.
 *
 * ## Fixtures
 *
 * States are **built directly**, not driven through commands. Every gate here is a pure read
 * of `EncounterState`, and a hand-built state is the only way to put two independent
 * conditions (an armed hold AND an empty budget; a spent scene charge AND a stamped turn
 * ledger) in place without a page of setup commands whose own rejections would confound the
 * row. The room is constructed directly, so no `roleOf` is wired and the ownership gate is
 * inert — the intent reaches the ladder unimpeded.
 */
import { describe, expect, test } from "bun:test";
import { effectAffordance,
  emptyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { checkDirectedDeployPlacement, checkMineAdjacency, loadOverlay, scriptedDiceSource, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterRejectionCategory, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

// ── the harness ───────────────────────────────────────────────────────────────

/** A fake socket that records every decoded message the room sends it. */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

/** The observable a row asserts on: the pair the player's client actually receives. */
type Verdict = { reason: string; category: EncounterRejectionCategory };

/** Dispatch `intent` at a room booted on `state` and return the rejection, or `undefined`. */
function rejectionFor(state: EncounterState, intent: EncounterIntent): Verdict | undefined {
  // No dice are scripted on purpose: every scenario here must reject BEFORE the resolver
  // draws. A fixture that accidentally resolves throws "exhausted after 0 draw(s)" rather
  // than passing quietly on a gate that never ran.
  const room = new EncounterRoom({ encounterId: "gate-precedence-pin", initial: state, dice: scriptedDiceSource([]), overlay: OVERLAY });
  const sock = new FakeSocket();
  const aid = room.join(sock, "a");
  room.handle(aid, { type: "encounter_intent", intent });
  const rej = sock.last("encounter_command_rejected");
  return rej === undefined ? undefined : { reason: rej.reason, category: rej.category };
}

// ── fixtures ──────────────────────────────────────────────────────────────────

const cell = (x: number, y = 0): Cell => ({ grid: "square", x, y }) as Cell;

function mech(id: string, over: Partial<Combatant> = {}, baseOver: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", ...baseOver },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: cell(0),
    ...over,
  };
}

/** The three synthetic granted actions arms 4-8 need. Ids are the intent's `action` verbatim. */
// Bare synthetic ids — the EFFECT class (`decisions/0176`): for this class the bare id IS the
// whole and correct address, so the record carries no index and the ledger slot is the id itself.
const GRENADE_ID = "pin_grenade";
const DEPLOY_ID = "pin_deploy_cover";
const MINE_ID = "pin_deploy_mine";

const OVERLAY = loadOverlay([
  {
    id: GRENADE_ID,
    effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Concealed", until: { kind: "turn", edge: "end", who: "target" }, target: "self" }] }],
  },
  // A Jericho-shaped 2-pick `deploy_object` — the literal `sectionCount` is what makes
  // `directedDeployRequirement` return `{count: 2}` rather than the `"advisory"` degrade.
  {
    id: DEPLOY_ID,
    effects: [{ kind: "action", activation: "quick", effect: [{ op: "deploy_object", name: "Pin Cover", sectionCount: 2, kind: "object", groupId: "pincover" }] }],
  },
  // A `deploy_mine` atom — structurally a fixed 1-pick, Size 1, `mine: true`, which is the
  // discriminator arm 8 is gated on.
  {
    id: MINE_ID,
    effects: [{ kind: "action", activation: "quick", effect: [{ op: "deploy_mine", name: "Pin Mine", burstRadius: 1, damage: 5, damageType: "kinetic", groupId: "pinmine" }] }],
  },
] as OverlayEntry[]);

type ActingOpts = { actionUses?: Record<string, number>; attack?: { action: string; weapons: string[] } };

/** An `acting` turn for `actor` with an explicit point budget (and optionally a stamped ledger / an open attack lock). */
const acting = (actor: string, actions: number, opts: ActingOpts = {}): EncounterState["activation"]["turn"] =>
  ({
    phase: "acting",
    actor,
    budget: { actions, move: 4, ...(opts.actionUses ? { actionUses: opts.actionUses } : {}) },
    ...(opts.attack ? { attack: opts.attack } : {}),
  }) as EncounterState["activation"]["turn"];

/** A 2d-square encounter holding exactly `combatants`, with `turn` and `heldActions` as given. */
function stateOf(combatants: Combatant[], turn: EncounterState["activation"]["turn"], heldActions: EncounterState["activation"]["heldActions"] = {}): EncounterState {
  const empty = emptyEncounter("gate-precedence-pin", "gate-precedence-pin", "2d-square");
  const byId: Record<string, Combatant> = {};
  for (const c of combatants) byId[c.id] = c;
  return { ...empty, combatants: byId, order: combatants.map((c) => c.id), activation: { ...empty.activation, turn, heldActions } };
}

const STUNNED: Combatant["statuses"] = [{ name: "Stunned", expiry: { kind: "until_removed" } }] as Combatant["statuses"];

/** The plain actor, at (0,0). */
const A = mech("A");
/** An adjacent bystander, at (1,0) — the target of the generic attack intents. */
const B: Combatant = { ...mech("B"), pos: cell(1) };
/** The same bystander at (9,0) — out of every Range-3 reach, the unit target the arm-5u rows aim at. */
const FAR_B: Combatant = { ...mech("B"), pos: cell(9) };

/** A granted-action carrier with a scene cap of 1, optionally with that charge already spent. */
const grenadier = (args: { spent: boolean; ranged: boolean }): Combatant =>
  ({
    ...mech("A", {}, {
      affordances: [effectAffordance(GRENADE_ID, { cap: { grain: "scene", max: 1 } })],
      ...(args.ranged ? { actionRanges: { [GRENADE_ID]: [{ kind: "range", val: 3 }] } } : {}),
    }),
    current: { hp: 10, heat: 0, ...(args.spent ? { affordanceState: { [GRENADE_ID]: { uses: 1 } } } : {}) },
  });

/** The `deploy_object` carrier; `ranged` freezes the reach arm 5 measures against. */
const deployer = (ranged: boolean): Combatant =>
  mech("A", {}, { affordances: [effectAffordance(DEPLOY_ID)], ...(ranged ? { actionRanges: { [DEPLOY_ID]: [{ kind: "range", val: 3 }] } } : {}) });

/** The `deploy_mine` carrier, standing at `x`. */
const mineDeployer = (x: number, statuses: Combatant["statuses"] = []): Combatant =>
  ({ ...mech("A", {}, { affordances: [effectAffordance(MINE_ID)] }), pos: cell(x), statuses });

/** An already-placed mine at (5,0) — what `checkMineAdjacency` scans for. */
const BLOCKING_MINE: Combatant = {
  id: "M",
  kind: "deployable",
  name: "Old Mine",
  base: { maxHp: 5, maxHeat: 0, armor: 0, evasion: 5, edef: 5, speed: 0, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 5, heat: 0 },
  statuses: [],
  pos: cell(5),
  mineProfile: { armed: true, burstRadius: 1, damage: 3, damageType: "kinetic" },
};

/** A mech carrying a Range-3 rifle — arm 11's range wall stands down on a weaponless fixture. */
const GUNNER = mech("A", {}, {
  weapons: [{ id: "w_rifle", name: "Rifle", range: [{ kind: "range", val: 3 }], damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
});

const ATTACK: EncounterIntent = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
const STABILIZE = { type: "request_stabilize", actor: "A", primary: "cool" } as EncounterIntent;
const EJECT = { type: "request_eject", actor: "A", at: { grid: "square", x: 2, y: 0 } } as EncounterIntent;
const OPEN_LOCK = { action: "barrage", weapons: [] };
/** The pick cells rows 6-7 use — both far from the deployer at (0,0), so neither is a legal placement. */
const FAR_PICKS = [{ grid: "square", x: 8, y: 0 }, { grid: "square", x: 9, y: 0 }];
/** Row 7-8's single pick: adjacent to `BLOCKING_MINE` at (5,0), and adjacent to a deployer standing at (7,0). */
const MINE_PICK = { grid: "square", x: 6, y: 0 };
const MINE_DEPLOY = { type: "request_activate", actor: "A", action: MINE_ID, sites: [MINE_PICK] } as EncounterIntent;

// ── the row set: one row per adjacent pair, 1-2 through 10-11 ─────────────────

type Row = {
  /** `"<earlier arm>-<later arm>"`. The earlier arm is the expected winner. */
  pair: string;
  winnerArm: string;
  loserArm: string;
  /** Trips the LATER arm alone — proves that arm fires in this configuration. */
  loserOnly: { state: EncounterState; intent: EncounterIntent };
  /** The same configuration plus the EARLIER arm's condition. Both arms now trip. */
  both: { state: EncounterState; intent: EncounterIntent };
  /** Exactly what `both` changes relative to `loserOnly` — the winner's condition, nothing else. */
  mutation: string;
  loserVerdict: Verdict;
  winnerVerdict: Verdict;
};

const ROWS: Row[] = [
  {
    pair: "1-2",
    winnerArm: "held-action lockout",
    loserArm: "checkBudget",
    mutation: "arms A's held action (activation.heldActions.A)",
    loserOnly: { state: stateOf([A, B], acting("A", 0)), intent: ATTACK },
    both: { state: stateOf([A, B], acting("A", 0), { A: { readiedActionId: "skirmish", triggerText: "when the door opens" } }), intent: ATTACK },
    loserVerdict: { reason: "over budget — A has 0 action point(s) left, needs 1 (quick (attack))", category: "economy" },
    winnerVerdict: { reason: "A is holding a prepared skirmish — drop it (drop_prepare) or wait for it to trigger/lapse before acting", category: "illegal" },
  },
  {
    pair: "2-3",
    winnerArm: "checkBudget",
    loserArm: "checkActionUseLegality",
    mutation: "drops the action-point budget from 2 to 0",
    loserOnly: { state: stateOf([A, B], acting("A", 2, { actionUses: { skirmish: 1 } })), intent: ATTACK },
    both: { state: stateOf([A, B], acting("A", 0, { actionUses: { skirmish: 1 } })), intent: ATTACK },
    loserVerdict: { reason: "skirmish: A has already used this action this turn (once per turn)", category: "illegal" },
    winnerVerdict: { reason: "over budget — A has 0 action point(s) left, needs 1 (quick (attack))", category: "economy" },
  },
  {
    pair: "3-4",
    winnerArm: "checkActionUseLegality",
    loserArm: "checkGrantedActionLegality",
    mutation: "stamps the granted action's id into this turn's actionUses ledger",
    loserOnly: { state: stateOf([grenadier({ spent: true, ranged: false }), B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: GRENADE_ID } },
    both: { state: stateOf([grenadier({ spent: true, ranged: false }), B], acting("A", 2, { actionUses: { [GRENADE_ID]: 1 } })), intent: { type: "request_activate", actor: "A", action: GRENADE_ID } },
    loserVerdict: { reason: `${GRENADE_ID}: A has already spent this action for the encounter`, category: "illegal" },
    winnerVerdict: { reason: `${GRENADE_ID}: A has already used this action this turn (once per turn)`, category: "illegal" },
  },
  {
    pair: "4-5",
    winnerArm: "checkGrantedActionLegality",
    loserArm: "checkActivateSiteRange",
    mutation: "spends the action's frozen scene charge",
    loserOnly: { state: stateOf([grenadier({ spent: false, ranged: true }), B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: GRENADE_ID, site: { grid: "square", x: 9, y: 0 } } },
    both: { state: stateOf([grenadier({ spent: true, ranged: true }), B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: GRENADE_ID, site: { grid: "square", x: 9, y: 0 } } },
    loserVerdict: { reason: `${GRENADE_ID}: target cell is 9 away — outside A's reach (Range 3)`, category: "illegal" },
    winnerVerdict: { reason: `${GRENADE_ID}: A has already spent this action for the encounter`, category: "illegal" },
  },
  // Arm 5's unit-target half (`checkActivateUnitReach`, `npc-features-fielded-roster` Phase 16.1)
  // runs after the site half inside the same arm. These three rows pin it against its neighbours
  // and against the site half, without renumbering the eleven arms.
  {
    pair: "4-5u",
    winnerArm: "checkGrantedActionLegality",
    loserArm: "checkActivateUnitReach",
    mutation: "spends the action's frozen scene charge",
    loserOnly: { state: stateOf([grenadier({ spent: false, ranged: true }), FAR_B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: GRENADE_ID, target: "B" } },
    both: { state: stateOf([grenadier({ spent: true, ranged: true }), FAR_B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: GRENADE_ID, target: "B" } },
    loserVerdict: { reason: `${GRENADE_ID}: B is 9 away — outside A's reach (Range 3)`, category: "illegal" },
    winnerVerdict: { reason: `${GRENADE_ID}: A has already spent this action for the encounter`, category: "illegal" },
  },
  {
    pair: "5-5u",
    winnerArm: "checkActivateSiteRange",
    loserArm: "checkActivateUnitReach",
    mutation: "adds an out-of-reach `site` to an intent whose `target` is already out of reach",
    loserOnly: { state: stateOf([grenadier({ spent: false, ranged: true }), FAR_B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: GRENADE_ID, target: "B" } },
    both: { state: stateOf([grenadier({ spent: false, ranged: true }), FAR_B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: GRENADE_ID, target: "B", site: { grid: "square", x: 8, y: 0 } } },
    loserVerdict: { reason: `${GRENADE_ID}: B is 9 away — outside A's reach (Range 3)`, category: "illegal" },
    winnerVerdict: { reason: `${GRENADE_ID}: target cell is 8 away — outside A's reach (Range 3)`, category: "illegal" },
  },
  {
    pair: "5u-6",
    winnerArm: "checkActivateUnitReach",
    loserArm: "directed-deploy pick count",
    mutation: "adds an out-of-reach unit `target` to the intent (`sites` stays absent either way)",
    loserOnly: { state: stateOf([deployer(true), FAR_B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: DEPLOY_ID } },
    both: { state: stateOf([deployer(true), FAR_B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: DEPLOY_ID, target: "B" } },
    loserVerdict: { reason: `${DEPLOY_ID}: expected 2 picked site(s), got 0`, category: "illegal" },
    winnerVerdict: { reason: `${DEPLOY_ID}: B is 9 away — outside A's reach (Range 3)`, category: "illegal" },
  },
  {
    pair: "5-6",
    winnerArm: "checkActivateSiteRange",
    loserArm: "directed-deploy pick count",
    mutation: "adds an out-of-reach `site` to the intent (`sites` stays absent either way)",
    loserOnly: { state: stateOf([deployer(true), B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: DEPLOY_ID } },
    both: { state: stateOf([deployer(true), B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: DEPLOY_ID, site: { grid: "square", x: 9, y: 0 } } },
    loserVerdict: { reason: `${DEPLOY_ID}: expected 2 picked site(s), got 0`, category: "illegal" },
    winnerVerdict: { reason: `${DEPLOY_ID}: target cell is 9 away — outside A's reach (Range 3)`, category: "illegal" },
  },
  {
    pair: "6-7",
    winnerArm: "directed-deploy pick count",
    loserArm: "checkDirectedDeployPlacement",
    // The two arms read the SAME field, so the mutation cannot leave the loser's input
    // untouched — hence the extra direct assertion in the row's own test below.
    mutation: "drops the second pick, so the count no longer matches (both picks are illegal placements either way)",
    loserOnly: { state: stateOf([deployer(false), B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: DEPLOY_ID, sites: FAR_PICKS } as EncounterIntent },
    both: { state: stateOf([deployer(false), B], acting("A", 2)), intent: { type: "request_activate", actor: "A", action: DEPLOY_ID, sites: [FAR_PICKS[0]!] } as EncounterIntent },
    loserVerdict: { reason: "deploy: cell 1 of 2 (8,0) is not a legal placement", category: "illegal" },
    winnerVerdict: { reason: `${DEPLOY_ID}: expected 2 picked site(s), got 1`, category: "illegal" },
  },
  {
    pair: "7-8",
    winnerArm: "checkDirectedDeployPlacement",
    loserArm: "checkMineAdjacency",
    // The mutation moves the DEPLOYER, not the pick: arm 8 reads only `sites[0]` and the
    // placed mines, both untouched, so its trip is preserved by construction. The extra
    // direct assertion below states that rather than leaving it to the reader.
    mutation: "moves the deployer from (7,0) to (0,0), out of adjacency with the pick",
    loserOnly: { state: stateOf([mineDeployer(7), BLOCKING_MINE], acting("A", 2)), intent: MINE_DEPLOY },
    both: { state: stateOf([mineDeployer(0), BLOCKING_MINE], acting("A", 2)), intent: MINE_DEPLOY },
    loserVerdict: { reason: "deploy: too close to Old Mine — a mine can't be placed adjacent to another mine", category: "illegal" },
    winnerVerdict: { reason: "deploy: cell 1 of 1 (6,0) is not a legal placement", category: "illegal" },
  },
  {
    pair: "8-9",
    winnerArm: "checkMineAdjacency",
    loserArm: "checkActorStatusLegality",
    mutation: "puts an already-placed mine at (5,0), adjacent to the pick",
    loserOnly: { state: stateOf([mineDeployer(7, STUNNED)], acting("A", 2)), intent: MINE_DEPLOY },
    both: { state: stateOf([mineDeployer(7, STUNNED), BLOCKING_MINE], acting("A", 2)), intent: MINE_DEPLOY },
    loserVerdict: { reason: "A is Stunned (or Shut Down/Down and Out) — no actions or Overcharge until it clears (RAW p.78)", category: "illegal" },
    winnerVerdict: { reason: "deploy: too close to Old Mine — a mine can't be placed adjacent to another mine", category: "illegal" },
  },
  {
    pair: "9-10",
    winnerArm: "checkActorStatusLegality",
    loserArm: "mid-attack lock",
    mutation: "makes A Stunned",
    loserOnly: { state: stateOf([A, B], acting("A", 2, { attack: OPEN_LOCK })), intent: STABILIZE },
    both: { state: stateOf([{ ...A, statuses: STUNNED }, B], acting("A", 2, { attack: OPEN_LOCK })), intent: STABILIZE },
    loserVerdict: { reason: "mid-attack: A must finish or end the attack before taking another action", category: "illegal" },
    winnerVerdict: { reason: "A is Stunned (or Shut Down/Down and Out) — no actions or Overcharge until it clears (RAW p.78)", category: "illegal" },
  },
  {
    pair: "10-11",
    winnerArm: "mid-attack lock",
    loserArm: "refereeIntent plan rejection (the range wall)",
    mutation: "opens a Barrage attack lock on A's turn",
    loserOnly: { state: stateOf([GUNNER, { ...mech("B"), pos: cell(9) }], acting("A", 2)), intent: ATTACK },
    both: { state: stateOf([GUNNER, { ...mech("B"), pos: cell(9) }], acting("A", 2, { attack: OPEN_LOCK })), intent: ATTACK },
    // The one pair whose two arms differ in CATEGORY as well as message — a reordering here
    // changes the client's rejection class, not just its wording.
    loserVerdict: { reason: "attack: B is 9 away — outside A's weapon reach (3)", category: "range" },
    winnerVerdict: { reason: "mid-attack: A must finish or end the attack before taking another action", category: "illegal" },
  },
];

/**
 * Adjacent pairs that CANNOT be constructed, with the reason. Empty today: every one of the
 * ten is buildable, including the arm-4-8 pairs whose skip conditions looked mutually
 * exclusive — `RequestActivate` carries `site` and `sites` as independent fields, and a single
 * overlay action can freeze an `actionRanges` reach and gather a `deploy_object` atom at once,
 * which is what makes 5-6 constructible. Add a row here rather than a vacuous green test if a
 * future arm change closes one off.
 */
const UNCONSTRUCTIBLE: { pair: string; why: string }[] = [];

// ── the pin ───────────────────────────────────────────────────────────────────

describe("the pre-dice gate ladder's precedence", () => {
  test("the row set covers every adjacent pair once — otherwise a silent reorder could hide in a gap", () => {
    // The ten arm-to-arm pairs, plus arm 5's unit half ("5u") against arm 4, the site half, and arm 6.
    const expected = [...Array.from({ length: 10 }, (_, i) => `${i + 1}-${i + 2}`), "4-5u", "5-5u", "5u-6"];
    expect([...ROWS.map((r) => r.pair), ...UNCONSTRUCTIBLE.map((u) => u.pair)].sort()).toEqual(expected.sort());
    expect(ROWS.length + UNCONSTRUCTIBLE.length).toBe(13);
  });

  test("no row's two verdicts are the same string — otherwise that row could pass on either arm", () => {
    for (const row of ROWS) {
      expect(row.winnerVerdict.reason).not.toBe(row.loserVerdict.reason);
    }
  });

  test("the rejection witness can be ABSENT — otherwise every row is vacuous", () => {
    // `rejectionFor` returning a Verdict has to MEAN something. A legal Disengage on a clean
    // turn passes the whole ladder, so the socket receives no `encounter_command_rejected` at
    // all. Without this, a harness that reported some stale rejection for every input would
    // satisfy every assertion above.
    expect(rejectionFor(stateOf([A, B], acting("A", 2)), { type: "request_disengage", actor: "A" })).toBeUndefined();
  });

  for (const row of ROWS) {
    describe(`arm ${row.pair} — ${row.winnerArm} beats ${row.loserArm}`, () => {
      test(`the LOSER (${row.loserArm}) genuinely fires on its own`, () => {
        expect(rejectionFor(row.loserOnly.state, row.loserOnly.intent)).toEqual(row.loserVerdict);
      });

      test(`with BOTH tripped (${row.mutation}), ${row.winnerArm} wins`, () => {
        expect(rejectionFor(row.both.state, row.both.intent)).toEqual(row.winnerVerdict);
      });
    });
  }

  test("6-7: the loser's own predicate still rejects the `both` state's exact arguments", () => {
    // Arms 6 and 7 both read `intent.sites`, so dropping a pick to trip the count also changes
    // what the placement wall would see. This asserts the placement wall rejects the SHORTENED
    // list too — the same call `checkActivateGates` would make — so arm 7 is demonstrably
    // still tripped in the state where arm 6 wins.
    const row = ROWS.find((r) => r.pair === "6-7")!;
    const verdict = checkDirectedDeployPlacement({ state: row.both.state, deployerId: "A", cells: [FAR_PICKS[0]!] as Cell[], size: 1 });
    expect(verdict.ok).toBe(false);
  });

  test("7-8: the loser's own predicate still rejects the `both` state's exact arguments", () => {
    // Arm 8 reads only `sites[0]` and the placed mines; the mutation moved the deployer. This
    // states that rather than leaving it inferred.
    const row = ROWS.find((r) => r.pair === "7-8")!;
    expect(checkMineAdjacency(row.both.state, MINE_PICK as Cell).ok).toBe(false);
  });
});

describe("the two ordering facts around the ladder", () => {
  /**
   * The lock-open state both halves of the bespoke-routing fact share. Arm 10 is armed in it —
   * the witness test proves that before the claim test asserts what does NOT happen.
   */
  const lockOpen = () => stateOf([A, B], acting("A", 2, { attack: OPEN_LOCK }));

  test("witness: arm 10 IS armed in the lock-open state — a generic verb trips it", () => {
    expect(rejectionFor(lockOpen(), STABILIZE)).toEqual({
      reason: "mid-attack: A must finish or end the attack before taking another action",
      category: "illegal",
    });
  });

  test("the bespoke routing ladder runs BEFORE the gates — a bespoke verb reaches its own gate, not arm 10", () => {
    // `request_boot_up` is one of the ~22 verbs routed off ahead of the whole gate ladder. In
    // the SAME state the witness above proves arm 10 is armed in, it comes back with Boot Up's
    // own referee-side message. If the routing ladder were moved BELOW the gates, this would
    // be the mid-attack message instead.
    expect(rejectionFor(lockOpen(), { type: "request_boot_up", actor: "A" })).toEqual({
      reason: "boot up: A is not Shut Down — nothing to boot up",
      category: "illegal",
    });
  });

  test("…and it is the routing, not the verb: the same Boot Up rejects identically with NO lock open", () => {
    expect(rejectionFor(stateOf([A, B], acting("A", 2)), { type: "request_boot_up", actor: "A" })).toEqual({
      reason: "boot up: A is not Shut Down — nothing to boot up",
      category: "illegal",
    });
  });

  test("arm 1 runs ABOVE the routing ladder — a held A's Boot Up is stopped by the lockout, not by Boot Up's own gate", () => {
    // The OTHER HALF of the same ordering fact, and the half with no other coverage anywhere.
    // Arm 1 (the held-action lockout) is rung ABOVE the bespoke routing ladder while arms 2-10
    // are rung below it — which is the entire reason `checkHeldActionLockout` is a separate
    // exported function from `checkPreDiceGateLadder`. The test just above is this one's
    // witness: with no hold armed, this exact intent comes back with Boot Up's own referee
    // message, so arming the hold — and changing nothing else — must flip it to the lockout.
    //
    // Added in Phase 4, and added because it was MEASURED missing: hoisting the routing ladder
    // above the `checkHeldActionLockout` call left `bun test backend/src/encounterRoom.test.ts`
    // at 385/0 AND every other row in this file green (2026-08-13). That hoist is exactly the
    // move Phase 4's table makes easy, so the boundary it destroys is pinned here.
    expect(
      rejectionFor(stateOf([A, B], acting("A", 2), { A: { readiedActionId: "skirmish", triggerText: "when the door opens" } }), {
        type: "request_boot_up",
        actor: "A",
      }),
    ).toEqual({
      reason: "A is holding a prepared skirmish — drop it (drop_prepare) or wait for it to trigger/lapse before acting",
      category: "illegal",
    });
  });

  test("request_eject dispatches AFTER the gates — it is charged by the shared action budget", () => {
    // Eject is deliberately NOT routed off with Hide/Disengage/Mount. Proof that it reaches
    // the shared ladder: an empty budget rejects it at arm 2, with Eject's own cost label. A
    // verb routed off before the gates could not produce this message.
    expect(rejectionFor(stateOf([A, B], acting("A", 0)), EJECT)).toEqual({
      reason: "over budget — A has 0 action point(s) left, needs 1 (quick (eject))",
      category: "economy",
    });
  });

  test("witness: arm 9 IS armed against a Stunned A — a generic verb trips it", () => {
    expect(rejectionFor(stateOf([{ ...A, statuses: STUNNED }, B], acting("A", 2)), STABILIZE)).toEqual({
      reason: "A is Stunned (or Shut Down/Down and Out) — no actions or Overcharge until it clears (RAW p.78)",
      category: "illegal",
    });
  });

  test("…and STUNNED_ACTION_EXCEPTIONS lets a Stunned mech still Eject (RAW p.78) — it passes arm 9 and rejects further down", () => {
    // The same Stunned actor the witness above is blocked by gets PAST arm 9 for `act_eject`
    // and is stopped only by Eject's own bridge legality. A real rule, not an implementation
    // detail: pulling Eject up with its siblings would silently restore the Stunned block.
    expect(rejectionFor(stateOf([{ ...A, statuses: STUNNED }, B], acting("A", 2)), EJECT)).toEqual({
      reason: "eject: A carries no pilot data (not deployed via spawnMech)",
      category: "illegal",
    });
  });
});
